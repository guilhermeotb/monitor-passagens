/**
 * Testa o relato de mudanca do modo 'completa': a decisao pura de quando e
 * como reportar a variacao de preco desde a ultima consulta.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { relatorioHorario, relatoMudanca } from '../src/services/alert.service';
import type { Route } from '../src/db/entities/route.entity';

const norm = (s: string) => s.replace(/\u00A0/g, ' ');

function rota(alert_mode: string): Pick<Route, 'alert_mode' | 'origin' | 'destination'> {
  return { alert_mode, origin: 'FOR', destination: 'GRU' };
}

test('modo queda nao relata mudanca nenhuma', () => {
  assert.equal(relatoMudanca(rota('queda'), 1200, 1500), null);
});

test('nao relata na primeira consulta, sem preco anterior', () => {
  assert.equal(relatoMudanca(rota('completa'), 1200, null), null);
});

test('nao relata quando o preco ficou igual', () => {
  assert.equal(relatoMudanca(rota('completa'), 1500, 1500), null);
});

test('relata queda de preco no modo completa', () => {
  const relato = relatoMudanca(rota('completa'), 1200, 1500);
  assert.ok(relato);
  assert.equal(norm(relato.title), '✈️ FOR → GRU por R$ 1.200');
  assert.match(norm(relato.message), /📉 caiu 20\.0%/);
  assert.match(norm(relato.message), /R\$ 1\.500 -> R\$ 1\.200/);
});

test('relata alta de preco no modo completa', () => {
  const relato = relatoMudanca(rota('completa'), 1800, 1500);
  assert.ok(relato);
  assert.match(norm(relato.message), /📈 subiu 20\.0%/);
});

test('relatorio de horario mostra preco e hora sem data quando a rota e fixa', () => {
  const rotaFixa = {
    origin: 'FOR',
    destination: 'GRU',
    report_time: '09:00',
    depart_window_days: 0,
  };
  const rel = relatorioHorario(rotaFixa, 1234, null);
  assert.equal(norm(rel.title), '✈️ FOR → GRU por R$ 1.234');
  assert.match(norm(rel.message), /🕐 Relatorio das 09:00/);
});

test('relatorio de horario inclui a data do melhor preco quando ha janela', () => {
  const rotaJanela = {
    origin: 'FOR',
    destination: 'GRU',
    report_time: '09:00',
    depart_window_days: 3,
  };
  const rel = relatorioHorario(rotaJanela, 1234, '2026-10-08');
  assert.match(norm(rel.title), /em 08 out/);
});