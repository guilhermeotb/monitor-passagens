/**
 * Testa as partes puras do bot: parsing de comando, argumentos de /rota,
 * divisao de mensagem e os formatadores que viram texto no chat.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { dividirMensagem, formatarRotas, parseArgsRota, parseComando } from '../src/cli/bot';
import type { RouteSummary } from '../src/services/route.service';

function rota(campos: Partial<RouteSummary> = {}): RouteSummary {
  return {
    id: 3,
    origin: 'FOR',
    destination: 'GRU',
    depart_date: '2026-05-10',
    return_date: null,
    depart_window_days: 3,
    adults: 1,
    price_limit: 1500,
    max_stops: 2,
    require_checked_bag: 0,
    alert_mode: 'queda',
    report_time: null,
    notes: null,
    active: 1,
    created_at: new Date('2026-12-01T12:00:00Z'),
    current: 1234,
    previous: 1500,
    variation: -266,
    variationPct: -17.7,
    lowest: 1234,
    highest: 1500,
    average: 1367,
    checks: 4,
    bestOffer: null,
    lastCheck: null,
    history: [],
    byDate: [],
    ...campos,
  };
}

test('parseComando separa nome e argumentos, ignorando @username', () => {
  assert.deepEqual(parseComando('/rota FOR GRU 2026-05-10 flex:2'), {
    nome: 'rota',
    args: ['FOR', 'GRU', '2026-05-10', 'flex:2'],
  });
  assert.deepEqual(parseComando('/start@MeuBot'), { nome: 'start', args: [] });
  assert.deepEqual(parseComando('  /AJUDA  '), { nome: 'ajuda', args: [] });
  assert.equal(parseComando('oi, tudo bem?'), null);
});

test('parseArgsRota transforma posicionais e flags no corpo da rota', () => {
  assert.deepEqual(parseArgsRota(['FOR', 'GRU', '2026-05-10']), {
    origin: 'FOR',
    destination: 'GRU',
    depart_date: '2026-05-10',
  });

  assert.deepEqual(
    parseArgsRota([
      'FOR', 'GRU', '2026-05-10', '2026-05-17',
      'flex:2', 'limite:1500', 'adultos:2', 'conexoes:1', 'bag',
    ]),
    {
      origin: 'FOR',
      destination: 'GRU',
      depart_date: '2026-05-10',
      return_date: '2026-05-17',
      depart_window_days: '2',
      price_limit: '1500',
      adults: '2',
      max_stops: '1',
      require_checked_bag: 1,
    },
  );

  /* Flag logo apos a data de ida nao e data de volta. */
  const semVolta = parseArgsRota(['FOR', 'GRU', '2026-05-10', 'flex:3']);
  assert.equal(semVolta.return_date, undefined);
  assert.equal(semVolta.depart_window_days, '3');

  /* modo: vira alert_mode no corpo. */
  assert.equal(
    parseArgsRota(['FOR', 'GRU', '2026-05-10', 'modo:completa']).alert_mode,
    'completa',
  );

  /* hora: vira report_time no corpo. */
  assert.equal(
    parseArgsRota(['FOR', 'GRU', '2026-10-08', 'hora:09:00']).report_time,
    '09:00',
  );
});

test('dividirMensagem respeita o limite cortando em linhas', () => {
  assert.deepEqual(dividirMensagem('curta'), ['curta']);

  const linha = 'x'.repeat(3000);
  const duasLinhas = `${linha}\n${linha}`;
  assert.deepEqual(dividirMensagem(duasLinhas), [linha, linha]);

  const umaLinha = 'y'.repeat(9000);
  const partes = dividirMensagem(umaLinha);
  assert.equal(partes.length, 3);
  for (const p of partes) assert.ok(p.length <= 4000);
  assert.equal(partes.join(''), umaLinha);
});

test('formatarRotas resume cadastro, preco e limites', () => {
  assert.equal(formatarRotas([]), '🗺️ Nenhuma rota cadastrada. Exemplo: /rota FOR GRU 2026-05-10');

  /* toLocaleString em pt-BR emite espaco inseparavel depois de "R$". */
  const texto = formatarRotas([rota()]).replace(/\u00A0/g, ' ');
  assert.ok(texto.includes('FOR→GRU'));
  assert.ok(texto.includes('2026-05-10'));
  assert.ok(texto.includes('±3d'));
  assert.ok(texto.includes('R$ 1.234'));
  assert.ok(texto.includes('limite R$ 1.500'));
  assert.ok(texto.includes('4 consulta(s)'));

  const semPreco = formatarRotas([
    rota({ current: null, depart_window_days: 0, return_date: '2026-05-17', active: 0 }),
  ]);
  assert.ok(semPreco.includes('sem consulta ainda'));
  assert.ok(semPreco.includes('→ GRU 2026-05-17'));
  assert.ok(semPreco.includes('💤 inativa'));
  assert.ok(!semPreco.includes('±'));
});

test('formatarRotas marca a rota que esta em modo completa', () => {
  const completa = formatarRotas([rota({ alert_mode: 'completa' })]).replace(/\u00A0/g, ' ');
  assert.ok(completa.includes('🔔 completa'));

  const queda = formatarRotas([rota({ alert_mode: 'queda' })]).replace(/\u00A0/g, ' ');
  assert.ok(!queda.includes('🔔'));
});

test('formatarRotas marca a rota que tem relatorio de horario', () => {
  const comHora = formatarRotas([rota({ report_time: '09:00' })]).replace(/\u00A0/g, ' ');
  assert.ok(comHora.includes('🕐 09:00'));

  const semHora = formatarRotas([rota({ report_time: null })]).replace(/\u00A0/g, ' ');
  assert.ok(!semHora.includes('🕐'));
});