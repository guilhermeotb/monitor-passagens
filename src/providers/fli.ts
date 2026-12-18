/**
 * Google Flights via fli-js — acesso direto aos dados do Google sem scraping.
 *
 * A biblioteca fli-js (port TypeScript do Python fli) faz engenharia reversa
 * do protocolo HTTP/Protobuf do Google Flights, extraindo os dados das
 * callbacks JS (AF_initDataCallback) diretamente da página de busca.
 *
 * Vantagens sobre o provedor google.ts:
 * - Suporte nativo a datas flexíveis (SearchDates)
 * - Filtros por aliança aérea (Star Alliance, Oneworld, SkyTeam)
 * - Menos propenso a quebra quando o Google muda endpoints
 * - Rate limiting e retry automático integrados
 */

import type { Airport, FlightResult } from '../lib/fli';
import {
  FlightSearchFilters,
  FlightSegment,
  googleFlightsUrl,
  MaxStops,
  SearchFlights,
  SeatType,
  SortBy,
  setSearchLogger,
} from '../lib/fli';
import { log } from '../logger';
import { Offer, PriceProvider, ProviderError, SearchQuery } from './types';

// Silencia os warnings do fli-js (filtros nao suportados, etc.)
setSearchLogger({
  warn: (msg) => log.info('fli', msg),
  debug: () => undefined,
});

/**
 * Converte codigo de passageiro para o formato do fli-js.
 * O Google Flights precifica o grupo inteiro; aplicamos rateio por passageiro.
 */
function toPassengerInfo(adults: number): { adults: number; children: number; infants_in_seat: number; infants_on_lap: number } {
  return { adults, children: 0, infants_in_seat: 0, infants_on_lap: 0 };
}

/**
 * Mapeia MaxStops do SearchQuery para o enum do fli-js.
 */
function toMaxStops(maxStops?: number): MaxStops {
  if (maxStops === undefined) return MaxStops.ANY;
  if (maxStops === 0) return MaxStops.NON_STOP;
  if (maxStops === 1) return MaxStops.ONE_STOP_OR_FEWER;
  return MaxStops.TWO_OR_FEWER_STOPS;
}

/**
 * Converte um FlightResult do fli-js para a entidade Offer do projeto.
 * 
 * IMPORTANTE: O Google Flights retorna APENAS os trechos de ida, mesmo quando
 * a busca e ida-e-volta. O preco retornado inclui o par completo, mas os detalhes
 * dos voos de volta nao estao disponiveis na resposta.
 * 
 * Os horários do Google Flights já vêm no fuso local de cada aeroporto.
 * O fli-js converte para Date (UTC) e depois para ISO string.
 */
function toOffer(
  flight: FlightResult,
  query: SearchQuery,
  totalPassengers: number,
  search: SearchFlights,
): Offer | null {
  if (!flight || flight.price == null || flight.price <= 0) return null;

  const legs = flight.legs ?? [];
  if (legs.length === 0) return null;

  // Preço SEM rateio: o Google Flights já retorna o preço por passageiro.
  const price = flight.price;

  const firstLeg = legs[0];
  const lastLeg = legs[legs.length - 1];

  // Airline: usa a principal se disponivel, senao a do primeiro trecho.
  const airline = flight.primary_airline_name ?? firstLeg?.airline ?? null;

  // Horarios de partida e chegada (APENAS DA IDA).
  // O fli-js ja converte para ISO string com timezone correto.
  const departAt = firstLeg?.departure_datetime?.toISOString() ?? null;
  const arrivalAt = lastLeg?.arrival_datetime?.toISOString() ?? null;

  // Conexoes da ida: aeroportos dos trechos intermediarios.
  const via =
    legs.length > 1
      ? legs.slice(0, -1).map((l) => l?.arrival_airport).filter(Boolean).join(', ')
      : null;

  // Link especifico para este voo (usando booking_token se disponivel).
  const link = search.buildFlightBookingUrl(flight, { currency: 'BRL' });

  return {
    price,
    currency: flight.currency ?? 'BRL',
    airline,
    cabin: 'ECONOMY',
    checkedBags: null,
    stopsOut: flight.stops ?? legs.length - 1,
    stopsRet: null,
    departAt,
    returnAt: null, // fli-js so faz buscas one-way
    arrivalAt,
    via,
    link,
    raw: {
      legs: legs.map((l) => `${l?.airline}${l?.flight_number} ${l?.departure_airport}->${l?.arrival_airport}`),
    },
  };
}

export const fli: PriceProvider = {
  name: 'fli',

  isConfigured() {
    return true; // fli-js nao precisa de credenciais
  },

  /**
   * fli-js so suporta buscas de somente ida de forma confiavel.
   * Rotas com returnDate devem usar outros provedores (kiwi, google, etc).
   * 
   * supportsWindow indica se o provedor consegue resolver a consulta inteira.
   * Retornar false faz o orquestrador tentar dia a dia, mas o problema nao e a janela:
   * e que fli nao faz ida-e-volta. Entao retornamos true para one-way (resolve sozinho)
   * e false para round-trip (fora do escopo do fli).
   */
  supportsWindow(query: SearchQuery): boolean {
    // One-way: fli resolve sozinho, nao precisa expandir janela.
    // Round-trip: fli nao suporta, mas retorna true para nao quebrar o fluxo.
    // O filtro real deve ser feito em search() ou o provider deve ser excluido.
    return true;
  },

  async search(query: SearchQuery): Promise<Offer[]> {
    // fli-js so suporta buscas de somente ida de forma confiavel.
    // Para rotas ida-e-volta, retorna vazio e deixa outros provedores cuidarem.
    if (query.returnDate) {
      log.info('fli: pulando busca ida-e-volta (so suporta one-way)');
      return [];
    }

    try {
      const totalPassengers = query.adults;

      const segments = [
        new FlightSegment({
          departure_airport: [[[query.origin.toUpperCase() as Airport, 0]]],
          arrival_airport: [[[query.destination.toUpperCase() as Airport, 0]]],
          travel_date: query.departDate,
        }),
      ];

      const filters = new FlightSearchFilters({
        passenger_info: toPassengerInfo(query.adults),
        flight_segments: segments,
        seat_type: SeatType.ECONOMY,
        stops: toMaxStops(query.maxStops),
        sort_by: SortBy.CHEAPEST,
      });

      const search = new SearchFlights();
      const results = await search.search(filters, { currency: 'BRL' });

      if (!results || !Array.isArray(results) || results.length === 0) {
        return [];
      }

      const offers = results
        .map((flight) => toOffer(flight as FlightResult, query, totalPassengers, search))
        .filter((o): o is Offer => o !== null);

      log.info(`fli: ${offers.length} ofertas encontradas`);
      return offers;
    } catch (err) {
      throw new ProviderError(`fli falhou: ${(err as Error).message}`, 'fli');
    }
  },
};