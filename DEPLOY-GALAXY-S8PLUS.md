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

## Setup no Termux (Tutorial Completo)

### 1. Instalar Termux

**Importante:** Baixe do **F-Droid**, não do Google Play!

```bash
# Opção A: Baixar APK direto do F-Droid
# https://f-droid.org/packages/com.termux/

# Opção B: Instalar F-Droid primeiro e buscar "Termux" na loja
```

### 2. Configurar Termux

```bash
# Atualizar pacotes
pkg update && pkg upgrade -y

# Instalar Node.js e Git
pkg install nodejs-lts git -y

# Verificar instalação
node --version  # deve mostrar v20.x ou v22.x
npm --version
```

### 3. Clonar o repositório

```bash
# Clonar
git clone https://github.com/guilhermeotb/monitor-passagens.git
cd monitor-passagens

# Instalar dependências
npm install
```

### 4. Configurar variáveis de ambiente

```bash
# Criar arquivo .env
nano .env
```

Adicione:
```env
TELEGRAM_BOT_TOKEN=seu_token_aqui
TELEGRAM_CHAT_ID=seu_chat_id_aqui
PROVIDER_ORDER=kiwi,maxmilhas,google,fli
```

**Como pegar o token:**
1. Fale com @BotFather no Telegram
2. `/newbot` ou `/token` para ver o token do bot existente
3. `/mybots` → seu bot → API Token

**Como pegar o chat_id:**
1. Fale com @userinfobot no Telegram
2. Ele te responde com seu ID

### 5. Configurar para não ser morto pelo Android

**No Termux:**
```bash
# Impedir suspensão
termux-wake-lock
```

**Nas configurações do Android:**
1. Vá em **Configurações → Apps → Termux**
2. **Bateria** → **Não otimizar** (ou "Permitir uso irrestrito")
3. **Permitir atividade em segundo plano** → Ativado

### 6. Rodar o bot

```bash
# Modo daemon (recomendado)
npm run bot:daemon
```

O bot vai:
- Conectar ao banco SQLite
- Começar a ouvir mensagens do Telegram
- Responder em ~5 segundos
- Executar consultas agendadas automaticamente

### 7. Manter rodando em background (opcional)

**Opção A: Usar tmux (recomendado)**
```bash
# Instalar tmux
pkg install tmux -y

# Criar sessão
tmux new -s bot

# Rodar o bot
npm run bot:daemon

# Sair da sessão (sem parar o bot): Ctrl+B, depois D
# Voltar depois: tmux attach -t bot
```

**Opção B: Usar nohup**
```bash
# Rodar em background
nohup npm run bot:daemon > bot.log 2>&1 &

# Ver logs
tail -f bot.log

# Parar
pkill -f "tsx src/cli/bot-daemon"
```

### 8. Monitorar o bot

```bash
# Ver logs em tempo real
tail -f ~/bot.log

# Ver se está rodando
ps aux | grep bot-daemon

# Ver uso de recursos
top -p $(pgrep -f bot-daemon)
```

### 9. Criar script de inicialização automática (opcional)

```bash
# Criar script
nano ~/start-bot.sh
```

```bash
#!/data/data/com.termux/files/usr/bin/bash
cd ~/monitor-passagens
termux-wake-lock
npm run bot:daemon >> ~/bot.log 2>&1
```

```bash
# Dar permissão
chmod +x ~/start-bot.sh

# Adicionar ao .bashrc para iniciar automaticamente
echo "~/start-bot.sh &" >> ~/.bashrc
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

## Troubleshooting

**Bot parou de responder?**
```bash
# Verificar se está rodando
ps aux | grep bot-daemon

# Se não estiver, reiniciar
cd ~/monitor-passagens
npm run bot:daemon
```

**Erro de permissão?**
```bash
# Dar permissão de armazenamento
termux-setup-storage
```

**Bateria acabando?**
- Mantenha o tablet carregado
- Desative WiFi quando não estiver usando
- Reduza o brilho da tela

**WiFi caiu?**
- O bot tenta reconectar automaticamente
- Se não reconectar, reinicie o Termux

**Termux fechado pelo Android?**
- Configure "Não otimizar bateria" nas configurações
- Use `termux-wake-lock`
- Mantenha o Termux aberto na tela recente (swipe down)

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

## Checklist Final

- [ ] Termux instalado do F-Droid
- [ ] Node.js e Git instalados (`pkg install nodejs-lts git`)
- [ ] Repositório clonado (`git clone ...`)
- [ ] Dependências instaladas (`npm install`)
- [ ] `.env` configurado com token e chat_id
- [ ] `termux-wake-lock` ativado
- [ ] Bateria não otimizada nas configurações do Android
- [ ] Bot rodando (`npm run bot:daemon`)
- [ ] Testou enviando `/checar` no Telegram
- [ ] (Opcional) Script de inicialização automática criado

**Tempo total estimado:** ~20-30 minutos

---

**Decisão final:** O Galaxy S8+ é viável para rodar o bot, mas não é a solução ideal. Se o objetivo é ter um servidor sempre ligado com baixo consumo, um Raspberry Pi Zero W é mais adequado. Se já tem o S8+ parado e quer testar antes de investir, vale a pena experimentar com Termux.