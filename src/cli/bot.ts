/**
 * O bot do Telegram para rodar no GitHub Actions:  npm run bot
 *
 * Cada execucao do workflow faz um ciclo curto e encerra:
 *   1. le os comandos pendentes (getUpdates, com o offset guardado em data/);
 *   2. se a agenda chegou, roda a rodada de consultas (rotas + cambio +
 *      cripto) — os alertas saem sozinhos pelo notifier;
 *   3. grava o offset e sai. O estado vive em data/passagens.db; no Actions o
 *      cache da pasta data/ leva tudo de uma execucao para a outra.
 *
 * Comandos: /ajuda /status /rotas /rota /remover /checar /cambio /cripto
 */
import * as fs from 'fs';
import * as path from 'path';
import { config } from '../config';
import { ValidationError } from '../domain/errors';
import { parseRouteCreate } from '../domain/route-input';
import { closeDatabase, initDatabase } from '../db/data-source';
import { escaparHtml } from '../infra/notifier';
import { type Update, chamar } from '../infra/telegram';
import { log } from '../logger';
import { routeRepository } from '../repositories/route.repository';
import { cambioService, type Panorama } from '../services/cambio.service';
import { criptoService, type Radar } from '../services/cripto.service';
import { type CheckResult, brl, monitorService } from '../services/monitor.service';
import { type RouteSummary, routeService } from '../services/route.service';
import { schedulerService } from '../services/scheduler.service';
import { type AppStatus, statusService } from '../services/status.service';

/* ------------------------------------------------------------------ */
/* Partes puras — exportadas para os testes em tests/bot.test.ts.     */
/* ------------------------------------------------------------------ */

export interface Comando {
  nome: string;
  args: string[];
}

/** "/rota FOR GRU 2026-05-10 flex:2" -> { nome: "rota", args: [...] }; sem barra = null. */
export function parseComando(texto: string): Comando | null {
  const limpo = texto.trim();
  if (!limpo.startsWith('/')) return null;
  const [cabecalho = '', ...args] = limpo.slice(1).split(/\s+/);
  /* "/start@MeuBot" tambem chega: a parte depois do @ e o username do bot. */
  return { nome: (cabecalho.split('@')[0] ?? '').toLowerCase(), args };
}

const CAMPOS_ROTA: Record<string, string> = {
  flex: 'depart_window_days',
  limite: 'price_limit',
  adultos: 'adults',
  conexoes: 'max_stops',
};

/**
 * Os posicionais viram o corpo que o parseRouteCreate espera:
 * /rota FOR GRU 2026-05-10 [2026-05-17] [flex:2] [limite:1500]
 *      [adultos:2] [conexoes:1] [bag]
 * O que faltar ou estiver errado quem reporta e o parseRouteCreate —
 * aqui so se troca posicao por nome de campo.
 */
export function parseArgsRota(args: string[]): Record<string, unknown> {
  const [origin = '', destination = '', departDate = '', ...resto] = args;
  const corpo: Record<string, unknown> = { origin, destination, depart_date: departDate };

  let i = 0;
  if (/^\d{4}-\d{2}-\d{2}$/.test(resto[i] ?? '')) {
    corpo.return_date = resto[i];
    i += 1;
  }
  for (; i < resto.length; i += 1) {
    const [chave, valor] = resto[i].split(':');
    if (chave === 'bag') corpo.require_checked_bag = 1;
    else if (valor !== undefined && chave in CAMPOS_ROTA) corpo[CAMPOS_ROTA[chave]] = valor;
  }
  return corpo;
}

/** O Telegram recusa mensagem acima de 4096 caracteres; corta em fronteiras de linha. */
export function dividirMensagem(texto: string, limite = 4000): string[] {
  if (texto.length <= limite) return [texto];
  const partes: string[] = [];
  let resto = texto;
  while (resto.length > limite) {
    let corte = resto.lastIndexOf('\n', limite);
    if (corte < limite / 2) corte = limite;
    partes.push(resto.slice(0, corte));
    resto = resto.slice(corte).replace(/^\n+/, '');
  }
  if (resto.length > 0) partes.push(resto);
  return partes;
}

