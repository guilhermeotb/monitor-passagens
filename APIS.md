# APIs de voos — referência de capacidades

> O que cada fonte de preço oferece, o contrato da busca e o que dá (ou não dá)
> para construir no bot a partir dos dados disponíveis.
> Levantamento de 2026-12-17, no commit `e46e3bcb` (branch `bot-telegram`).
> Operação — horários, disjuntor, painel: [README.md](README.md).

## Visão geral

O bot não usa uma API só: há **5 provedores de preço** em `src/providers/`,
todos adaptados para um único contrato (`Offer`). Só são consultados os
**configurados**, na ordem de `PROVIDER_ORDER` (padrão `kiwi,maxmilhas,google`,
`src/config.ts:48`) — um provedor fora da ordem nem entra na rodada, mesmo com
token no `.env`.

| Fonte | Chave? | Ativa no padrão? |
|---|---|---|
| Kiwi (Skypicker) | não | sim |
| MaxMilhas | não | sim |
| Google Flights | não | sim |
| Travelpayouts | `TRAVELPAYOUTS_TOKEN` | não |
| Amadeus | `AMADEUS_CLIENT_ID` + `AMADEUS_CLIENT_SECRET` | não |

Para ativar as opcionais são **duas coisas**: o token no `.env` *e* o nome em
`PROVIDER_ORDER`, ex. `PROVIDER_ORDER=kiwi,travelpayouts,amadeus`.

## O contrato

### O que dá para buscar — `SearchQuery` (`src/providers/types.ts:3`)

| Campo | Significado |
|---|---|
| `origin` / `destination` | código IATA (FOR, GRU, BSB…) |
| `departDate` | data da ida (YYYY-MM-DD) |
| `departDateEnd` | fim da janela de ida (flexibilidade ± N dias da rota) |
| `returnDate` | data da volta; `null` = somente ida |
| `adults` | nº de adultos |
| `maxStops` | paradas máximas (filtro no servidor onde suportado) |

O contrato **não prevê**: crianças/bebês (a Kiwi fixa `children: 0, infants: 0`
na consulta), classe de cabine (a busca é **sempre economia** nas 5 fontes),
companhia específica e horário do dia. "Só voo direto" existe: `maxStops: 0`.

### O que volta — `Offer` (`src/providers/types.ts:16`)

`price` · `currency` · `airline` · `cabin` · `checkedBags` (`null` = a fonte não
informa) · `stopsOut`/`stopsRet` · `departAt`/`returnAt` · `link` (deep-link de
compra) · `source` (qual fonte trouxe) · `queryDate` (data consultada, rede
quando `departAt` falta) · `raw` (payload completo da fonte).

`offerDate(offer)` (`types.ts:43`) resolve o dia da oferta: `departAt` ou,
faltando, `queryDate` — é o que o filtro de janela usa.

O que **não** está normalizado (só existe dentro de `raw`, em formato próprio de
cada fonte): número do voo, duração, cidades de conexão, lugares restantes,
regras de reembolso/mudança, milhas.

### A interface — `PriceProvider` (`src/providers/types.ts:47`)

- `name` e `isConfigured()` (`types.ts:50`) — `false` sem credenciais no `.env`;
  os três scrapers retornam `true` sempre.
- `supportsWindow?(query)` (`types.ts:57`) — `true` = resolve a janela inteira
  numa chamada; sem ele, o orquestrador consulta dia a dia
  (`consultarComJanela`, `index.ts:81`).
- `search(query) → Offer[]`.

## Matriz por fonte

| | **Kiwi** | **MaxMilhas** | **Google** | **Travelpayouts**\* | **Amadeus**\* |
|---|---|---|---|---|---|
| Endpoint | GraphQL `api.skypicker.com/umbrella/v2/graphql` | página → BFF `bff-mall.maxmilhas.com.br` (2 etapas) | RPC interno `GetShoppingResults` | `api.travelpayouts.com/aviasales/v3/prices_for_dates` | `api.amadeus.com/v2/shopping/flight-offers` (OAuth2) |
| Chave | nenhuma | nenhuma | nenhuma | `TRAVELPAYOUTS_TOKEN` | id + secret |
| Natureza do preço | ao vivo | ao vivo | tarifas publicadas | **cache de buscas recentes** (não é cotação ao vivo) | GDS preciso; sem tarifa exclusiva de low-cost |
| Semântica do preço | total (todos os Pax) | total (todos os Pax) | total (Pax + par, em ida-e-volta) | **por passageiro** — o adaptador multiplica por `adults` | total |
| Ida e volta | sim, par a par via orquestrador | sim | preço = total do par, mas a lista só traz opções de **ida** (`returnAt` nulo) | sim | sim |
| Janela em 1 chamada | **só ida** (`supportsWindow`, `kiwi.ts:126`) | não — dia a dia | não — dia a dia | não — dia a dia | não — dia a dia |
| Companhia | sim (`"GOL + Azul"` em conexão) | sim (nome via dicionário) | sim (`"GOL + Azul"`) | sim | sim (cia validadora) |
| Cabine | sim (`cabinClasses[0]`) | sim (EC/PE/EX/BU) | só ECONOMY (fixo) | só ECONOMY (fixo) | sim (`fareDetailsBySegment`) |
| Bagagem despachada | sim (`bagsInfo.includedCheckedBags`) | sim (sim/não → 1/0) | **não informa** | **não informa** | sim (quantidade; peso vira 1/0) |
| Paradas ida/volta | sim/sim | sim/sim | sim/ não | sim/sim (`transfers`/`return_transfers`) | sim/sim (segmentos − 1) |
| Horário ida/volta | sim/sim | sim/sim | sim/ não | sim/sim | sim/sim |
| Link de compra | kiwi.com | maxmilhas.com.br | busca do Google Voos | aviasales.com | **não devolve** |
| Paradas filtradas no servidor | sim (`maxStopsCount`) | — | sim (`stopsFilter`: 1=direto, 2=até 1, 3=até 2) | — | — |
| Latência típica | ~1–3 s | ~5–10 s | — | — | — |
| Estabilidade | API interna — pode mudar sem aviso | API interna — pode mudar sem aviso | RPC posicional — o mais frágil | oficial, estável | oficial, estável |

