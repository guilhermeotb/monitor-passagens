# Plano de Deploy: Monitor de Passagens no Galaxy S8+

## Especificações do Dispositivo

### Galaxy S8+ (2017)
- **CPU:** Qualcomm Snapdragon 835 (Octa-core 2.35GHz/1.7GHz) ou Exynos 8895
- **RAM:** 4GB LPDDR4X
- **Armazenamento:** 64GB UFS 2.1
- **Bateria:** 3.500 mAh (não removível)
- **Sistema:** Android 7.0 (Nougat) até Android 9 (Pie) - sem atualizações oficiais
- **Conectividade:** WiFi 802.11ac, Bluetooth 5.0, NFC
- **Peso:** 173g
- **Dimensões:** 159.5 x 73.4 x 8.1 mm

## Viabilidade Técnica

### ✅ Pontos Positivos

1. **Hardware suficiente**
   - 4GB RAM é mais que suficiente para Node.js
   - Snapdragon 835 processa consultas HTTP facilmente
   - 64GB armazenamento sobra para banco SQLite

2. **Consumo energético aceitável**
   - Modo idle: ~1-2W
   - Processamento ativo: ~3-5W
   - Carregador oficial: 15W (sobrando margem)

3. **Conectividade estável**
   - WiFi 5GHz para consultas rápidas
   - Bluetooth para notificações (se necessário)

### ⚠️ Desafios

1. **Android mata processos em background**
   - Sistema fecha apps para economizar bateria
   - Solução: Termux com `termux-wake-lock`

2. **Sem atualizações de segurança**
   - Android 9 (Pie) está sem patches desde 2019
   - Risco: vulnerabilidades conhecidas

3. **Bateria degradada**
   - Após 6-7 anos, capacidade real ~70-80% da original
   - Solução: manter carregado ou usar power bank

4. **Superação de限制ações do Android**
   - Acesso limitado ao sistema de arquivos
   - Permissões de rede mais restritas

## Consumo Estimado

### Energia
| Estado | Consumo | Bateria (3.500 mAh @ 3.85V) |
|--------|---------|-----------------------------|
| Idle (tela off) | ~1.5W | ~22 horas |
| Processando consultas | ~4W | ~8 horas |
| Carregando + processando | ~10W | Ilimitado |

**Conclusão:** Viável se manter carregado (carregador tomado/TV).

### Memória
- **Node.js + bot:** ~150-200MB RAM
- **Sistema Android:** ~1.5-2GB RAM
- **Margem disponível:** ~1.5-2GB RAM

**Conclusão:** Sobra memória, sem problemas.

### Processamento
- **Consultas HTTP:** ~10-20% CPU (picos)
- **Processamento JSON:** ~5-10% CPU
- **Idle:** ~1-2% CPU

**Conclusão:** CPU sobra, sem gargalos.

### Armazenamento
- **Repositório + dependências:** ~200MB
- **Banco SQLite:** ~10-50MB (cresce com histórico)
- **Logs:** ~5-10MB/mês

**Conclusão:** Sobra espaço, sem problemas.

## Setup no Termux

### 1. Instalar Termux
```bash
# Baixar APK do F-Droid (não Google Play!)
# https://f-droid.org/packages/com.termux/
```

### 2. Atualizar pacotes
```bash
pkg update && pkg upgrade -y
```

### 3. Instalar Node.js e Git
```bash
pkg install nodejs-lts git -y
```

### 4. Clonar repositório
```bash
git clone https://github.com/seu-usuario/monitor-passagens.git
cd monitor-passagens
```

### 5. Instalar dependências
```bash
npm install
```

### 6. Configurar .env
```bash
cp .env.example .env
nano .env
# Adicionar TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID
```

### 7. Manter acordado
```bash
# Impedir suspensão
termux-wake-lock

# Rodar bot
npm run bot
```

## Otimizações Recomendadas

### 1. Desativar otimização de bateria
```
Configurações → Apps → Termux → Bateria → Não otimizar
```

### 2. Manter WiFi sempre ativo
```
Configurações → WiFi → Avançado → Manter WiFi sempre ativo
```

### 3. Usar carregador oficial
- Evita degradação da bateria
- Mantém desempenho máximo

### 4. Monitorar temperatura
```bash
# Instalar CPU-Z ou similar
# Se temperatura > 45°C, pausar consultas
```

## Alternativas ao Galaxy S8+

### 1. Raspberry Pi Zero W (~R$ 150)
- **Vantagens:** baixo consumo (5W), estável, sem限制ações
- **Desvantagens:** precisa comprar, configurar

### 2. Chromebook usado (~R$ 300-500)
- **Vantagens:** tela grande, teclado, Linux nativo
- **Desvantagens:** consome mais (~20W)

### 3. Router com USB (OpenWrt)
- **Vantagens:** sempre ligado, baixo consumo
- **Desvantagens:** limitado, precisa conhecimento técnico

## Riscos e Mitigações

| Risco | Probabilidade | Impacto | Mitigação |
|-------|---------------|---------|-----------|
| Android mata processo | Alta | Alto | `termux-wake-lock` + não otimizar bateria |
| Bateria degradada | Alta | Médio | Manter carregado |
| Superaquecimento | Média | Médio | Monitorar temperatura, pausar se > 45°C |
| WiFi instável | Baixa | Médio | Reconexão automática no bot |
| Falta de segurança | Alta | Baixo | Rede isolada (VLAN guest) |

## Monitoramento

### Script de health check
```bash
#!/data/data/com.termux/files/home/check-bot.sh
#!/bin/bash

# Verificar se bot está rodando
if ! pgrep -f "tsx src/cli/bot.ts" > /dev/null; then
    echo "Bot não está rodando, reiniciando..."
    cd monitor-passagens
    termux-wake-lock
    npm run bot >> bot.log 2>&1 &
fi

# Verificar temperatura
TEMP=$(cat /sys/class/thermal/thermal_zone0/temp)
if [ $TEMP -gt 45000 ]; then
    echo "Temperatura alta: $((TEMP/1000))°C"
    # Pausar consultas por 5 minutos
fi
```

### Cron para monitoramento
```bash
# Rodar a cada 5 minutos
*/5 * * * * /data/data/com.termux/files/home/check-bot.sh
```

## Conclusão

### ✅ Viável?
**Sim, com ressalvas.**

### Recomendações:
1. **Se já tem o S8+ parado:** Vale a pena testar
2. **Se precisa comprar:** Prefira Raspberry Pi Zero W
3. **Se quer solução definitiva:** Chromebook usado

### Tempo estimado de setup:
- **Instalar Termux + Node.js:** 15 minutos
- **Configurar repositório:** 10 minutos
- **Testar bot:** 5 minutos
- **Total:** ~30 minutos

### Custo:
- **Galaxy S8+ (se já tem):** R$ 0
- **Raspberry Pi Zero W:** ~R$ 150
- **Chromebook usado:** ~R$ 300-500

### Manutenção:
- **Mensal:** Verificar logs, reiniciar se necessário
- **Trimestral:** Limpar cache, verificar temperatura
- **Anual:** Revisar segurança, atualizar dependências

---

**Decisão final:** O Galaxy S8+ é viável para rodar o bot, mas não é a solução ideal. Se o objetivo é ter um servidor sempre ligado com baixo consumo, um Raspberry Pi Zero W é mais adequado. Se já tem o S8+ parado e quer testar antes de investir, vale a pena experimentar com Termux.