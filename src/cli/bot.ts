/**
 * O bot do Telegram para rodar no GitHub Actions:  npm run bot
 *
 * Cada execucao do workflow faz um ciclo curto e encerra:
 *   1. le os comandos pendentes (getUpdates, com o offset guardado em data/);
 *   2. se a agenda chegou, roda a rodada de consultas (rotas + cambio) — os
 *      alertas saem sozinhos pelo notifier;
 *   3. grava o offset e sai. O estado vive em data/passagens.db; no Actions o
 *      cache da pasta data/ leva tudo de uma execucao para a outra.
 *
 * Comandos: /ajuda /status /rotas /rota /remover /modo /hora /checar /cambio
 */
import * as fs from 'fs';
import * as path from 'path';
import { config } from '../config';
import { ValidationError } from '../domain/errors';
import { HH_MM, parseRouteCreate } from '../domain/route-input';
import { closeDatabase, initDatabase } from '../db/data-source';
import { escaparHtml } from '../infra/notifier';
import { type Update, chamar } from '../infra/telegram';
import { log } from '../logger';
import { routeRepository } from '../repositories/route.repository';
import { cambioService, type Panorama } from '../services/cambio.service';
import { type CheckResult, type FonteBest, brl, monitorService } from '../services/monitor.service';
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
  modo: 'alert_mode',
  hora: 'report_time',
};

/**
 * Os posicionais viram o corpo que o parseRouteCreate espera:
 * /rota FOR GRU 2026-05-10 [2026-05-17] [flex:2] [limite:1500]
 *      [adultos:2] [conexoes:1] [bag] [hora:09:00]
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
    const idx = resto[i].indexOf(':');
    const chave = idx > 0 ? resto[i].slice(0, idx) : resto[i];
    if (chave === 'bag') {
      corpo.require_checked_bag = 1;
    } else if (idx > 0 && chave in CAMPOS_ROTA) {
      /* slice mantem o valor inteiro: "hora:09:00" tem dois dois-pontos. */
      corpo[CAMPOS_ROTA[chave]] = resto[i].slice(idx + 1);
    }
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

/** Horario da fonte (local ingenuo): "2026-12-20T05:25:00" -> "05:25". */
function horaLocal(valor: string | null | undefined): string | null {
  return /^\d{4}-\d{2}-\d{2}[T ](\d{2}:\d{2})/.exec(valor ?? '')?.[1] ?? null;
}

/** Horario do banco (ISO em UTC): converte para HH:MM no fuso local. */
function horaBanco(valor: string | null | undefined): string | null {
  if (!valor) return null;
  const data = new Date(valor);
  return Number.isNaN(data.getTime())
    ? null
    : data.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

/** Dias entre duas datas AAAA-MM-DD (aceita prefixo ISO); null se faltar alguma. */
function diasEntre(partida: string, chegada: string): number | null {
  const a = /^\d{4}-\d{2}-\d{2}/.exec(partida)?.[0];
  const b = /^\d{4}-\d{2}-\d{2}/.exec(chegada)?.[0];
  return a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000) : null;
}

/** "(+1)" quando a chegada cruza para o dia seguinte; vazio no mesmo dia. */
function sufixoChegada(dias: number | null): string {
  return dias !== null && dias > 0 ? `(+${dias})` : '';
}