\* fora da ordem padrão; sem token **e** sem lugar em `PROVIDER_ORDER` não são
consultadas.

## Particularidades de cada fonte

### Kiwi — `src/providers/kiwi.ts`
- GraphQL do próprio site; introspecção aberta (curl de probe no README).
- Aceita intervalo de datas na **ida**; ida-e-volta vai par a par pelo
  orquestrador — um intervalo nas duas pontas devolveria pares com duração
  errada (10 noites virariam 30).
- `limit` 30 por dia, 100 na janela; timeout de 45 s; `maxStops` vira
  `maxStopsCount` no servidor.
- Se o schema mudar, o erro é explícito: *"GraphQL recusou a consulta (a API da
  Kiwi pode ter mudado)"*.

### MaxMilhas — `src/providers/maxmilhas.ts`
- Fluxo de 2 etapas, igual ao site: GET na página de busca cria uma
  `searchIntention` (UUID) e lista as companhias habilitadas; depois
  `/search/air-offer/offers/{id}/{cia}` no BFF, **uma chamada por companhia**.
- Cobre GOL, LATAM e Azul com tarifa brasileira, inclusive tarifas que só
  aparecem nos sites das companhias. Costuma achar o preço doméstico mais
  barato — por isso vem antes do Google na ordem padrão.

### Google Flights — `src/providers/google.ts`
- Endpoint RPC interno da página do Google Voos. Corpo é JSON posicional
  serializado duas vezes; a resposta começa com `)]}'` para não executar como
  script. O formato pode mudar sem aviso — todo o acoplamento está no arquivo.
- Burla o bloqueio de robô (Akamai) dos sites da LATAM/GOL/Azul: mostra as
  tarifas publicadas por elas, às vezes o que Kiwi e MaxMilhas não trazem.
- Em ida-e-volta o preço já é o total do par, mas escolher a volta exigiria uma
  segunda chamada por oferta — por isso `returnAt` fica nulo.

### Travelpayouts — `src/providers/travelpayouts.ts`
- Aviasales Data API v3. **Preço de cache**: o que foi visto em buscas
  recentes, não cotação ao vivo.
- Cobra por 1 passageiro; o adaptador multiplica por `adults` para comparar com
  o limite da rota.
- Boa cobertura de rotas domésticas do Brasil (GOL/LATAM/Azul). `checkedBags`
  sempre `null`, `cabin` sempre `ECONOMY`, `limit` 30 ordenado por preço.

### Amadeus — `src/providers/amadeus.ts`
- Self-Service com OAuth2; token cacheado com 60 s de folga. `AMADEUS_ENV`:
  `test` (dados limitados, quota generosa) ou `production` (quota mensal
  limitada).
- Preços de GDS: os mais precisos, mas não cobrem tarifas exclusivas dos sites
  das low-cost. **Não devolve deep-link de compra** (`link: null`).
- Traz os metadados mais completos entre as fontes com chave (bagagem e cabine
  reais); `max` 30 ofertas.

## Como a busca funciona

```mermaid
flowchart TD
    A["Rota cadastrada<br/>origem/destino, datas, adultos, max_stops, bagagem"] --> B["SearchQuery<br/>(monitor.service.ts:119)"]
    B --> C{"Flexibilidade ± N dias?"}
    C -- sim --> D["expandirJanela (index.ts:58):<br/>1 consulta por dia; a volta desliza<br/>mantendo as noites da viagem"]
    C -- não --> E
    D --> E["Fontes ativas em ordem (PROVIDER_ORDER)<br/>merge: todas em paralelo, junta tudo"]
    E --> F["Kiwi: janela inteira em 1 chamada (só ida)<br/>demais: dia a dia, pausa de 700 ms<br/>entre dias (index.ts:49)"]
    F --> G["Offer[] normalizado,<br/>cada uma com source"]
    G --> H["isEligible (monitor.service.ts:42):<br/>corta paradas acima de max_stops,<br/>bagagem zero se a rota exige,<br/>data fora da janela"]
    H --> I["best = a mais barata das elegíveis<br/>(monitor.service.ts:175)"]
    I --> J["alerta de queda / relatório de horário"]
```