export function formatarRotas(rotas: RouteSummary[]): string {
  if (rotas.length === 0) return 'Nenhuma rota cadastrada. Exemplo: /rota FOR GRU 2026-05-10';
  const linhas = rotas.map((r) => {
    const preco = r.current != null ? brl(r.current) : 'sem consulta ainda';
    const limite = r.price_limit != null ? ` · limite ${brl(r.price_limit)}` : '';
    const volta = r.return_date ? ` → ${r.destination} ${r.return_date}` : '';
    const janela = r.depart_window_days > 0 ? ` ±${r.depart_window_days}d` : '';
    const inativa = r.active ? '' : ' (inativa)';
    return (
      `#${r.id} ${r.origin}→${r.destination}${volta} ${r.depart_date}${janela}` +
      ` · ${preco} · ${r.checks} consulta(s)${limite}${inativa}`
    );
  });
  return `<b>Rotas (${rotas.length})</b>\n${linhas.join('\n')}`;
}

export function formatarResultado(resultados: CheckResult[]): string {
  const linhas = resultados.map((r) => {
    if (r.status === 'ok' && r.bestPrice != null) {
      const anterior = r.previousBest != null ? ` (antes ${brl(r.previousBest)})` : '';
      return `rota #${r.routeId}: <b>${brl(r.bestPrice)}</b>${anterior} via ${r.provider}`;
    }
    if (r.status === 'empty') return `rota #${r.routeId}: nenhuma oferta atendeu aos filtros`;
    return `rota #${r.routeId}: ERRO — ${escaparHtml(r.error ?? 'falha sem detalhe')}`;
  });
  return `<b>Consulta</b>\n${linhas.join('\n')}`;
}

export function formatarStatus(s: AppStatus): string {
  const telegram = s.telegram
    ? 'configurado'
    : 'NAO configurado (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID)';
  return [
    '<b>Status</b>',
    `Provedores: ${s.providers.join(', ') || 'nenhum'}`,
    `Fontes: ${s.sources.map((f) => `${f.name}: ${f.state}`).join(' · ') || '-'}`,
    `Agenda: ${s.scheduleTimes.join(' ')} (${s.timezone})`,
    `Proxima consulta: ${s.nextRun ?? '-'}`,
    `Ultima consulta: ${s.lastRun ?? '-'}`,
    `Alerta a partir de ${s.dropAlertPct}% de queda · cooldown ${s.cooldownHours}h`,
    `Telegram: ${telegram}`,
  ].join('\n');
}

