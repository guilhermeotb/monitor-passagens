/**
 * Testa a derivacao do comparativo por fonte que o /checar mostra.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { melhorPorFonte } from '../src/services/monitor.service';
import type { Offer } from '../src/providers/types';

function oferta(campos: Partial<Offer> = {}): Offer {
  return {
    price: 100,
    currency: 'BRL',
    airline: null,
    cabin: null,
    checkedBags: null,
    stopsOut: null,
    stopsRet: null,
    departAt: null,
    returnAt: null,
    arrivalAt: null,
    via: null,
    link: null,
    raw: null,
    ...campos,
  };
}

test('melhorPorFonte fica com a mais barata de cada fonte e ordena pelo preco', () => {
  const fontes = melhorPorFonte(
    [
      oferta({ price: 950, source: 'google', link: 'https://google.com/1' }),
      oferta({ price: 904, source: 'kiwi', link: 'https://kiwi.com/1' }),
      oferta({ price: 880, source: 'kiwi', link: 'https://kiwi.com/2' }),
      oferta({ price: 1200, source: 'maxmilhas' }),
    ],
    'kiwi',
  );
  assert.deepEqual(fontes, [
    { source: 'kiwi', price: 880, link: 'https://kiwi.com/2' },
    { source: 'google', price: 950, link: 'https://google.com/1' },
    { source: 'maxmilhas', price: 1200, link: null },
  ]);
});

test('melhorPorFonte rotula com o fallback quando a oferta nao marca a fonte', () => {
  assert.deepEqual(melhorPorFonte([oferta({ price: 500 })], 'travelpayouts'), [
    { source: 'travelpayouts', price: 500, link: null },
  ]);
});

test('melhorPorFonte lista toda fonte consultada; sem oferta elegivel fica com preco null', () => {
  const fontes = melhorPorFonte(
    [oferta({ price: 904, source: 'kiwi', link: 'https://kiwi.com/1' })],
    'kiwi',
    ['google', 'maxmilhas', 'kiwi'],
  );
  /* Com preco primeiro (mesmo fora da ordem consultada), sem oferta por ultimo. */
  assert.deepEqual(fontes, [
    { source: 'kiwi', price: 904, link: 'https://kiwi.com/1' },
    { source: 'google', price: null, link: null },
    { source: 'maxmilhas', price: null, link: null },
  ]);
});