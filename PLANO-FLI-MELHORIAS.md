# Plano de Melhorias - Provedor fli

## Análise de Capacidades do fli-js

### O que já existe e funciona ✅

1. **SearchFlights** (implementado)
   - One-way e ida-e-volta
   - Filtros por aerolinha, conexões, classe
   - Links de reserva via `buildFlightBookingUrl()`
   - Suporte a múltiplos passageiros (adultos)

2. **SearchDates** (disponível, não implementado)
   - Busca por intervalo de datas (até 93 dias)
   - Retorna preço por dia
   - Útil para encontrar a data mais barata
   - API: `new SearchDates().search(filters)`

### O que existe no Python mas NÃO no TypeScript ⚠️

1. **SearchExplore** (apenas Python)
   - Busca "para onde posso ir barato?"
   - Retorna dezenas de destinos com preço
   - Suporta regiões (EUROPE, ASIA, ANYWHERE)
   - **NÃO está no fli-js** - precisaria portar do Python

### O que NÃO existe ❌

1. **Busca por área geográfica** (multi-airport)
   - Google Flights não suporta nativamente
   - Teria que fazer múltiplas buscas (GRU, CGH, VCP separadamente)
   - fli-js não tem helper para isso

2. **Multi-city** (3+ trechos)
   - Google bloqueou via RPC (requer header assinado)
   - fli-js lança `SearchUnsupportedError`
   - Teria que fazer cada trecho separadamente

---

## Plano de Implementações

### Fase 1: Melhorias no provedor atual (baixa prioridade)

#### 1.1 Suporte a datas flexíveis com SearchDates
**Objetivo:** Permitir busca por intervalo de datas e encontrar o dia mais barato

**Implementação:**
```typescript
// src/providers/fli.ts
async searchFlexible(query: SearchQuery): Promise<Offer[]> {
  // Usar SearchDates para buscar intervalo
  const datesSearch = new SearchDates();
  const prices = await datesSearch.search({
    origin: query.origin,
    destination: query.destination,
    startDate: query.departDate,
    endDate: query.departDateEnd,
  });
  
  // Encontrar dia mais barato
  const cheapest = prices.reduce((min, p) => 
    p.price! < min.price! ? p : min
  );
  
  // Fazer busca normal na data mais barata
  return this.search({...query, departDate: cheapest.date});
}
```

**Benefício:** Usuário pode cadastrar rota com flexibilidade ±7 dias e o bot encontra automaticamente o dia mais barato

**Esforço:** Médio (~2-3 horas)

---

### Fase 2: Portar SearchExplore do Python (alta prioridade)

#### 2.1 Implementar SearchExplore em TypeScript
**Objetivo:** Permitir busca "para onde posso ir barato de GRU?"

**O que precisa:**
1. Portar `fli/search/explore.py` para TypeScript
2. Portar `fli/models/google_flights/explore.py` para TypeScript
3. Criar provider `fliExplore.ts`

**API esperada:**
```typescript
// src/providers/fli-explore.ts
const fliExplore: PriceProvider = {
  name: 'fli-explore',
  
  async search(query: SearchQuery): Promise<Offer[]> {
    // Se destination === 'ANYWHERE' ou região
    const explore = new SearchExplore();
    const result = await explore.search({
      origin: query.origin,
      destination: ExploreRegion.ANYWHERE,
      departure_date: query.departDate,
    });
    
    // Retornar top N destinos mais baratos
    return result.destinations
      .filter(d => d.price != null)
      .sort((a, b) => a.price! - b.price!)
      .slice(0, 10)
      .map(d => toOffer(d));
  }
}
```

**Benefício:** 
- Usuário pode cadastrar rota "GRU → ANYWHERE" e receber sugestões
- Descobre destinos baratos sem pesquisar um por um
- Útil para quem tem flexibilidade de destino

**Esforço:** Alto (~6-8 horas)
- Portar ~300 linhas de Python para TypeScript
- Testar com API real do Google
- Integrar com bot do Telegram

---

### Fase 3: Suporte a áreas geográficas (média prioridade)

#### 3.1 Múltiplos aeroportos por cidade
**Objetivo:** Buscar GRU+CGH+VCP juntos para rota internacional

**Implementação:**
```typescript
// Fazer múltiplas buscas em paralelo
const airports = ['GRU', 'CGH', 'VCP']; // São Paulo
const searches = airports.flatMap(orig => 
  airports.map(dest => 
    searchFli({origin: orig, destination: dest, ...})
  )
);

const results = await Promise.all(searches);
const offers = results.flat();
```

**Benefício:** Cobre todos os aeroportos de uma cidade sem o usuário precisar especificar

**Esforço:** Baixo (~1-2 horas)

**Limitação:** 3x3 = 9 buscas por rota (pode ser lento)

---

### Fase 4: Melhorias de UX no bot (baixa prioridade)

#### 4.1 Comando /explorar
**Objetivo:** Permitir busca explorativa pelo Telegram

```
/checar GRU ANYWHERE 2027-01-15
→ Retorna top 10 destinos mais baratos
```

#### 4.2 Comando /melhor-data
**Objetivo:** Encontrar a melhor data para uma rota

```
/melhor-data GRU HND 2027-01-01 2027-01-31
→ Retorna: "Melhor data: 15/01 por R$ 5.114"
```

**Esforço:** Médio (~3-4 horas para ambos)

---

## Recomendações

### Implementar agora (próxima sessão)
1. ✅ **Fase 1.1** - SearchDates para datas flexíveis
   - Baixo esforço, alto valor
   - Já existe no fli-js, só precisa integrar

### Implementar depois (quando houver tempo)
2. ⚠️ **Fase 2.1** - SearchExplore
   - Alto valor, mas precisa portar do Python
   - Pode quebrar se Google mudar API
   - Vale a pena se usuário pedir

### Não implementar
3. ❌ **Multi-city** - Google bloqueou, sem solução viável
4. ❌ **Busca por área nativa** - Google não suporta, workaround seria lento

---

## Notas Técnicas

### Limitações do fli-js atuais
- **Rate limiting:** Sem controle nativo, pode ser bloqueado se fazer muitas buscas
- **Timeout:** Sem timeout configurável, buscas podem demorar muito
- **Retry:** fli-js já tem retry interno (3 tentativas)

### Performance
- **One-way:** ~1-2s por busca
- **Ida-e-volta:** ~2-4s (faz 2 buscas sequenciais)
- **SearchDates (93 dias):** ~2-5min (muitas buscas paralelas)

### Custos
- fli-js é gratuito (engenharia reversa do Google Flights)
- Não requer API key
- Pode quebrar se Google mudar protocolo HTTP/Protobuf

---

## Próximos Passos

1. **Decidir prioridade:** SearchDates ou SearchExplore primeiro?
2. **Testar SearchDates:** Fazer POC com uma rota real
3. **Avaliar esforço:** Portar SearchExplore vale a pena?
4. **Feedback do usuário:** O que é mais útil? Datas flexíveis ou exploração de destinos?