/** Data AAAA-MM-DD do instante no fuso local — a mesma semantica do horario exibido. */
function dataLocal(valor: string | null | undefined): string | null {
  if (!valor) return null;
  const d = new Date(valor);
  if (Number.isNaN(d.getTime())) return null;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Chegada com dia seguinte quando cruza a meia-noite: "17:50(+1)". Sem partida
 * ou sem chegada o sufixo some — so marca o que a fonte de fato informou.
 */
function chegadaFonte(
  partida: string | null | undefined,
  chegada: string | null | undefined,
): string | null {
  const hora = horaLocal(chegada);
  if (!hora) return null;
  return hora + sufixoChegada(diasEntre(partida ?? '', chegada ?? ''));
}

/** Igual a chegadaFonte, mas partindo dos instantes UTC gravados no banco. */
function chegadaBanco(
  partida: string | null | undefined,
  chegada: string | null | undefined,
): string | null {
  const hora = horaBanco(chegada);
  if (!hora) return null;
  return hora + sufixoChegada(diasEntre(dataLocal(partida) ?? '', dataLocal(chegada) ?? ''));
}

/**
 * Linha de detalhes do voo — horarios, cia, direto/conexao e link de consulta.
 * null quando nao ha nada para mostrar: a linha some e a mensagem nao polui.
 */
function linhaVoo(voo: {
  hora?: string | null;
  chegada?: string | null;
  cia?: string | null;
  via?: string | null;
  paradas?: number | null;
  link?: string | null;
}): string | null {
  const partes: string[] = [];
  if (voo.hora || voo.chegada) {
    partes.push(`🕐 ${voo.hora ?? '--:--'}${voo.chegada ? ` → ${voo.chegada}` : ''}`);
  }
  if (voo.cia) partes.push(escaparHtml(voo.cia));
  if (voo.via) partes.push(`conexao ${escaparHtml(voo.via)}`);
  else if (voo.paradas === 0) partes.push('direto');
  else if (voo.paradas != null && voo.paradas > 0) partes.push(`${voo.paradas} conexao(s)`);
  if (voo.link) partes.push(`<a href="${escaparHtml(voo.link)}">🔗 Ver oferta</a>`);
  return partes.length ? partes.join(' · ') : null;
}

/**
 * Comparativo por fonte: mostra as 2 mais baratas, clicaveis quando ha link.
 * null quando a rodada nao teve oferta elegivel.
 */
function linhaFontes(fontes: FonteBest[] | undefined): string | null {
  if (!fontes?.length) return null;
  const top2 = fontes.slice(0, 2);
  const partes = top2.map((f, i) => {
    const texto = `${i === 0 ? '🥇 ' : ''}${f.source} ${brl(f.price)}`;
    return f.link
      ? `<a href="${escaparHtml(f.link)}">${escaparHtml(texto)}</a>`
      : escaparHtml(texto);
  });
  return `fontes: ${partes.join(' · ')}`;
}

export function formatarRotas(rotas: RouteSummary[]): string {
  if (rotas.length === 0) return '🗺️ Nenhuma rota cadastrada. Exemplo: /rota FOR GRU 2026-05-10';
  const linhas = rotas.map((r) => {
    const preco = r.current != null ? `💰 ${brl(r.current)}` : '💰 sem consulta ainda';
    const limite = r.price_limit != null ? ` · 🎯 limite ${brl(r.price_limit)}` : '';
    const volta = r.return_date ? ` → ${r.destination} ${r.return_date}` : '';
    const janela = r.depart_window_days > 0 ? ` ±${r.depart_window_days}d` : '';
    const inativa = r.active ? '' : ' · 💤 inativa';
    const modo = r.alert_mode === 'completa' ? ' · 🔔 completa' : '';
    const hora = r.report_time ? ` · 🕐 ${r.report_time}` : '';
    /* Detalhes do ultimo voo melhor: so ganham linha quando ha o que mostrar. */
    const voo = r.bestOffer
      ? linhaVoo({
          hora: horaBanco(r.bestOffer.depart_at),
          chegada: chegadaBanco(r.bestOffer.depart_at, r.bestOffer.arrival_at),
          cia: r.bestOffer.airline,
          via: r.bestOffer.via,
          paradas: r.bestOffer.stops_out,
          link: r.bestOffer.link,
        })
      : null;
    return (
      `✈️ <b>#${r.id}</b> ${r.origin}→${r.destination}${volta} ${r.depart_date}${janela}` +
      ` · ${preco} · 🔄 ${r.checks} consulta(s)${limite}${modo}${hora}${inativa}` +
      (voo ? `\n  ${voo}` : '')
    );
  });
  return `🗺️ <b>Rotas</b> (${rotas.length})\n\n${linhas.join('\n')}`;
}

export function formatarResultado(resultados: CheckResult[]): string {
  const linhas = resultados.map((r) => {
    const onde = r.origin && r.destination ? ` ${r.origin}→${r.destination}` : '';
    if (r.status === 'ok' && r.bestPrice != null) {
      const anterior = r.previousBest != null ? ` <i>(antes ${brl(r.previousBest)})</i>` : '';
      const data = r.bestDate ? ` · ${r.bestDate.slice(8, 10)}/${r.bestDate.slice(5, 7)}` : '';
      const voo = linhaVoo({
        hora: horaLocal(r.bestDepartAt),
        chegada: chegadaFonte(r.bestDepartAt, r.bestArrivalAt),
        cia: r.bestAirline,
        via: r.bestVia,
        paradas: r.bestStops,
        link: r.bestLink,
      });
      const fontes = linhaFontes(r.fontes);
      return (
        `✅ rota #${r.routeId}${onde}${data} · <b>${brl(r.bestPrice)}</b>${anterior} via ${r.provider}` +
        (voo ? `\n  ${voo}` : '') +
        (fontes ? `\n  ${fontes}` : '')
      );
    }
    if (r.status === 'empty') {
      return `🤷 rota #${r.routeId}${onde}: nenhuma oferta atendeu aos filtros`;
    }
    return `❌ rota #${r.routeId}${onde}: ERRO — ${escaparHtml(r.error ?? 'falha sem detalhe')}`;
  });
  return `🔍 <b>Consulta</b>\n\n${linhas.join('\n')}`;
}

export function formatarStatus(s: AppStatus): string {
  const telegram = s.telegram
    ? '✅ configurado'
    : '⚠️ NAO configurado (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID)';
  return [
    '📊 <b>Status</b>',
    '',
    `🔌 Provedores: ${s.providers.join(', ') || 'nenhum'}`,
    `📡 Fontes: ${s.sources.map((f) => `${f.name}: ${f.state}`).join(' · ') || '-'}`,
    `⏰ Agenda: ${s.scheduleTimes.join(' ')} (${s.timezone})`,
    `⏭️ Proxima consulta: ${s.nextRun ?? '-'}`,
    `🕐 Ultima consulta: ${s.lastRun ?? '-'}`,
    `🔔 Alerta a partir de ${s.dropAlertPct}% de queda · cooldown ${s.cooldownHours}h`,
    `📨 Telegram: ${telegram}`,
  ].join('\n');
}

const BANDEIRAS_ATIVOS: Record<string, string> = { USD: '🇺🇸', EUR: '🇪🇺', DOLA11: '🇧🇷' };

const EMOJIS_SINAL: Record<string, string> = {
  compra: '🟢',
  venda: '🔴',
  stop: '⛔',
  segurar: '🟡',
  aguardar_virada: '⏳',
  caro: '🔥',
  neutro: '⚪',
};

export function formatarCambio(p: Panorama): string {
  if (p.ativos.length === 0) return '💵 Nenhum ativo em cambio (veja CAMBIO_ATIVOS).';
  const linhas = p.ativos.map((a) => {
    const preco =
      a.preco == null
        ? 'sem cotacao'
        : `R$ ${a.preco.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
    const sinal = a.sinal
      ? ` · ${EMOJIS_SINAL[a.sinal.tipo] ?? '🔹'} <b>${a.sinal.tipo}</b> — ${a.sinal.motivo}`
      : '';
    return `${BANDEIRAS_ATIVOS[a.ativo] ?? '💱'} ${a.ativo} (${a.nome}): ${preco}${sinal}`;
  });
  const quando = p.atualizadoEm
    ? ` · <i>atualizado ${p.atualizadoEm.slice(0, 16).replace('T', ' ')}</i>`
    : '';
  return `💵 <b>Cambio</b>${quando}\n\n${linhas.join('\n')}`;
}

const AJUDA = [
  '✈️ <b>Monitor de Passagens</b>',
  '<i>Passagens e cambio com alertas automaticos.</i>',
  '',
  '🗺️ /rotas — rotas cadastradas e preco atual',
  '➕ /rota — cadastra uma rota para monitorar',
  '   <code>/rota FOR GRU 2026-05-10 limite:1500</code>',
  '   <i>opcoes: volta · flex:N · limite:N · adultos:N · conexoes:N · bag · modo:queda|completa · hora:HH:MM</i>',
  '   <i>guia completo: mande /rota sem argumentos</i>',
  '🔔 /modo 3 completa — tipo de aviso: queda (so queda) ou completa (mudanca + alerta)',
  '🕐 /hora 3 09:00 — relatorio do preco todo dia nesse horario, mude ou nao',
  '🗑️ /remover 3 — apaga a rota 3',
  '🔍 /checar — consulta os provedores agora (todas as rotas)',
  '🎯 /checar 3 — so a rota 3',
  '💵 /cambio — cotacao e sinais do dolar',
  '📊 /status — provedores, agenda e configuracao',
  '',
  '🔔 Alertas de queda de preco e cambio chegam sozinhos nas rodadas agendadas.',
].join('\n');

/** Responde /rota sem argumentos: o exemplo vem anotado, parte por parte. */
const GUIA_ROTA = [
  'ℹ️ <b>Como cadastrar uma rota</b>',
  '',
  '<b>Formato:</b> /rota ORIGEM DESTINO DATA_IDA [opcoes]',
  '',
  '<b>Exemplo:</b>',
  '<code>/rota FOR GRU 2026-05-10 2026-05-17 flex:3 limite:1500 adultos:2 conexoes:1 bag</code>',
  '',
  '<b>O que e cada parte:</b>',
  '🛫 FOR = origem — codigo IATA de 3 letras (FOR, GRU, REC, SSA, LIS...)',
  '🛬 GRU = destino',
  '📅 2026-05-10 = data da ida, AAAA-MM-DD (obrigatoria)',
  '📅 2026-05-17 = data da volta — busca ida e volta (opcional)',
  '🗓️ flex:3 = procura tambem 3 dias antes e depois da ida, de 0 a 7 (opcional)',
  '💰 limite:1500 = aviso quando o preco ficar abaixo de R$ 1.500 (opcional)',
  '👤 adultos:2 = numero de passageiros, de 1 a 9 (opcional)',
  '🔁 conexoes:1 = no maximo 1 escala; 0 e voo direto, de 0 a 3 (opcional)',
  '🧳 bag = so oferece tarifa com bagagem despachada (opcional)',
  '🔔 modo:queda|completa = tipo de aviso: so queda (padrao) ou qualquer mudanca + alerta (opcional)',
  '🕐 hora:09:00 = relatorio diario do preco nesse horario, mude ou nao (opcional)',
  '',
  'So origem, destino e ida sao obrigatorios — o resto pode faltar.',
  'A rota entra na proxima rodada agendada — ou mande /checar para consultar agora.',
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
      disable_web_page_preview: true,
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
        return GUIA_ROTA;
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
        return `⚠️ A rota <b>#${duplicada.id}</b> ${duplicada.origin}→${duplicada.destination} ${duplicada.depart_date} ja esta cadastrada.`;
      }
      await routeService.create(corpo);
      return '✅ Rota cadastrada! Ela entra na proxima rodada agendada — ou mande /checar para consultar agora.';
    }

    case 'modo': {
      const id = Number(cmd.args[0]);
      const modo = (cmd.args[1] ?? '').toLowerCase();
      if (!Number.isInteger(id) || id <= 0 || (modo !== 'queda' && modo !== 'completa')) {
        return (
          'ℹ️ Uso: /modo <code>id</code> <code>queda</code> ou <code>completa</code>\n' +
          '· <b>queda</b> = aviso so quando o preco cai\n' +
          '· <b>completa</b> = aviso a cada mudanca (subiu ou caiu) + alerta de preco'
        );
      }
      const rota = await routeRepository.findById(id);
      if (!rota) return `❌ Rota #${cmd.args[0]} nao encontrada. Os ids estao em /rotas.`;
      await routeService.update(id, { alert_mode: modo });
      return `🔔 Rota <b>#${id}</b> agora avisa no modo <b>${modo}</b>.`;
    }

    case 'hora': {
      const id = Number(cmd.args[0]);
      const hora = (cmd.args[1] ?? '').toLowerCase();
      if (!Number.isInteger(id) || id <= 0 || (!HH_MM.test(hora) && hora !== 'off')) {
        return (
          'ℹ️ Uso: /hora <code>id</code> <code>HH:MM</code> — ex.: /hora 1 09:00\n' +
          '· manda o preco da rota todo dia nesse horario, mude ou nao\n' +
          '· /hora <code>id</code> off desliga o relatorio'
        );
      }
      const rota = await routeRepository.findById(id);
      if (!rota) return `❌ Rota #${cmd.args[0]} nao encontrada. Os ids estao em /rotas.`;
      if (hora === 'off') {
        await routeService.update(id, { report_time: null });
        return `🕐 Rota <b>#${id}</b> sem relatorio de horario.`;
      }
      await routeService.update(id, { report_time: hora });
      return `🕐 Rota <b>#${id}</b> manda o preco todo dia as <b>${hora}</b>.`;
    }

    case 'remover':
    case 'del': {
      const id = Number(cmd.args[0]);
      if (!Number.isInteger(id) || id <= 0) return 'ℹ️ Uso: /remover <code>id</code> — os ids estao em /rotas.';
      await routeService.remove(id);
      return `🗑️ Rota <b>#${id}</b> removida.`;
    }

    case 'checar': {
      if (cmd.args[0] !== undefined) {
        const id = Number(cmd.args[0]);
        const rota = Number.isInteger(id) ? await routeRepository.findById(id) : null;
        if (!rota) return `❌ Rota #${cmd.args[0]} nao encontrada. Os ids estao em /rotas.`;
        return formatarResultado([await monitorService.checkRoute(rota)]);
      }
      
      // Envia mensagem por rota para melhor UX
      const rotas = await routeService.list();
      const ativas = rotas.filter((r) => r.active === 1);
      if (ativas.length === 0) return '🗺️ Nenhuma rota ativa. Cadastre uma com /rota.';
      
      // Retorna uma mensagem indicando que vai consultar
      return `🔍 Consultando ${ativas.length} rota(s)... Vou enviar uma mensagem por rota conforme terminarem.`;
    }

    case 'cambio': {
      if (!config.cambio.enabled) return '⚠️ Cambio desligado (CAMBIO_ENABLED=false).';
      await cambioService.sincronizar();
      return formatarCambio(await cambioService.panorama());
    }

    default:
      return `❓ Comando desconhecido: /${cmd.nome}\n\n${AJUDA}`;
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
    // Tratamento especial para /checar: enviar mensagem por rota
    if (cmd.nome === 'checar' && cmd.args[0] === undefined) {
      log.info('=== CHECAR: MODO MENSAGEM-POR-ROTA ATIVO ===');
      const rotas = await routeService.list();
      const ativas = rotas.filter((r) => r.active === 1);
      
      if (ativas.length === 0) {
        await responder(token, chatId, '🗺️ Nenhuma rota ativa. Cadastre uma com /rota.');
        return;
      }
      
      // Envia mensagem inicial
      await responder(token, chatId, `🔍 Consultando ${ativas.length} rota(s)... Vou enviar uma mensagem por rota conforme terminarem.`);
      
      // Processa cada rota e envia mensagem individual
      for (const rota of ativas) {
        try {
          const resultado = await monitorService.checkRoute(rota);
          const mensagem = formatarResultado([resultado]);
          await responder(token, chatId, mensagem);
        } catch (err) {
          log.error(`erro ao consultar rota #${rota.id}`, err);
          const erro = err instanceof Error ? err.message : 'falha sem detalhe';
          await responder(token, chatId, `❌ rota #${rota.id}: ERRO — ${escaparHtml(erro)}`);
        }
      }
      
      // Envia mensagem final
      await responder(token, chatId, `✅ Consulta concluída! ${ativas.length} rota(s) processada(s).`);
      return;
    }
    
    let resposta = await executar(cmd);
    if (semChat && (cmd.nome === 'start' || cmd.nome === 'ajuda' || cmd.nome === 'help')) {
      resposta += `\n\n🆔 Seu chat id: <code>${chatId}</code>\n🔐 Guarde no secret TELEGRAM_CHAT_ID para os alertas cairem aqui.`;
    }
    await responder(token, chatId, resposta);
  } catch (err) {
    log.error(`comando /${cmd.nome} falhou`, err);
    const texto =
      err instanceof ValidationError
        ? `⚠️ <b>Nao foi possivel criar a rota:</b>\n${err.problems.map((p) => `• ${p}`).join('\n')}`
        : `❌ Falha: ${escaparHtml((err as Error).message)}`;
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
  await schedulerService.runReports();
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