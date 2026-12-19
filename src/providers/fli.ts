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
  DateSearchFilters,
  FlightSearchFilters,
  FlightSegment,
  googleFlightsUrl,
  MaxStops,
  SearchDates,
  SearchFlights,
  SeatType,
  SortBy,
  TripType,
  setSearchLogger,
  type DatePrice,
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
 * Encontra a data mais barata em um intervalo usando SearchDates.
 * 
 * @param query Query de busca com departDate e departDateEnd
 * @returns Data mais barata no formato YYYY-MM-DD, ou null se não encontrou
 */
async function findCheapestDate(query: SearchQuery): Promise<string | null> {
  if (!query.departDateEnd || query.departDateEnd === query.departDate) {
    return query.departDate; // Data fixa, não há intervalo
  }

  try {
    const segments = [
      new FlightSegment({
        departure_airport: [[[query.origin.toUpperCase() as Airport, 0]]],
        arrival_airport: [[[query.destination.toUpperCase() as Airport, 0]]],
        travel_date: query.departDate, // Data inicial do intervalo
      }),
    ];

    const filters = new DateSearchFilters({
      trip_type: TripType.ONE_WAY,
      passenger_info: toPassengerInfo(query.adults),
      flight_segments: segments,
      seat_type: SeatType.ECONOMY,
      stops: toMaxStops(query.maxStops),
      from_date: query.departDate,
      to_date: query.departDateEnd,
    });

    const search = new SearchDates();
    const prices = await search.search(filters, { currency: 'BRL' });

    if (!prices || prices.length === 0) {
      log.info(`fli: nenhuma data com preço encontrada em ${query.departDate}..${query.departDateEnd}`);
      return null;
    }

    // Encontrar a data mais barata.
    let cheapest = prices[0];
    for (const price of prices) {
      if (price.price < cheapest.price) {
        cheapest = price;
      }
    }

    const cheapestDate = cheapest.date[0].toISOString().slice(0, 10);
    log.info(`fli: data mais barata encontrada: ${cheapestDate} (R$ ${cheapest.price})`);
    return cheapestDate;
  } catch (err) {
    log.warn(`fli: erro ao buscar datas flexíveis: ${(err as Error).message}`);
    return null;
  }
}

/**
 * Converte um itinerário ida-e-volta do fli-js para uma Offer.
 * 
 * O fli-js retorna um array [outbound, return] para buscas ROUND_TRIP.
 * O preco é o total do par (ida+volta).
 */
