# 🏁 Corrida de Carros — jogo interativo de live

Terceiro jogo de live do Tahw: corrida de carros **top-down 3D cartoon**
(câmera totalmente de cima, carros com sombra/volume/brilho desenhados em
canvas), vertical 9:16 e horizontal, loop automático — bom pra deixar
rodando sem aparecer nem falar, até de madrugada.

## Como funciona

1. **Arrecadação** (padrão 60s, contagem regressiva na tela): quem manda
   presente entra na corrida — até **5 pilotos** (+1 carro NPC/demo
   opcional = 6 carros). Foto e nome do TikTok aparecem acima do carro,
   cada piloto com sua cor.
2. **Corrida** (padrão 20s + largada 3-2-1): pontos viram **distância**
   (padrão 10 m por ponto; 1 volta = 500 m). Mais pontos = mais longe.
   Placar ao vivo com posição, foto, presentes, pontos e metros.
3. **Pódio** (padrão 12s): vencedor destacado com confete e resultado
   completo. Depois começa nova arrecadação sozinho.

**Nada se perde:** presente de quem ficou fora dos 5, ou mandado durante
a corrida/pódio, guarda os pontos pra próxima rodada (aparece como ⏳ no
placar). Pontos totais e vitórias de cada pessoa acumulam na sessão.
Se ninguém entrar, 3 carros NPC correm pra tela nunca ficar parada.

## Pontos por presente (configurável)

🌹 Rosa = 1 · 💌 Amo você = 1 · 💗 Heart Me = 2 · 🍬 Bengala = 2 ·
🎆 Fogos = 3 · 🫶 Mãos fazendo coração = 5 · 🧢 Capuz do Bem = 5 ·
🦖 Mini Dino = 8 · GG = 10 · 🧴 Perfume = 10 · 🦫 Capivara = 15 ·
🍩 Donut = 15 · 🎩 Chapéu e Bigode = 25 · 🏹 Super GG = 25 ·
🌴 Coqueiro = 50 · 🐶 Corgi = 75 · 🌌 Galáxia = 250.
Combo conta multiplicado (repeatCount).

## Painel escondido (configuração + teste)

Segurar o **canto superior esquerdo** por ~1s: tempo de arrecadação,
duração da corrida, pódio, metros por ponto, ligar/desligar NPC, pontos
de cada presente (salva no aparelho), presentes de teste, botão
"5 pilotos" e pular fase.

## Controle Bluetooth

Estilo PlayStation, sem guia na tela: **quadrado rosa** abre/fecha o
painel de teste; com o painel aberto, **D-pad/analógico** navega nos
botões de presente (selecionado com contorno dourado), **X azul** manda
o presente selecionado e **círculo vermelho** fecha o painel. Fora do
painel, **X azul** larga (tela inicial) ou pula a fase, e **Start**
abre o painel. Ao conectar, o controle só vibra pra confirmar.

## Áudio

WebAudio, sem arquivo: musiquinha animada em loop, bip de largada,
motor acelerando, whoosh de ultrapassagem, fanfarra de chegada.
Botão **Som: sim/não** na tela inicial.

## Servidor / live

Mesma infraestrutura da Pesca e da Corrida na Aldeia: `server.js` serve
o jogo e escuta a live com `tiktok-live-connector`, repassando presentes
reais via WebSocket (nada de presente simulado fora do painel de teste).
AO VIVO só com evento real da sala, status sem mostrar @, troca de conta
na tela (minúsculas), `GET /health` (com `lastEventSecondsAgo`),
`POST /api/demo` pra teste. `SIGN_API_KEY` (chave gratuita Euler Stream)
vai como variável de ambiente no Render; a rota Euler de roomId fica
sempre desligada no código.

## Rodar local / testar

```bash
npm install
npm start        # http://localhost:3000
npm test         # smoke test (sem conectar no TikTok)
```

Deploy (quando o Tahw aprovar): repo público + Web Service free no
Render com `render.yaml`, `SIGN_API_KEY` configurada no painel, igual
aos outros dois jogos. Teto de 30 FPS e DPR ≤ 1.5 pra transmissão.