export function formatarCambio(p: Panorama): string {
  if (p.ativos.length === 0) return 'Nenhum ativo em cambio (veja CAMBIO_ATIVOS).';
  const linhas = p.ativos.map((a) => {
    const preco =
      a.preco == null
        ? 'sem cotacao'
        : `R$ ${a.preco.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
    const sinal = a.sinal ? ` · <b>${a.sinal.tipo}</b> — ${a.sinal.motivo}` : '';
    return `${a.ativo} (${a.nome}): ${preco}${sinal}`;
  });
  const quando = p.atualizadoEm
    ? ` · atualizado ${p.atualizadoEm.slice(0, 16).replace('T', ' ')}`
    : '';
  return `<b>Cambio</b>${quando}\n${linhas.join('\n')}`;
}

/** Os sinais que valem uma chamada no chat; os demais sao so informativo. */
const SINAIS_DESTAQUE: Record<string, true> = {
  queda_boa: true,
  comprar_mais: true,
  vender: true,
  stop: true,
};

export function formatarCripto(r: Radar): string {
  const linhas = r.moedas.map((m) => {
    const preco =
      m.preco == null ? '—' : `R$ ${m.preco.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}`;
    const d7 =
      m.variacao.d7 == null ? '' : ` · 7d ${m.variacao.d7 >= 0 ? '+' : ''}${m.variacao.d7.toFixed(1)}%`;
    const sinal = SINAIS_DESTAQUE[m.sinal] ? ` · <b>${m.sinal}</b> — ${m.motivo}` : '';
    return `${m.moeda}: ${preco}${d7}${sinal}`;
  });
  return `<b>Radar cripto</b>\n${linhas.join('\n')}`;
}

const AJUDA = [
  '<b>Monitor de Passagens</b>',
  '',
  '/rotas — rotas cadastradas e preco atual',
  '/rota FOR GRU 2026-05-10 — cadastra uma rota',
  '   opcoes: <code>VOLTA</code> (AAAA-MM-DD) · <code>flex:N</code> (janela de dias)',
  '   <code>limite:N</code> · <code>adultos:N</code> · <code>conexoes:N</code> · <code>bag</code>',
  '/remover 3 — apaga a rota 3',
  '/checar — consulta os provedores agora (todas as rotas)',
  '/checar 3 — so a rota 3',
  '/cambio — cotacao e sinais do dolar',
  '/cripto — radar das criptomoedas',
  '/status — provedores, agenda e configuracao',
  '',
  'Alertas de queda de preco, cambio e cripto chegam sozinhos nas rodadas agendadas.',
].join('\n');

/* ------------------------------------------------------------------ */
/* Ciclo de execucao.                                                  */
/* ------------------------------------------------------------------ */

function caminhoOffset(): string {
  return path.join(config.paths.data, 'telegram-offset.json');
}

function lerOffset(): number | null {
  try {
    const dados = JSON.parse(fs.readFileSync(caminhoOffset(), 'utf8')) as { offset?: number };
    return typeof dados.offset === 'number' ? dados.offset : null;
  } catch {
    return null;
  }
}

function gravarOffset(offset: number): void {
  fs.mkdirSync(config.paths.data, { recursive: true });
  fs.writeFileSync(caminhoOffset(), JSON.stringify({ offset }));
}

async function responder(token: string, chatId: string, texto: string): Promise<void> {
  for (const parte of dividirMensagem(texto)) {
    await chamar(token, 'sendMessage', {
      chat_id: chatId,
      text: parte,
      parse_mode: 'HTML',
    });
  }
}

async function executar(cmd: Comando): Promise<string> {
  switch (cmd.nome) {
    case 'start':
    case 'ajuda':
    case 'help':
      return AJUDA;

    case 'status':
      return formatarStatus(statusService.current());

    case 'rotas':
      return formatarRotas(await routeService.list());

    case 'rota': {
      if (cmd.args.length < 3) {
        return 'Uso: /rota ORIGENS DESTINO IDA [VOLTA] [flex:N] [limite:N] [adultos:N] [conexoes:N] [bag]\nEx: /rota FOR GRU 2026-05-10 limite:1500';
      }
      const corpo = parseArgsRota(cmd.args);
      /* Valida primeiro: os problemas voltam em portugues, prontos para enviar. */
      const input = parseRouteCreate(corpo);
      /* Reprocessar comando antigo (cache perdido) nao pode duplicar rota. */
      const duplicada = (await routeRepository.findAll()).find(
        (r) =>
          r.active === 1 &&
          r.origin === input.origin &&
          r.destination === input.destination &&
          r.depart_date === input.depart_date,
      );
      if (duplicada) {
        return `A rota #${duplicada.id} ${duplicada.origin}→${duplicada.destination} ${duplicada.depart_date} ja esta cadastrada.`;
      }
      await routeService.create(corpo);
      return 'Rota cadastrada. Ela entra na proxima rodada agendada — ou mande /checar para consultar agora.';
    }

    case 'remover':
    case 'del': {
      const id = Number(cmd.args[0]);
      if (!Number.isInteger(id) || id <= 0) return 'Uso: /remover <id> — os ids estao em /rotas.';
      await routeService.remove(id);
      return `Rota #${id} removida.`;
    }

    case 'checar': {
      if (cmd.args[0] !== undefined) {
        const id = Number(cmd.args[0]);
        const rota = Number.isInteger(id) ? await routeRepository.findById(id) : null;
        if (!rota) return `Rota #${cmd.args[0]} nao encontrada. Os ids estao em /rotas.`;
        return formatarResultado([await monitorService.checkRoute(rota)]);
      }
      const resultados = await monitorService.checkAllRoutes();
      if (resultados.length === 0) return 'Nenhuma rota ativa. Cadastre uma com /rota.';
      return formatarResultado(resultados);
    }

    case 'cambio': {
      if (!config.cambio.enabled) return 'Cambio desligado (CAMBIO_ENABLED=false).';
      await cambioService.sincronizar();
      return formatarCambio(await cambioService.panorama());
    }

    case 'cripto': {
      if (!config.cripto.enabled) return 'Radar de cripto desligado (CRIPTO_ENABLED=false).';
      await criptoService.sincronizar();
      return formatarCripto(await criptoService.radar());
    }

    default:
      return `Comando desconhecido: /${cmd.nome}\n\n${AJUDA}`;
  }
}