O que importa saber:

- **A janela desliza o par inteiro**: a rota guarda a *duração* da viagem
  (noites entre ida e volta); 10 noites continuam 10 noites em qualquer dia da
  janela. Janela nos dois lados seria 7 × 7 = 49 consultas para devolver pares
  de duração que ninguém pediu.
- **`SEARCH_MAX_DATES`** (padrão 15) é o teto de dias por rota por rodada; o
  corte tira sempre os dias mais distantes da data escolhida, e aparece no log.
- **Dia que falha não derruba a janela**: só vira erro quando nenhum dia do
  período respondeu (`index.ts:81`).
- **`merge` (padrão)** consulta todas as fontes em paralelo e junta as ofertas,
  guardando de qual vieram cada uma (`searchAll`, `index.ts:124`);
  **`failover`** usa a primeira de `PROVIDER_ORDER` que responder
  (`searchWithFallback`, `index.ts:168`) — a escolha é
  `monitor.service.ts:112`.
- **Retentativas**: até `PROVIDER_RETRIES` (padrão 3) por requisição, espera
  2s → 6s → 18s + sorteio de até 1s; só `429` é retentado entre os 4xx;
  `Retry-After` vale quando vem, limitado a 60s.
- **Disjuntor por fonte** (`src/providers/health.ts`):
  `PROVIDER_BREAKER_FAILURES` (padrão 3) falhas seguidas suspendem a fonte por
  `PROVIDER_BREAKER_MINUTES` (padrão 15). Estado em memória, zera no restart.
  Se **todas** suspensas, o monitor consulta assim mesmo para sondar — ficar sem
  consultar ninguém é pior que tentar.

## O que dá e não dá para fazer no bot

### Já suportado pelos dados atuais

| Capacidade | Onde |
|---|---|
| Alerta de queda (%), preço-limite e menor histórico | `alert.service.ts` + `price_limit` da rota |
| Relatório de preço em horário fixo por rota (`/hora`) | `report_time` da rota |
| Filtro de paradas | `max_stops` → `maxStops` na busca; Kiwi e Google filtram no servidor |
| Exigir bagagem despachada | `require_checked_bag` → `isEligible` |
| Ida e volta + janela de datas | `returnDate` + `expandirJanela` |
| Link de compra na oferta | `Offer.link` (todas as fontes menos Amadeus) |
| Histórico de preço e sparkline | tabela `offers` |
| Comparar fontes num trecho sem cadastrar rota | `npm run comparar FOR SSA 2026-12-10` |

### Limitado

- **Bagagem**: `require_checked_bag` só exclui com certeza quando a fonte
  informa (`checkedBags === 0`). Google e Travelpayouts devolvem `null`, e
  oferta com `null` passa do filtro — nesses casos a exigência é decorativa.
- **Cabine**: existe no `Offer`, mas a busca é sempre economia; Google e
  Travelpayouts devolvem `ECONOMY` fixo.
- **Companhia e horário**: não há filtro no servidor, mas `airline` e `departAt`
  vêm em toda oferta — dá para filtrar/ordenar localmente no resultado.

### Não dá (com o contrato atual)

- Buscar crianças/bebês, classe executiva ou companhia específica **na busca** —
  o `SearchQuery` nem prevê; a Kiwi fixa `children: 0, infants: 0`.
- Bagagem despachada vinda de Google/Travelpayouts (não informam).
- Link de compra do Amadeus (não devolve).
- Número do voo, duração, cidades de conexão, lugares restantes, regras de
  reembolso — só em `raw`, em formato próprio de cada fonte. Daria para extrair
  com parser por fonte, sem garantia de sobreviver à mudança do endpoint.
- Cotação ao vivo do Travelpayouts — a API devolve cache de buscas recentes.

## Fontes já testadas e descartadas

Detalhes no README. Resumo: **Skyscanner** (PerimeterX, 403 com captcha em
todos os endpoints), **Decolar** (captcha em todo o domínio), **Skiplagged**
(Cloudflare) e a **página HTML do Google Voos** (os voos só chegam via
JavaScript — por isso o adaptador usa o endpoint RPC interno).

## Onde mexer quando algo mudar

| Situação | Arquivo |
|---|---|
| Kiwi mudou o schema GraphQL | `src/providers/kiwi.ts` (introspecção aberta, ver README) |
| MaxMilhas ou Google mudaram o formato | `src/providers/maxmilhas.ts` / `src/providers/google.ts` |
| Contrato da oferta ou da busca | `src/providers/types.ts` |
| Ordem/modo/fontes das consultas | `src/config.ts:48,56` + `.env` |
| Filtros de elegibilidade | `src/services/monitor.service.ts:42` |
| Janela de datas e custo por rodada | `src/providers/index.ts:58` + `SEARCH_MAX_DATES` |