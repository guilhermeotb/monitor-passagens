/**
 * Testa as partes puras do bot: parsing de comando, argumentos de /rota,
 * divisao de mensagem e os formatadores que viram texto no chat.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { dividirMensagem, formatarRotas, formatarResultado, parseArgsRota, parseComando } from '../src/cli/bot';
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

test('formatarRotas esconde a linha de voo quando nao ha melhor oferta', () => {
  const texto = formatarRotas([rota()]);
  assert.ok(!texto.includes('🕐'));
  assert.ok(!texto.includes('Ver oferta'));
});

test('formatarRotas mostra horarios, cia e conexao da melhor oferta', () => {
  const texto = formatarRotas([
    rota({
      bestOffer: {
        price: 380,
        currency: 'BRL',
        airline: 'Gol',
        cabin: 'ECONOMY',
        checked_bags: null,
        stops_out: 1,
        stops_ret: null,
        depart_at: '2026-12-20T08:25:00.000Z',
        return_at: null,
        arrival_at: '2026-12-20T10:50:00.000Z',
        via: 'REC',
        link: 'https://exemplo.com/oferta',
        source: 'kiwi',
      },
    }),
  ]);
  assert.ok(texto.includes('Gol'));
  assert.ok(texto.includes('conexao REC'));
  assert.ok(texto.includes('Ver oferta'));
  /* O horario exato depende do fuso de quem roda o teste — so a forma. */
  assert.ok(/🕐 \d{2}:\d{2}/.test(texto));
});

test('formatarRotas marca (+1) na chegada quando o dia vira no fuso local', () => {
  const texto = formatarRotas([
    rota({
      bestOffer: {
        price: 380,
        currency: 'BRL',
        airline: 'Gol',
        cabin: 'ECONOMY',
        checked_bags: null,
        stops_out: 1,
        stops_ret: null,
        /* 24h exatas: a diferenca de dia local e +1 em qualquer fuso. */
        depart_at: '2027-01-02T02:00:00.000Z',
        return_at: null,
        arrival_at: '2027-01-03T02:00:00.000Z',
        via: null,
        link: null,
        source: 'kiwi',
      },
    }),
  ]);
  assert.ok(texto.includes('(+1)'));
});

test('formatarResultado mostra onde, data, preco e detalhes do voo', () => {
  const texto = formatarResultado([
    {
      routeId: 1,
      status: 'ok',
      provider: 'kiwi',
      bestPrice: 380,
      bestDate: '2026-12-20',
      bestLink: 'https://exemplo.com/oferta',
      origin: 'FOR',
      destination: 'BSB',
      bestAirline: 'Gol Transportes Aereos',
      bestDepartAt: '2026-12-20T05:25:00',
      bestArrivalAt: '2026-12-20T07:50:00',
      bestVia: null,
      bestStops: 0,
      previousBest: 420,
    },
  ]).replace(/\u00A0/g, ' ');
  assert.ok(texto.includes('FOR→BSB'));
  assert.ok(texto.includes('20/12'));
  assert.ok(texto.includes('R$ 380'));
  assert.ok(texto.includes('(antes R$ 420)'));
  assert.ok(texto.includes('05:25 → 07:50'));
  assert.ok(texto.includes('Gol Transportes Aereos'));
  assert.ok(texto.includes('direto'));
  assert.ok(texto.includes('Ver oferta'));
});

test('formatarResultado marca dia seguinte na chegada com (+N)', () => {
  const texto = formatarResultado([
    {
      routeId: 6,
      status: 'ok',
      bestPrice: 900,
      provider: 'kiwi',
      bestDepartAt: '2027-01-01T23:30:00',
      bestArrivalAt: '2027-01-02T18:45:00',
    },
    {
      routeId: 7,
      status: 'ok',
      bestPrice: 950,
      provider: 'kiwi',
      bestDepartAt: '2027-01-01T22:00:00',
      bestArrivalAt: '2027-01-03T06:00:00',
    },
  ]);
  assert.ok(texto.includes('23:30 → 18:45(+1)'));
  assert.ok(texto.includes('06:00(+2)'));
});

test('formatarResultado marca conexao quando ha escala', () => {
  const texto = formatarResultado([
    {
      routeId: 2,
      status: 'ok',
      bestPrice: 500,
      provider: 'google',
      origin: 'FOR',
      destination: 'SSA',
      bestVia: 'REC',
      bestStops: 1,
    },
  ]);
  assert.ok(texto.includes('conexao REC'));
  assert.ok(!texto.includes('direto'));
});

test('formatarResultado nao inventa horario nem link quando faltam', () => {
  const texto = formatarResultado([
    { routeId: 3, status: 'ok', bestPrice: 400, provider: 'kiwi', bestAirline: 'Azul', bestStops: 0 },
  ]);
  assert.ok(!texto.includes('🕐'));
  assert.ok(!texto.includes('Ver oferta'));
  assert.ok(texto.includes('Azul'));
  assert.ok(texto.includes('direto'));
  /* Sem fontes no resultado, a linha do comparativo nao aparece. */
  assert.ok(!texto.includes('fontes:'));
});

test('formatarResultado identifica a rota mesmo sem oferta ou com erro', () => {
  const texto = formatarResultado([
    { routeId: 4, status: 'empty', origin: 'FOR', destination: 'SSA' },
    { routeId: 5, status: 'error', origin: 'FOR', destination: 'SSA', error: 'timeout <dos provedores>' },
  ]);
  assert.ok(texto.includes('rota #4 FOR→SSA'));
  assert.ok(texto.includes('rota #5 FOR→SSA'));
  assert.ok(texto.includes('timeout &lt;dos provedores&gt;'));
});

test('formatarResultado compara as fontes com preco e link da oferta', () => {
  const texto = formatarResultado([
    {
      routeId: 1,
      status: 'ok',
      provider: 'kiwi+google',
      bestPrice: 904,
      origin: 'POA',
      destination: 'BSB',
      fontes: [
        { source: 'kiwi', price: 904, link: 'https://kiwi.com/oferta' },
        { source: 'google', price: 1050, link: null },
      ],
    },
  ]).replace(/\u00A0/g, ' ');
  assert.ok(texto.includes('fontes: <a href="https://kiwi.com/oferta">🥇 kiwi R$ 904</a>'));
  assert.ok(texto.includes(' · google R$ 1.050'));
  /* Fonte sem link nao vira ancora; a mais barata vem primeiro. */
  assert.ok(!texto.includes('<a href="https://google'));
  assert.ok(texto.indexOf('kiwi R$ 904') < texto.indexOf('google R$ 1.050'));
});