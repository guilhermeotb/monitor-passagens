/**
 * Bot do Telegram em modo daemon:  npm run bot:daemon
 *
 * Fica rodando continuamente, ouvindo mensagens do Telegram em tempo real
 * e executando consultas agendadas automaticamente.
 *
 * Diferente do modo GitHub Actions (npm run bot), este modo:
 * - Não sai após processar comandos
 * - Responde instantaneamente a comandos
 * - Executa consultas agendadas sem depender de cron externo
 * - Mantém estado em memória
 */
import * as fs from 'fs';
import * as path from 'path';

import { config } from '../config';
import { closeDatabase, initDatabase } from '../db/data-source';
import { log } from '../logger';
import { schedulerService } from '../services/scheduler.service';
import { chamar, type Update } from '../infra/telegram';

// Importar as funções exportadas do bot.ts
import { 
  type Comando,
  parseComando,
  dividirMensagem,
  formatarRotas,
  formatarResultado,
  formatarStatus,
  formatarCambio,
  parseArgsRota,
} from './bot';

// AJUDA não está exportada, vamos definir aqui
const AJUDA = [
  '🤖 <b>Monitor de Passagens</b>',
  '',
  '<b>Comandos disponíveis:</b>',
  '/ajuda - Esta mensagem',
  '/status - Status do monitor',
  '/rotas - Listar rotas cadastradas',
  '/rota ORIGEM DESTINO DATA [flex:N] - Criar rota',
  '/remover ID - Remover rota',
  '/modo merge|failover - Modo de consulta',
  '/hora HH:MM - Horário de consulta',
  '/checar - Consultar todas as rotas agora',
  '/cambio - Cotação do câmbio',
].join('\n');
import { ValidationError } from '../domain/errors';
import { parseRouteCreate } from '../domain/route-input';
import { escaparHtml } from '../infra/notifier';
import { routeRepository } from '../repositories/route.repository';
import { cambioService } from '../services/cambio.service';
import { monitorService } from '../services/monitor.service';
import { routeService } from '../services/route.service';
import { statusService } from '../services/status.service';

/* ------------------------------------------------------------------ */
/* Helpers.                                                            */
/* ------------------------------------------------------------------ */

async function responder(token: string, chatId: string, texto: string): Promise<void> {
  const partes = dividirMensagem(texto);
  for (const parte of partes) {
    await chamar(token, 'sendMessage', {
      chat_id: chatId,
      text: parte,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    });
  }
}