async function tratarUpdate(token: string, update: Update): Promise<void> {
  const msg = update.message;
  if (!msg?.text) return;
  const chatId = String(msg.chat.id);

  const esperado = config.telegram.chatId.trim();
  if (esperado && chatId !== esperado) {
    /* Estranho nao comanda o bot: rota e alerta sao coisa de dono. */
    log.warn(`mensagem de chat nao autorizado ignorada: ${chatId}`);
    return;
  }

  const cmd = parseComando(msg.text);
  if (!cmd) return;

  /* Sem chat configurado o bot aprende com quem fala com ele — suficiente
     para os alertas desta execucao; o definitivo vai no secret. */
  const semChat = !esperado;
  if (semChat) config.telegram.chatId = chatId;

  log.info(`comando /${cmd.nome}`, cmd.args.join(' '));
  try {
    let resposta = await executar(cmd);
    if (semChat && (cmd.nome === 'start' || cmd.nome === 'ajuda' || cmd.nome === 'help')) {
      resposta += `\n\nSeu chat id: <code>${chatId}</code>\nGuarde no secret TELEGRAM_CHAT_ID para os alertas cairem aqui.`;
    }
    await responder(token, chatId, resposta);
  } catch (err) {
    log.error(`comando /${cmd.nome} falhou`, err);
    const texto =
      err instanceof ValidationError
        ? err.problems.map((p) => `• ${p}`).join('\n')
        : `Falha: ${escaparHtml((err as Error).message)}`;
    await responder(token, chatId, texto).catch(() => undefined);
  }
}

async function main(): Promise<void> {
  const token = config.telegram.botToken.trim();
  if (!token) {
    console.error(
      'TELEGRAM_BOT_TOKEN vazio.\n' +
        'No GitHub Actions ele vem do secret TELEGRAM_BOT_TOKEN; localmente, do .env.',
    );
    process.exit(1);
  }

  await initDatabase();

  const offsetSalvo = lerOffset();
  const recebidos = await chamar<Update[]>(token, 'getUpdates', {
    offset: offsetSalvo ?? 0,
    allowed_updates: ['message'],
  });

  /* Primeira execucao (sem offset gravado): o Telegram devolve tudo que existe
     nas ultimas 24h — comando velho ja foi atendido por outra execucao ou e
     anterior ao bot. So entra o que chegou na ultima hora. */
  const umaHoraAtras = Math.floor(Date.now() / 1000) - 3600;
  const novos =
    offsetSalvo === null
      ? recebidos.filter((u) => (u.message?.date ?? 0) >= umaHoraAtras)
      : recebidos;

  /* Processa antes de gravar o offset: se o processo morrer no meio, a
     proxima execucao repete — e os comandos que gravam estado sao idempotentes. */
  for (const u of novos) await tratarUpdate(token, u);

  /* O offset avanca para tudo que foi visto, mesmo o descartado: ele nao
     volta na proxima execucao. */
  let offset = offsetSalvo ?? 0;
  for (const u of recebidos) offset = Math.max(offset, u.update_id + 1);
  gravarOffset(offset);

  await schedulerService.runIfDue('github-actions');
}

if (require.main === module) {
  main().then(
    async () => {
      await closeDatabase();
      process.exit(0);
    },
    async (err) => {
      console.error(err);
      await closeDatabase();
      process.exit(1);
    },
  );
}