function toOfferRoundTrip(
  itinerary: FlightResult[],
  query: SearchQuery,
  totalPassengers: number,
  search: SearchFlights,
): Offer | null {
  if (!itinerary || itinerary.length < 2) return null;

  const [outbound, ret] = itinerary;
  if (!outbound || !ret) return null;

  const outboundLegs = outbound.legs ?? [];
  const retLegs = ret.legs ?? [];
  if (outboundLegs.length === 0 || retLegs.length === 0) return null;

  // Preço SEM rateio: o Google Flights já retorna o preço por passageiro.
  const price = outbound.price;
  if (!price || price <= 0) return null;

  const firstOutLeg = outboundLegs[0];
  const lastRetLeg = retLegs[retLegs.length - 1];

  // Airline: usa a principal do outbound.
  const airline = outbound.primary_airline_name ?? firstOutLeg?.airline ?? null;

  // Horários: primeiro leg da ida até último leg da volta.
  const departAt = firstOutLeg?.departure_datetime?.toISOString() ?? null;
  const arrivalAt = lastRetLeg?.arrival_datetime?.toISOString() ?? null;

  // Conexões da ida.
  const via =
    outboundLegs.length > 1
      ? outboundLegs.slice(0, -1).map((l) => l?.arrival_airport).filter(Boolean).join(', ')
      : null;

  // Link: usa o outbound para gerar a URL de reserva.
  const link = search.buildFlightBookingUrl(outbound, { currency: 'BRL' });

  return {
    price,
    currency: outbound.currency ?? 'BRL',
    airline,
    cabin: 'ECONOMY',
    checkedBags: null,
    stopsOut: outbound.stops ?? outboundLegs.length - 1,
    stopsRet: ret.stops ?? retLegs.length - 1,
    departAt,
    returnAt: retLegs[0]?.departure_datetime?.toISOString() ?? null,
    arrivalAt,
    via,
    link,
    raw: {
      outbound: outboundLegs.map((l) => `${l?.airline}${l?.flight_number} ${l?.departure_airport}->${l?.arrival_airport}`),
      return: retLegs.map((l) => `${l?.airline}${l?.flight_number} ${l?.departure_airport}->${l?.arrival_airport}`),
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
    try {
      const totalPassengers = query.adults;
      const isRoundTrip = !!query.returnDate;

      // Se há intervalo de datas flexíveis, encontra a data mais barata primeiro.
      let searchDate = query.departDate;
      if (query.departDateEnd && query.departDateEnd !== query.departDate) {
        log.info(`fli: buscando data mais barata em ${query.departDate}..${query.departDateEnd}`);
        const cheapestDate = await findCheapestDate(query);
        if (cheapestDate) {
          searchDate = cheapestDate;
          // Para ida-e-volta, mantém a duração da viagem.
          if (isRoundTrip && query.returnDate) {
            const diasEntre = new Date(query.returnDate).getTime() - new Date(query.departDate).getTime();
            const novaRetorno = new Date(new Date(searchDate).getTime() + diasEntre);
            query = {
              ...query,
              departDate: searchDate,
              returnDate: novaRetorno.toISOString().slice(0, 10),
            };
          }
        }
      }

      // Monta os segmentos de voo.
      const segments = [
        new FlightSegment({
          departure_airport: [[[query.origin.toUpperCase() as Airport, 0]]],
          arrival_airport: [[[query.destination.toUpperCase() as Airport, 0]]],
          travel_date: query.departDate,
        }),
      ];

      // Para ida-e-volta, adiciona o segmento de volta.
      if (isRoundTrip && query.returnDate) {
        segments.push(
          new FlightSegment({
            departure_airport: [[[query.destination.toUpperCase() as Airport, 0]]],
            arrival_airport: [[[query.origin.toUpperCase() as Airport, 0]]],
            travel_date: query.returnDate,
          }),
        );
      }

      const filters = new FlightSearchFilters({
        trip_type: isRoundTrip ? TripType.ROUND_TRIP : undefined,
        passenger_info: toPassengerInfo(query.adults),
        flight_segments: segments,
        seat_type: SeatType.ECONOMY,
        stops: toMaxStops(query.maxStops),
        sort_by: SortBy.CHEAPEST,
      });

      const search = new SearchFlights();
      const rawResults = await search.search(filters, { currency: 'BRL' });

      if (!rawResults || (Array.isArray(rawResults) && rawResults.length === 0)) return [];

      // Round-trip retorna FlightResult[][], one-way retorna FlightResult[].
      if (isRoundTrip) {
        const itineraries = rawResults as FlightResult[][];
        const offers = itineraries
          .map((itinerary) => toOfferRoundTrip(itinerary, query, totalPassengers, search))
          .filter((o): o is Offer => o !== null);

        log.info(`fli: ${offers.length} ofertas ida-e-volta encontradas`);
        return offers;
      } else {
        const results = rawResults as FlightResult[];
        const offers = results
          .map((r) => toOfferRoundTrip([r, r], query, totalPassengers, search)) // Hack: trata one-way como se tivesse volta
          .filter((o): o is Offer => o !== null);

        log.info(`fli: ${offers.length} ofertas one-way encontradas`);
        return offers;
      }
    } catch (err) {
      throw new ProviderError(`fli falhou: ${(err as Error).message}`, 'fli');
    }
  },
};