async function tratarUpdate(token: string, update: Update): Promise<void> {
  const msg = update.message;
  if (!msg?.text) return;
  const chatId = String(msg.chat.id);

  const esperado = config.telegram.chatId.trim();
  if (esperado && chatId !== esperado) {
    log.warn(`mensagem de chat nao autorizado ignorada: ${chatId}`);
    return;
  }

  const cmd = parseComando(msg.text);
  if (!cmd) return;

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
      await responder(token, chatId, `🔍 Consultando ${ativas.length} rota(s)...`);
      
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

async function executar(cmd: Comando): Promise<string> {
  switch (cmd.nome) {
    case 'ajuda':
    case 'help':
      return AJUDA;

    case 'status': {
      const s = statusService.current();
      return formatarStatus(s);
    }

    case 'rotas': {
      const rotas = await routeService.list();
      return formatarRotas(rotas);
    }

    case 'rota': {
      const args = parseArgsRota(cmd.args);
      const input = parseRouteCreate(args);
      const rota = await routeService.create(input);
      return `✅ Rota criada: ${rota.origin} → ${rota.destination} em ${rota.depart_date}`;
    }

    case 'remover': {
      const id = parseInt(cmd.args[0], 10);
      if (isNaN(id)) return '❌ Uso: /remover <id>';
      await routeService.remove(id);
      return `✅ Rota ${id} removida`;
    }

    case 'modo': {
      const modo = cmd.args[0];
      if (!modo || !['merge', 'failover'].includes(modo)) {
        return '❌ Uso: /modo merge|failover';
      }
      config.providerMode = modo as 'merge' | 'failover';
      return `✅ Modo alterado para: ${modo}`;
    }

    case 'hora': {
      const hora = cmd.args[0];
      if (!hora || !/^\d{2}:\d{2}$/.test(hora)) {
        return '❌ Uso: /hora HH:MM';
      }
      // Nota: config.schedule.times é um array, não tem hour direto
      // Este comando não está implementado no bot original também
      return `⚠️ Comando /hora não está implementado no modo daemon ainda`;
    }

    case 'checar': {
      const resultados = await monitorService.checkAllRoutes();
      return formatarResultado(resultados);
    }

    case 'cambio': {
      const panorama = await cambioService.panorama();
      return formatarCambio(panorama);
    }

    default:
      return `❓ Comando desconhecido: /${cmd.nome}\n\n${AJUDA}`;
  }
}

function caminhoOffset(): string {
  return path.join(config.paths.data, 'telegram-offset.json');
}

function lerOffset(): number | null {
  try {
    const data = JSON.parse(fs.readFileSync(caminhoOffset(), 'utf-8'));
    return typeof data.offset === 'number' ? data.offset : null;
  } catch {
    return null;
  }
}

function gravarOffset(offset: number): void {
  fs.mkdirSync(path.dirname(caminhoOffset()), { recursive: true });
  fs.writeFileSync(caminhoOffset(), JSON.stringify({ offset }));
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ------------------------------------------------------------------ */
/* Loop principal.                                                     */
/* ------------------------------------------------------------------ */

async function processarComandosTelegram(token: string): Promise<void> {
  const offsetSalvo = lerOffset();
  
  try {
    const recebidos = await chamar<Update[]>(token, 'getUpdates', {
      offset: offsetSalvo ?? 0,
      allowed_updates: ['message'],
      timeout: 0, // Non-blocking: retorna imediatamente se não há mensagens
    });

    if (recebidos.length === 0) {
      return; // Nenhuma mensagem nova
    }

    log.info(`daemon: ${recebidos.length} comando(s) recebido(s)`);

    // Processa cada comando
    for (const u of recebidos) {
      await tratarUpdate(token, u);
    }

    // Atualiza offset
    let offset = offsetSalvo ?? 0;
    for (const u of recebidos) {
      offset = Math.max(offset, u.update_id + 1);
    }
    gravarOffset(offset);
  } catch (err) {
    log.error('daemon: erro ao processar comandos do Telegram', err);
  }
}

async function main(): Promise<void> {
  const token = config.telegram.botToken.trim();
  if (!token) {
    console.error(
      'TELEGRAM_BOT_TOKEN vazio.\n' +
        'Configure no .env ou nas variáveis de ambiente.',
    );
    process.exit(1);
  }

  log.info('='.repeat(60));
  log.info('Bot do Telegram - Modo Daemon');
  log.info('='.repeat(60));
  log.info('O bot ficará rodando continuamente.');
  log.info('Pressione Ctrl+C para parar.');
  log.info('='.repeat(60));

  await initDatabase();

  let loopCount = 0;
  let lastCommandTime = Date.now();

  // Loop principal
  while (true) {
    try {
      loopCount++;

      // 1. Verificar se é hora de executar consultas agendadas
      await schedulerService.runIfDue('daemon');
      await schedulerService.runReports();

      // 2. Buscar e processar comandos do Telegram
      await processarComandosTelegram(token);

      // 3. Log de status a cada 60 iterações (~5 minutos)
      if (loopCount % 60 === 0) {
        const uptime = Math.floor((Date.now() - lastCommandTime) / 1000 / 60);
        log.info(`daemon: rodando há ${uptime} minuto(s), ${loopCount} iterações`);
      }

      // 4. Aguardar antes da próxima verificação
      //    5 segundos é um bom equilíbrio entre responsividade e consumo
      await sleep(5000);
    } catch (err) {
      log.error('daemon: erro no loop principal', err);
      
      // Em caso de erro, aguardar mais tempo antes de tentar novamente
      log.info('daemon: aguardando 30 segundos antes de tentar novamente...');
      await sleep(30000);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Graceful shutdown.                                                  */
/* ------------------------------------------------------------------ */

process.on('SIGINT', async () => {
  log.info('daemon: recebendo SIGINT, encerrando...');
  await closeDatabase();
  log.info('daemon: encerrado.');
  process.exit(0);
});

process.on('SIGTERM', async () => {
  log.info('daemon: recebendo SIGTERM, encerrando...');
  await closeDatabase();
  log.info('daemon: encerrado.');
  process.exit(0);
});

/* ------------------------------------------------------------------ */
/* Entry point.                                                        */
/* ------------------------------------------------------------------ */

if (require.main === module) {
  main().catch(async (err) => {
    log.error('daemon: erro fatal', err);
    await closeDatabase();
    process.exit(1);
  });
}