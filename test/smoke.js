'use strict';
/* Smoke test: sobe o servidor sem conectar no TikTok e confere página,
 * /health, demo de presente, regras do jogo e que conta/sala não vazam. */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '..');
const game = fs.readFileSync(path.join(root, 'public/game.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const serverSrc = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

// especificação do Tahw
assert(game.includes("rose:") && game.includes('points: 1'), 'Rosa = 1 ponto');
assert(game.includes("heart_hands:") && game.includes('points: 5'), 'Mãos fazendo coração = 5 pontos');
assert(game.includes("gg:") && game.includes('points: 10'), 'GG = 10 pontos');
assert(game.includes('MAX_PILOTS = 5'), 'até 5 pilotos por rodada');
assert(game.includes('NPC_NAMES') && game.includes('cfg.npc'), 'carro NPC/demo opcional (6º carro)');
assert(game.includes("state.phase = 'collect'") && game.includes('ARRECADAÇÃO'), 'fase de arrecadação com contagem');
assert(game.includes('e.target = e.points * cfg.distPerPoint'), 'pontos viram distância');
assert(game.includes("state.phase = 'podium'") && game.includes('burstConfetti'), 'pódio com comemoração');
assert(game.includes('waitingOf') && game.includes('guardado pra próxima rodada'),
  'excedente/fora da arrecadação guarda pontos pra próxima rodada');
assert(game.includes('totalPoints') && game.includes('player.wins'), 'pontos totais e vitórias acumulados');
assert(game.includes('drawGrandstand') && game.includes('drawSign') && game.includes('drawTree'),
  'pista detalhada: arquibancada, placas, árvores');
assert(game.includes('avatarImgs') && game.includes('drawLabel'), 'foto+nome acima do carro');
assert(game.includes('CAR_COLORS'), 'cor própria por participante');
assert(game.includes('cfg-collect') && game.includes('cfg-dist') && game.includes('cfg-pts-'),
  'painel de configuração: tempos, distância/ponto, pontos por presente');
assert(game.includes('engineStart') && game.includes('overtake') && game.includes('fanfare') &&
  game.includes('startMusic'), 'áudio: música, motor, ultrapassagem, chegada');
assert(game.includes('1000 / 30'), 'teto de 30 FPS');
assert(game.includes('pollGamepad') && game.includes("edge('square', pressed(2), toggleTestPanel)"),
  'controle: quadrado rosa abre/fecha painel de teste');
assert(game.includes('movePadSelection') && game.includes('pad-selected'),
  'controle: D-pad/analógico navega nos presentes com destaque');
assert(game.includes("edge('x', pressed(0)") && game.includes('padButtons()[padSel]'),
  'controle: X azul manda presente selecionado / larga / pula fase');
assert(game.includes("edge('circle', pressed(1)") && game.includes("edge('start', pressed(9)"),
  'controle: círculo fecha painel, Start abre painel');
assert(game.includes('showChampion') && game.includes('state.champion') &&
  html.includes('id="champion"'), 'foto do campeão vigente grande no meio da tela');
assert(game.includes("showChampion(); // foto do campeão vigente") &&
  game.includes("$('champion').classList.add('hidden'); // campeão sai"),
  'campeão permanece na arrecadação seguinte e sai quando a corrida começa');
assert(game.includes('cfg.npc || humans === 0') && game.includes('humans === 0 ? 3 : 1'),
  'sem pessoas, 3 NPCs correm mesmo');
assert(game.includes('raceSec: 30') && game.includes('state.lapScale') &&
  game.includes('TRACK_METERS / maxTarget') && game.includes('e.visualDist'),
  'corrida com tempo/velocidade pra líder dar pelo menos 1 volta');
assert(game.includes('champRound') && game.includes('CHAMP_POINTS') &&
  game.includes('state.champRound >= 3') && game.includes('startFinal'),
  'campeonato de 3 rodadas');
assert(game.includes('champRanking().slice(0, 3)') && game.includes('showFinal') &&
  game.includes('Rank final do campeonato'), 'rank final dos 3 melhores com foto e nome');
assert(game.includes('state.champScores.clear()') && game.includes('state.champRound = 1'),
  'depois do rank final, novo campeonato recomeça');
assert(!html.includes('eutahw') && !html.includes('cortes_ptx13'), 'handles fora da tela');
assert(serverSrc.includes("setStatus('online', 'AO VIVO')"), 'status só AO VIVO, sem @');
assert(serverSrc.includes('skipFetchRoomIdFromEulerRoute = true'), 'rota Euler roomId sempre desligada');
assert(serverSrc.includes('SIGN_API_KEY'), 'chave gratuita Euler via variável');
assert(serverSrc.includes('function noteLiveEvent') && serverSrc.includes('lastEventSecondsAgo'),
  'AO VIVO só com evento real da sala');

async function main() {
  const port = 3217;
  const child = spawn('node', ['server.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), DISABLE_TIKTOK_CONNECT: '1' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  try {
    await new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('servidor não subiu')), 8000);
      child.stdout.on('data', (d) => { if (String(d).includes('rodando')) { clearTimeout(to); resolve(); } });
      child.on('exit', () => reject(new Error('servidor saiu')));
    });
    const health = await (await fetch('http://localhost:' + port + '/health')).json();
    assert.strictEqual(health.ok, true);
    assert.strictEqual(health.app, 'corrida-de-carros');
    assert(!JSON.stringify(health).includes('eutahw'), '/health não vaza conta');
    const page = await (await fetch('http://localhost:' + port + '/')).text();
    assert(page.includes('Corrida de Carros'), 'página do jogo');
    const demo = await (await fetch('http://localhost:' + port + '/api/demo', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gift: 'rose', from: 'Teste' })
    })).json();
    assert.strictEqual(demo.ok, true);
    assert.strictEqual(demo.event.giftKey, 'rose');
    console.log('smoke ok');
  } finally {
    child.kill('SIGTERM');
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
