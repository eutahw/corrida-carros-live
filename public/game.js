'use strict';
/* Corrida de Carros — jogo interativo de live (TikTok)
 * Top-down 3D cartoon desenhado em canvas (sombras, volume e brilho),
 * vertical 9:16 e horizontal. Loop automático:
 *   ARRECADAÇÃO (presentes viram pontos, até 5 pilotos)
 *   → CORRIDA (pontos viram distância, líder dá pelo menos 1 volta)
 *   → PÓDIO, em campeonato de 3 rodadas → rank final top 3 → recomeça.
 * A foto do campeão da rodada fica grande no meio da tela durante a
 * arrecadação seguinte, até a próxima corrida começar.
 * Quem manda presente fora da arrecadação ou além dos 5 pilotos guarda
 * os pontos pra próxima rodada (nada se perde). Pontos totais e
 * vitórias de cada pessoa ficam acumulados na sessão.
 * Presente real chega pelo servidor (WebSocket); painel escondido
 * (segurar canto superior esquerdo) tem configuração e testes. */
const $ = (id) => document.getElementById(id);
const canvas = $('game'), ctx = canvas.getContext('2d');

// ------------------------------------------------------------- presentes
const GIFTS = {
  rose:        { label: 'Rosa', icon: '🌹', points: 1 },
  love_you:    { label: 'Amo você', icon: '💌', points: 1 },
  heart_me:    { label: 'Heart Me', icon: '💗', points: 2 },
  candy_cane:  { label: 'Bengala Doce', icon: '🍬', points: 2 },
  fireworks:   { label: 'Fogos de Artifício', icon: '🎆', points: 3 },
  heart_hands: { label: 'Mãos fazendo coração', icon: '🫶', points: 5 },
  hood:        { label: 'Capuz do Bem', icon: '🧢', points: 5 },
  mini_dino:   { label: 'Mini Dino', icon: '🦖', points: 8 },
  gg:          { label: 'GG', icon: '🎮', points: 10 },
  perfume:     { label: 'Perfume', icon: '🧴', points: 10 },
  capybara:    { label: 'Capivara', icon: '🦫', points: 15 },
  donut:       { label: 'Donut', icon: '🍩', points: 15 },
  mustache:    { label: 'Chapéu e Bigode', icon: '🎩', points: 25 },
  super_gg:    { label: 'Super GG', icon: '🏹', points: 25 },
  coconut_tree:{ label: 'Coqueiro', icon: '🌴', points: 50 },
  piranhas:    { label: 'Corgi', icon: '🐶', points: 75 },
  galaxy:      { label: 'Galáxia', icon: '🌌', points: 250 },
  other:       { label: 'Presente', icon: '🎁', points: 1 }
};
const CAR_COLORS = ['#e53935', '#1e88e5', '#fdd835', '#8e24aa', '#fb8c00', '#00acc1'];
const NPC_NAMES = ['Turbo NPC', 'Relâmpago NPC', 'Foguete NPC'];

// ------------------------------------------------------------- config
const cfg = Object.assign({
  collectSec: 60, raceSec: 30, podiumSec: 12, distPerPoint: 10, npc: true,
  points: {}
}, JSON.parse(localStorage.getItem('corrida-carros-cfg') || '{}'));
if (cfg.raceSec < 25) cfg.raceSec = 30; // tempo que dê pra dar a volta na pista
for (const k in GIFTS) if (cfg.points[k] != null) GIFTS[k].points = cfg.points[k];
function saveCfg() {
  cfg.points = {}; for (const k in GIFTS) cfg.points[k] = GIFTS[k].points;
  localStorage.setItem('corrida-carros-cfg', JSON.stringify(cfg));
}

// ------------------------------------------------------------- estado
const state = {
  started: false, phase: 'collect', phaseT: cfg.collectSec, round: 1,
  entries: [],          // pilotos da rodada (máx 5 + NPC)
  champRound: 1,        // rodada do campeonato (1 a 3)
  champScores: new Map(), // id -> {player, champPoints, wins, dist, giftPoints}
  champion: null,       // campeão vigente {player, round, dist, points}
  lapScale: 1,          // escala visual p/ o líder completar pelo menos 1 volta
  waiting: new Map(),   // id -> {player, points, gifts, giftCount} p/ próxima
  people: new Map(),    // id -> {id,name,avatar,totalPoints,wins,races}
  confetti: [], bannerQueue: [], bannerUntil: 0, lastOrder: '', t: 0
};
const MAX_PILOTS = 5, TRACK_METERS = 500; // 1 volta = 500 m

function personOf(ev) {
  const id = ev.uniqueId || ('nome:' + String(ev.from || 'Visitante').toLowerCase());
  let p = state.people.get(id);
  if (!p) { p = { id, name: ev.from || 'Visitante', avatar: null, totalPoints: 0, wins: 0, races: 0 }; state.people.set(id, p); }
  if (ev.from) p.name = ev.from;
  if (ev.avatar) { p.avatar = ev.avatar; loadAvatar(p); }
  return p;
}
const avatarImgs = new Map();
function loadAvatar(p) {
  if (!p.avatar || avatarImgs.has(p.id)) return;
  const img = new Image(); img.crossOrigin = 'anonymous';
  img.onload = () => avatarImgs.set(p.id, img);
  img.onerror = () => avatarImgs.set(p.id, null);
  img.src = p.avatar;
}
function newEntry(player) {
  return { player, points: 0, gifts: {}, giftCount: 0, dist: 0, target: 0,
    lane: 0, color: CAR_COLORS[state.entries.length % CAR_COLORS.length], npc: false, wobble: Math.random() * 9 };
}
function waitingOf(player) {
  let w = state.waiting.get(player.id);
  if (!w) { w = { player, points: 0, gifts: {}, giftCount: 0 }; state.waiting.set(player.id, w); }
  return w;
}

// ------------------------------------------------------------- presentes
function onGift(ev) {
  const gift = GIFTS[ev.giftKey] || GIFTS.other;
  const count = Math.max(1, ev.repeatCount || 1);
  const pts = gift.points * count;
  const player = personOf(ev);
  player.totalPoints += pts;
  let where;
  const entry = state.entries.find((e) => e.player.id === player.id && !e.npc);
  if (state.phase === 'collect' && entry) { addTo(entry, ev.giftKey, count, pts); where = 'na corrida'; }
  else if (state.phase === 'collect' && state.entries.filter((e) => !e.npc).length < MAX_PILOTS) {
    const e = newEntry(player);
    const w = state.waiting.get(player.id);
    if (w) { e.points = w.points; e.gifts = w.gifts; e.giftCount = w.giftCount; state.waiting.delete(player.id); }
    addTo(e, ev.giftKey, count, pts);
    state.entries.push(e); assignLanes(); where = 'entrou na corrida!';
    sfx.join();
  } else {
    addTo(waitingOf(player), ev.giftKey, count, pts);
    where = state.phase === 'collect' ? 'guardado pra próxima rodada' : 'vale pra próxima rodada';
  }
  queueBanner(player, gift.icon + ' ' + player.name + ' mandou ' + (count > 1 ? count + 'x ' : '') +
    gift.label + ' <b>+' + pts + ' pts</b> · ' + where);
  sfx.gift(); updateBoard();
}
function addTo(bucket, key, count, pts) {
  bucket.points += pts; bucket.giftCount += count;
  bucket.gifts[key] = (bucket.gifts[key] || 0) + count;
}
function assignLanes() {
  const n = state.entries.length;
  state.entries.forEach((e, i) => { e.lane = n === 1 ? 0 : (i / (n - 1) - 0.5) * 2; });
}

// ------------------------------------------------------------- fases
function startCollect() {
  state.phase = 'collect'; state.phaseT = cfg.collectSec; state.entries = [];
  // quem esperava entra primeiro, com os pontos guardados
  for (const [id, w] of [...state.waiting]) {
    if (state.entries.length >= MAX_PILOTS) break;
    const e = newEntry(w.player);
    e.points = w.points; e.gifts = w.gifts; e.giftCount = w.giftCount;
    state.entries.push(e); state.waiting.delete(id);
  }
  assignLanes(); state.lastOrder = '';
  setPhaseText('🎁 ARRECADAÇÃO — RODADA ' + state.champRound + '/3',
    'Manda presente pra entrar! 🌹=1 · 🫶=5 · GG=10 pontos');
  $('podium').classList.add('hidden');
  showChampion(); // foto do campeão vigente no meio até a corrida começar
  updateBoard();
}
function startRace() {
  // NPC completa a pista (demo) — e se ninguém entrou, 3 NPCs correm
  const humans = state.entries.length;
  // sem pessoas, NPCs correm mesmo (mesmo com o NPC/demo desligado)
  if ((cfg.npc || humans === 0) && humans < 6) {
    const npcCount = humans === 0 ? 3 : 1;
    for (let i = 0; i < npcCount; i++) {
      const base = humans ? Math.max(3, Math.round(state.entries.reduce((a, e) => a + e.points, 0) / humans * (0.5 + Math.random() * 0.7))) : 5 + Math.round(Math.random() * 20);
      const p = { id: 'npc' + i + '-' + state.round, name: NPC_NAMES[i % 3], avatar: null, totalPoints: 0, wins: 0, races: 0 };
      const e = newEntry(p); e.npc = true; e.points = base; e.giftCount = 0;
      state.entries.push(e);
    }
  }
  assignLanes();
  state.entries.forEach((e) => { e.target = e.points * cfg.distPerPoint; e.dist = 0; e.visualDist = 0; if (!e.npc) e.player.races++; });
  // tempo/velocidade pra dar volta: o líder completa pelo menos 1 volta
  // inteira na pista (escala visual; os metros do placar seguem reais)
  const maxTarget = Math.max(0, ...state.entries.map((e) => e.target));
  state.lapScale = maxTarget > 0 ? Math.max(1, TRACK_METERS / maxTarget) : 1;
  $('champion').classList.add('hidden'); // campeão sai quando a corrida começa
  state.phase = 'race'; state.phaseT = cfg.raceSec + 3; state.countdown = 3;
  setPhaseText('🏎️ CORRIDA — RODADA ' + state.champRound + '/3', 'Pontos virando distância... dando a volta na pista!');
  updateBoard();
}
const CHAMP_POINTS = [10, 7, 5, 3, 2, 1]; // pontos de campeonato por posição
function finishRace() {
  const ranked = rankedEntries();
  if (ranked[0] && !ranked[0].npc) ranked[0].player.wins++;
  // campeão vigente: foto grande no meio na arrecadação seguinte
  if (ranked[0]) state.champion = { player: ranked[0].player, round: state.champRound,
    dist: ranked[0].dist, points: ranked[0].points };
  // pontuação do campeonato de 3 rodadas
  ranked.forEach((e, i) => {
    let c = state.champScores.get(e.player.id);
    if (!c) { c = { player: e.player, champPoints: 0, wins: 0, dist: 0, giftPoints: 0 };
      state.champScores.set(e.player.id, c); }
    c.player = e.player;
    c.champPoints += CHAMP_POINTS[i] || 1;
    if (i === 0) c.wins++;
    c.dist += e.dist; c.giftPoints += e.points;
  });
  state.phase = 'podium'; state.phaseT = cfg.podiumSec;
  setPhaseText('🏆 FIM DA RODADA ' + state.champRound + '/3',
    ranked[0] ? 'Vencedor: ' + ranked[0].player.name + '!' : '');
  showPodium(ranked); sfx.fanfare(); burstConfetti();
}
function champRanking() {
  return [...state.champScores.values()].sort((a, b) =>
    b.champPoints - a.champPoints || b.wins - a.wins || b.dist - a.dist || b.giftPoints - a.giftPoints);
}
function startFinal() {
  // rank final do campeonato: 3 melhores com foto e nome
  state.phase = 'final'; state.phaseT = Math.max(15, cfg.podiumSec + 4);
  const top3 = champRanking().slice(0, 3);
  setPhaseText('👑 RANK FINAL DO CAMPEONATO',
    top3[0] ? 'Campeão: ' + top3[0].player.name + '!' : '');
  showFinal(top3); sfx.fanfare(); burstConfetti();
}
function showChampion() {
  const el = $('champion'), c = state.champion;
  if (!c) { el.classList.add('hidden'); return; }
  el.innerHTML = '<div class="crown">👑</div>' + avatarHTML(c.player, false) +
    '<div class="cname">' + escapeHTML(c.player.name) + '</div>' +
    '<div class="cmeta">🏆 Campeão da rodada ' + c.round + '/3 · ' + Math.round(c.dist) + ' m</div>' +
    '<div class="ccall">Quem desafia? Manda presente pra entrar! 🚗</div>';
  el.classList.remove('hidden');
}
function rankedEntries() {
  return [...state.entries].sort((a, b) =>
    (state.phase === 'collect' ? b.points - a.points : b.dist - a.dist) || b.points - a.points);
}
function setPhaseText(title, sub) {
  $('phase-title').textContent = title; $('phase-sub').textContent = sub;
  $('round-badge').textContent = '🏆 Campeonato · Rodada ' + state.champRound + '/3';
}
function tickPhase(dt) {
  if (!state.started) return;
  state.phaseT -= dt;
  if (state.phase === 'race' && state.countdown > 0) {
    const before = Math.ceil(state.countdown);
    state.countdown -= dt;
    const after = Math.ceil(state.countdown);
    if (after !== before && after > 0) sfx.beep(false);
    if (state.countdown <= 0) { sfx.beep(true); sfx.engineStart(); }
  }
  if (state.phaseT <= 0) {
    if (state.phase === 'collect') startRace();
    else if (state.phase === 'race') finishRace();
    else if (state.phase === 'podium' && state.champRound >= 3) startFinal();
    else if (state.phase === 'final') {
      // novo campeonato: zera a pontuação das 3 rodadas e recomeça
      state.champScores.clear(); state.champRound = 1; state.round++;
      startCollect();
    } else { state.champRound++; state.round++; startCollect(); }
  }
  // distância durante a corrida: easing + balanço, final exato no alvo
  if (state.phase === 'race' && state.countdown <= 0) {
    const p = Math.min(1, 1 - state.phaseT / cfg.raceSec);
    const ease = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
    for (const e of state.entries) {
      const wob = Math.sin(state.t * 1.7 + e.wobble) * 0.035 * p * (1 - p) * 4;
      e.dist = Math.max(0, e.target * Math.min(1, ease + wob * 0.25));
      if (p >= 1) e.dist = e.target;
      e.visualDist = e.dist * state.lapScale; // líder fecha pelo menos 1 volta
    }
    const order = rankedEntries().map((e) => e.player.id).join(',');
    if (state.lastOrder && order !== state.lastOrder && p > 0.05 && p < 0.98) sfx.overtake();
    state.lastOrder = order;
  }
}

// ------------------------------------------------------------- pista
// Circuito fechado top-down (pontos normalizados, Catmull-Rom)
const CTRL = [
  [0.50, 0.90], [0.78, 0.86], [0.88, 0.68], [0.76, 0.52], [0.86, 0.34],
  [0.74, 0.16], [0.50, 0.10], [0.26, 0.16], [0.14, 0.34], [0.24, 0.52],
  [0.12, 0.68], [0.22, 0.86]
];
const spline = [];
(function buildSpline() {
  const n = CTRL.length;
  for (let i = 0; i < n; i++) {
    const p0 = CTRL[(i - 1 + n) % n], p1 = CTRL[i], p2 = CTRL[(i + 1) % n], p3 = CTRL[(i + 2) % n];
    for (let j = 0; j < 40; j++) {
      const t = j / 40, t2 = t * t, t3 = t2 * t;
      spline.push([
        0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3)
      ]);
    }
  }
})();
let W = 0, H = 0, trackW = 60;
function resize() {
  const dpr = Math.min(1.5, window.devicePixelRatio || 1);
  W = window.innerWidth; H = window.innerHeight;
  canvas.width = W * dpr; canvas.height = H * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  trackW = Math.max(52, Math.min(W, H) * 0.16);
}
window.addEventListener('resize', resize); resize();
// área da pista: entre o HUD e o placar
function trackBox() {
  const landscape = W > H;
  const top = landscape ? 96 : 118;
  const bottom = landscape ? 16 : Math.min(300, 120 + state.entries.length * 52 + state.waiting.size * 20);
  const left = landscape ? 16 : 8, right = landscape ? W * 0.56 : W - 8;
  return { x: left, y: top, w: right - left, h: Math.max(200, H - top - bottom) };
}
function pointAt(frac, lane) {
  const box = trackBox();
  const idx = ((frac % 1) + 1) % 1 * spline.length;
  const i = Math.floor(idx), j = (i + 1) % spline.length;
  const a = spline[i], b = spline[j];
  const x = box.x + a[0] * box.w, y = box.y + a[1] * box.h;
  const ang = Math.atan2((b[1] - a[1]) * box.h, (b[0] - a[0]) * box.w);
  const off = (lane || 0) * trackW * 0.30;
  return { x: x + Math.cos(ang + Math.PI / 2) * off, y: y + Math.sin(ang + Math.PI / 2) * off, ang };
}
function pathStroke(width, style, dash, dashOffset) {
  const box = trackBox();
  ctx.beginPath();
  spline.forEach((p, i) => {
    const x = box.x + p[0] * box.w, y = box.y + p[1] * box.h;
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  });
  ctx.closePath();
  ctx.lineWidth = width; ctx.strokeStyle = style;
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.setLineDash(dash || []); ctx.lineDashOffset = dashOffset || 0;
  ctx.stroke(); ctx.setLineDash([]);
}
// decoração determinística (árvores, flores, placas, arquibancada)
const decor = [];
(function makeDecor() {
  let seed = 42; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < 90; i++) decor.push({ x: rnd(), y: rnd(), kind: rnd(), s: 0.7 + rnd() * 0.9 });
})();
function drawScene() {
  // grama com faixas cortadas
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#43a047'); g.addColorStop(1, '#2e7d32');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(255,255,255,0.05)';
  for (let y = 0; y < H; y += 72) if ((y / 72) % 2 === 0) ctx.fillRect(0, y, W, 36);
  const box = trackBox();
  // arquibancada + placas
  drawGrandstand(box.x + box.w * 0.30, box.y + box.h * 0.30);
  drawSign(box.x + box.w * 0.52, box.y + box.h * 0.52, '🏁', '#e53935');
  drawSign(box.x + box.w * 0.08, box.y + box.h * 0.08, '🚗', '#1e88e5');
  drawSign(box.x + box.w * 0.90, box.y + box.h * 0.94, '🏆', '#fb8c00');
  // árvores/flores fora da pista (longe do traçado)
  for (const d of decor) {
    const x = d.x * W, y = d.y * H;
    if (nearTrack(x, y, trackW * 0.85)) continue;
    if (d.kind < 0.55) drawTree(x, y, 13 * d.s);
    else if (d.kind < 0.85) { ctx.font = (13 * d.s) + 'px serif'; ctx.fillText(['🌸', '🌼', '🌷'][Math.floor(d.kind * 10) % 3], x, y); }
    else { ctx.font = (15 * d.s) + 'px serif'; ctx.fillText('🪨', x, y); }
  }
  // pista: sombra, zebras, asfalto, faixas
  ctx.save(); ctx.translate(0, 7); pathStroke(trackW + 14, 'rgba(0,0,0,0.25)'); ctx.restore();
  pathStroke(trackW + 12, '#f5f5f5');
  pathStroke(trackW + 12, '#e53935', [26, 26]);
  pathStroke(trackW, '#455a64');
  pathStroke(trackW - 6, '#546e7a');
  pathStroke(3, 'rgba(255,255,255,0.85)', [22, 26]);
  // linha de largada quadriculada
  const s0 = pointAt(0, 0);
  ctx.save(); ctx.translate(s0.x, s0.y); ctx.rotate(s0.ang);
  const cell = trackW / 6;
  for (let r = 0; r < 2; r++) for (let c = 0; c < 6; c++) {
    ctx.fillStyle = (r + c) % 2 ? '#212121' : '#fff';
    ctx.fillRect(-cell / 2 + r * cell / 2, -trackW / 2 + c * cell, cell / 2, cell);
  }
  ctx.restore();
  // bandeirinhas no miolo
  ctx.font = '20px serif'; ctx.textAlign = 'center';
  ctx.fillText('🏁', box.x + box.w * 0.5, box.y + box.h * 0.40);
}
function nearTrack(x, y, dist) {
  const box = trackBox();
  for (let i = 0; i < spline.length; i += 8) {
    const px = box.x + spline[i][0] * box.w, py = box.y + spline[i][1] * box.h;
    if ((px - x) * (px - x) + (py - y) * (py - y) < dist * dist) return true;
  }
  return false;
}
function drawTree(x, y, r) {
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  ctx.beginPath(); ctx.ellipse(x + 3, y + 4, r, r * 0.8, 0, 0, 7); ctx.fill();
  ctx.fillStyle = '#1b5e20'; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
  ctx.fillStyle = '#2e7d32'; ctx.beginPath(); ctx.arc(x - r * 0.25, y - r * 0.25, r * 0.72, 0, 7); ctx.fill();
  ctx.fillStyle = '#43a047'; ctx.beginPath(); ctx.arc(x - r * 0.35, y - r * 0.4, r * 0.42, 0, 7); ctx.fill();
  ctx.fillStyle = '#ef5350';
  [[0.3, 0.1], [-0.4, 0.35], [0.05, -0.5]].forEach((o) => { ctx.beginPath(); ctx.arc(x + o[0] * r, y + o[1] * r, r * 0.13, 0, 7); ctx.fill(); });
}
function drawGrandstand(x, y) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(-0.12);
  ctx.fillStyle = 'rgba(0,0,0,0.25)'; roundRect(-52, -16, 108, 44, 8); ctx.fill();
  ctx.fillStyle = '#eceff1'; roundRect(-56, -22, 108, 44, 8); ctx.fill();
  const cols = ['#e53935', '#fdd835', '#1e88e5', '#fb8c00', '#8e24aa', '#00acc1'];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 12; c++) {
    ctx.fillStyle = cols[(r * 12 + c * 7) % 6];
    ctx.beginPath(); ctx.arc(-46 + c * 8.4, -13 + r * 12 + Math.sin(state.t * 6 + c) * 1.6, 3.4, 0, 7); ctx.fill();
  }
  ctx.fillStyle = '#e53935'; roundRect(-56, -30, 108, 10, 5); ctx.fill();
  ctx.restore();
}
function drawSign(x, y, emoji, color) {
  ctx.save(); ctx.translate(x, y);
  ctx.fillStyle = '#6d4c41'; ctx.fillRect(-3, 6, 6, 18);
  ctx.fillStyle = color; roundRect(-22, -20, 44, 30, 7); ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5; roundRect(-22, -20, 44, 30, 7); ctx.stroke();
  ctx.font = '19px serif'; ctx.textAlign = 'center'; ctx.fillText(emoji, 0, 3);
  ctx.restore();
}
function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

// ------------------------------------------------------------- carros
function drawCar(e, pos, moving) {
  const s = Math.max(0.72, Math.min(1.25, trackW / 74));
  ctx.save(); ctx.translate(pos.x, pos.y); ctx.rotate(pos.ang);
  ctx.scale(s, s);
  if (moving) ctx.translate(0, Math.sin(state.t * 26 + e.wobble) * 0.7); // vibração do motor
  // sombra (volume 3D cartoon)
  ctx.fillStyle = 'rgba(0,0,0,0.32)';
  ctx.beginPath(); ctx.ellipse(3, 5, 27, 15, 0, 0, 7); ctx.fill();
  // rodas
  ctx.fillStyle = '#212121';
  [[14, -15], [14, 11], [-16, -15], [-16, 11]].forEach((w) => { roundRect(w[0], w[1], 13, 7, 3); ctx.fill(); });
  ctx.fillStyle = '#9e9e9e';
  [[18, -13.5], [18, 12.5], [-12, -13.5], [-12, 12.5]].forEach((w) => { ctx.beginPath(); ctx.arc(w[0], w[1], 2.4, 0, 7); ctx.fill(); });
  // aerofólio
  ctx.fillStyle = shade(e.color, -45); roundRect(-27, -16, 8, 32, 3); ctx.fill();
  // carroceria
  const body = ctx.createLinearGradient(0, -15, 0, 15);
  body.addColorStop(0, shade(e.color, 55)); body.addColorStop(0.5, e.color); body.addColorStop(1, shade(e.color, -40));
  ctx.fillStyle = body; roundRect(-24, -14, 50, 28, 11); ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.28)'; ctx.lineWidth = 1.6; roundRect(-24, -14, 50, 28, 11); ctx.stroke();
  // faixa de corrida
  ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.fillRect(-24, -3.4, 50, 6.8);
  // cabine / vidros
  const glass = ctx.createLinearGradient(-8, -11, 12, 11);
  glass.addColorStop(0, '#b3e5fc'); glass.addColorStop(1, '#0277bd');
  ctx.fillStyle = glass; roundRect(-9, -10.5, 22, 21, 8); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.55)'; roundRect(2, -9, 8, 7, 3); ctx.fill();
  // faróis e brilho
  ctx.fillStyle = '#fff9c4';
  ctx.beginPath(); ctx.arc(24, -8, 3.4, 0, 7); ctx.arc(24, 8, 3.4, 0, 7); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.35)'; roundRect(-20, -12, 34, 6, 3); ctx.fill();
  ctx.restore();
  drawLabel(e, pos);
}
function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const c = (v) => Math.max(0, Math.min(255, v + amt));
  return 'rgb(' + c(n >> 16) + ',' + c((n >> 8) & 255) + ',' + c(n & 255) + ')';
}
function drawLabel(e, pos) {
  const name = e.player.name.length > 14 ? e.player.name.slice(0, 13) + '…' : e.player.name;
  ctx.font = '800 13px "Segoe UI",system-ui,sans-serif';
  const tw = ctx.measureText(name).width;
  const w = tw + 44, h = 30, x = pos.x - w / 2, y = pos.y - 62;
  ctx.fillStyle = 'rgba(10,20,45,0.85)'; roundRect(x, y, w, h, 15); ctx.fill();
  ctx.strokeStyle = e.color; ctx.lineWidth = 2.4; roundRect(x, y, w, h, 15); ctx.stroke();
  // foto em círculo (ou inicial)
  const cx = x + 16, cy = y + h / 2, img = avatarImgs.get(e.player.id);
  ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, 12, 0, 7); ctx.clip();
  if (img) ctx.drawImage(img, cx - 12, cy - 12, 24, 24);
  else { ctx.fillStyle = e.color; ctx.fillRect(cx - 12, cy - 12, 24, 24);
    ctx.fillStyle = '#fff'; ctx.font = '900 14px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText((e.player.name[0] || '?').toUpperCase(), cx, cy + 5); }
  ctx.restore();
  ctx.strokeStyle = '#ffd54f'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(cx, cy, 12, 0, 7); ctx.stroke();
  ctx.fillStyle = '#fff'; ctx.font = '800 13px "Segoe UI",system-ui,sans-serif';
  ctx.textAlign = 'left'; ctx.fillText(name, x + 32, y + 19.5);
  // distância/pts embaixo do carro
  ctx.font = '900 13px sans-serif'; ctx.textAlign = 'center';
  const txt = state.phase === 'collect' ? e.points + ' pts' : Math.round(e.dist) + ' m';
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  const w2 = ctx.measureText(txt).width + 14;
  roundRect(pos.x - w2 / 2, pos.y + 24, w2, 20, 10); ctx.fill();
  ctx.fillStyle = '#ffd54f'; ctx.fillText(txt, pos.x, pos.y + 38.5);
}
function drawCars() {
  const ranked = rankedEntries();
  // desenha de trás pra frente (líder por cima)
  [...ranked].reverse().forEach((e) => {
    let frac;
    if (state.phase === 'collect') {
      const grid = state.entries.indexOf(e);
      frac = 0.995 - Math.floor(grid / 2) * 0.012; // grade de largada
      e._laneDraw = (grid % 2 === 0 ? -0.55 : 0.55);
    } else {
      frac = (e.visualDist || e.dist) / TRACK_METERS;
      e._laneDraw = e.lane;
    }
    drawCar(e, pointAt(frac, e._laneDraw), state.phase === 'race' && state.countdown <= 0);
  });
  if (state.phase === 'race' && state.countdown > 0) {
    ctx.font = '900 ' + Math.min(120, W * 0.3) + 'px sans-serif'; ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fillText(Math.ceil(state.countdown), W / 2 + 4, H * 0.44 + 4);
    ctx.fillStyle = '#ffd54f'; ctx.fillText(Math.ceil(state.countdown), W / 2, H * 0.44);
  } else if (state.phase === 'race' && state.phaseT > cfg.raceSec - 0.8) {
    ctx.font = '900 ' + Math.min(84, W * 0.2) + 'px sans-serif'; ctx.textAlign = 'center';
    ctx.fillStyle = '#00e676'; ctx.fillText('VAI! 🏁', W / 2, H * 0.44);
  }
}
// confete do pódio
function burstConfetti() {
  const cols = ['#e53935', '#fdd835', '#1e88e5', '#fb8c00', '#8e24aa', '#00e676'];
  for (let i = 0; i < 130; i++) state.confetti.push({
    x: Math.random() * W, y: -20 - Math.random() * H * 0.4,
    vx: (Math.random() - 0.5) * 60, vy: 90 + Math.random() * 140,
    r: Math.random() * 7, c: cols[i % 6], s: 5 + Math.random() * 6
  });
}
function drawConfetti(dt) {
  state.confetti = state.confetti.filter((c) => c.y < H + 20);
  for (const c of state.confetti) {
    c.x += c.vx * dt; c.y += c.vy * dt; c.r += dt * 6;
    ctx.save(); ctx.translate(c.x, c.y); ctx.rotate(c.r);
    ctx.fillStyle = c.c; ctx.fillRect(-c.s / 2, -c.s / 4, c.s, c.s / 2); ctx.restore();
  }
}

// ------------------------------------------------------------- placar
function avatarHTML(p, small) {
  if (p.avatar) return '<img class="avatar' + (small ? ' small' : '') + '" src="' + escapeAttr(p.avatar) + '" alt="" onerror="this.outerHTML=initialHTML(\'' + escapeAttr(p.name) + '\',' + (small ? 1 : 0) + ')">';
  return initialHTML(p.name, small ? 1 : 0);
}
window.initialHTML = (name, small) =>
  '<div class="avatar' + (small ? ' small' : '') + '">' + escapeHTML((name[0] || '?').toUpperCase()) + '</div>';
function escapeHTML(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function escapeAttr(s) { return escapeHTML(s); }
function giftSummary(bucket) {
  const parts = Object.entries(bucket.gifts).map(([k, n]) => (GIFTS[k] ? GIFTS[k].icon : '🎁') + '×' + n);
  return parts.length ? parts.join(' ') : 'sem presentes ainda';
}
function rowHTML(e, i) {
  const medal = ['🥇', '🥈', '🥉'][i] || (i + 1) + 'º';
  const right = state.phase === 'collect'
    ? '<b>' + e.points + ' pts</b><span>' + e.giftCount + ' presente(s)</span>'
    : '<b>' + Math.round(e.dist) + ' m</b><span>' + e.points + ' pts · ' + e.giftCount + '🎁</span>';
  return '<div class="row' + (i === 0 ? ' leader' : '') + '"><div class="pos">' + medal + '</div>' +
    avatarHTML(e.player, true) + '<div class="car-chip" style="background:' + e.color + '"></div>' +
    '<div class="who"><div class="name">' + escapeHTML(e.player.name) + (e.npc ? ' 🤖' : '') + '</div>' +
    '<div class="meta">' + giftSummary(e) + (e.player.wins ? ' · 🏆×' + e.player.wins : '') + '</div></div>' +
    '<div class="pts">' + right + '</div></div>';
}
function updateBoard() {
  const ranked = rankedEntries();
  let html = ranked.length ? ranked.map(rowHTML).join('')
    : '<div class="empty">Nenhum piloto ainda — manda uma 🌹 pra entrar!</div>';
  for (const w of state.waiting.values()) {
    html += '<div class="row waiting"><div class="pos">⏳</div>' + avatarHTML(w.player, true) +
      '<div class="who"><div class="name">' + escapeHTML(w.player.name) + '</div>' +
      '<div class="meta">próxima rodada · ' + giftSummary(w) + '</div></div>' +
      '<div class="pts"><b>' + w.points + ' pts</b><span>guardados</span></div></div>';
  }
  $('board-list').innerHTML = html;
  $('gift-values').textContent = '🌹 Rosa = ' + GIFTS.rose.points + ' · 🫶 Mãos coração = ' +
    GIFTS.heart_hands.points + ' · GG = ' + GIFTS.gg.points + ' · 🦖 = ' + GIFTS.mini_dino.points +
    ' · 🌴 = ' + GIFTS.coconut_tree.points + ' · 🌌 = ' + GIFTS.galaxy.points + ' pontos';
}
function showPodium(ranked) {
  const w = ranked[0];
  $('podium-title').textContent = '🏆 Vencedor da rodada ' + state.champRound + '/3!';
  $('podium-next').textContent = state.champRound >= 3
    ? '👑 Rank final do campeonato já já...'
    : 'Rodada ' + (state.champRound + 1) + '/3 do campeonato já já...';
  $('podium-winner').innerHTML = w
    ? avatarHTML(w.player, false) + '<div class="wname">' + escapeHTML(w.player.name) + '</div>' +
      '<div class="wmeta">' + Math.round(w.dist) + ' m · ' + w.points + ' pontos · ' + w.giftCount + ' presente(s)</div>'
    : '<div class="wname">Sem pilotos</div>';
  $('podium-list').innerHTML = ranked.map(rowHTML).join('');
  $('podium').classList.remove('hidden');
}
function showFinal(top3) {
  const champ = top3[0];
  $('podium-title').textContent = '👑 Rank final do campeonato!';
  $('podium-winner').innerHTML = champ
    ? avatarHTML(champ.player, false) + '<div class="wname">👑 ' + escapeHTML(champ.player.name) + '</div>' +
      '<div class="wmeta">Campeão das 3 rodadas · ' + champ.champPoints + ' pontos · 🏆×' + champ.wins + '</div>'
    : '<div class="wname">Sem pilotos</div>';
  $('podium-list').innerHTML = top3.map((c, i) =>
    '<div class="row final-row' + (i === 0 ? ' leader' : '') + '"><div class="pos">' +
    ['🥇', '🥈', '🥉'][i] + '</div>' + avatarHTML(c.player, false) +
    '<div class="who"><div class="name">' + escapeHTML(c.player.name) + '</div>' +
    '<div class="meta">🏆×' + c.wins + ' vitória(s) · ' + Math.round(c.dist) + ' m no total</div></div>' +
    '<div class="pts"><b>' + c.champPoints + ' pts</b><span>campeonato</span></div></div>').join('');
  $('podium-next').textContent = 'Novo campeonato de 3 rodadas já já... 🏁';
  $('podium').classList.remove('hidden');
}
function queueBanner(player, html) {
  state.bannerQueue.push({ player, html });
}
function tickBanner() {
  const el = $('banner');
  if (Date.now() < state.bannerUntil) return;
  const next = state.bannerQueue.shift();
  if (!next) { el.classList.add('hidden'); return; }
  el.innerHTML = avatarHTML(next.player, false) + '<div>' + next.html + '</div>';
  el.classList.remove('hidden');
  state.bannerUntil = Date.now() + 2600;
}

// ------------------------------------------------------------- áudio
const sfx = (() => {
  let ac = null, master = null, musicTimer = null, engineNodes = null;
  let enabled = localStorage.getItem('corrida-carros-som') !== '0';
  function ensure() {
    if (!ac) {
      ac = new (window.AudioContext || window.webkitAudioContext)();
      master = ac.createGain(); master.gain.value = 0.5;
      const comp = ac.createDynamicsCompressor();
      master.connect(comp); comp.connect(ac.destination);
    }
    if (ac.state === 'suspended') ac.resume();
    return ac;
  }
  function tone(freq, dur, type, vol, slideTo, delay) {
    if (!enabled) return; ensure();
    const t0 = ac.currentTime + (delay || 0);
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t0);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    g.gain.setValueAtTime(vol || 0.16, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    o.connect(g); g.connect(master); o.start(t0); o.stop(t0 + dur + 0.02);
  }
  function noise(dur, vol, freqFrom, freqTo) {
    if (!enabled) return; ensure();
    const len = ac.sampleRate * dur, buf = ac.createBuffer(1, len, ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = ac.createBufferSource(); src.buffer = buf;
    const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 1.2;
    f.frequency.setValueAtTime(freqFrom, ac.currentTime);
    f.frequency.exponentialRampToValueAtTime(freqTo, ac.currentTime + dur);
    const g = ac.createGain(); g.gain.value = vol;
    g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);
    src.connect(f); f.connect(g); g.connect(master); src.start();
  }
  // musiquinha animada de corrida (baixo + arpejo, loop)
  const BASS = [110, 110, 131, 110, 98, 98, 123, 147];
  const ARP = [440, 554, 659, 554, 392, 494, 587, 494];
  let step = 0;
  function startMusic() {
    if (musicTimer) return;
    musicTimer = setInterval(() => {
      if (!enabled || !state.started) return;
      tone(BASS[step % 8], 0.22, 'triangle', 0.10);
      if (step % 2 === 0) tone(ARP[(step / 2) % 8], 0.16, 'square', 0.028);
      step++;
    }, 235);
  }
  function engineStart() {
    if (!enabled) return; ensure(); stopEngine();
    const o = ac.createOscillator(), g = ac.createGain(), f = ac.createBiquadFilter();
    o.type = 'sawtooth'; f.type = 'lowpass'; f.frequency.value = 700;
    o.frequency.setValueAtTime(60, ac.currentTime);
    o.frequency.exponentialRampToValueAtTime(190, ac.currentTime + 2.2);
    g.gain.setValueAtTime(0.055, ac.currentTime);
    o.connect(f); f.connect(g); g.connect(master); o.start();
    engineNodes = { o, g };
    setTimeout(stopEngine, Math.max(1000, cfg.raceSec * 1000));
  }
  function stopEngine() {
    if (!engineNodes) return;
    try { engineNodes.g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.4);
      engineNodes.o.stop(ac.currentTime + 0.45); } catch (e) {}
    engineNodes = null;
  }
  return {
    get enabled() { return enabled; },
    toggle() { enabled = !enabled; localStorage.setItem('corrida-carros-som', enabled ? '1' : '0');
      if (!enabled) stopEngine(); return enabled; },
    unlock() { ensure(); startMusic(); },
    gift() { tone(880, 0.12, 'sine', 0.14); tone(1320, 0.16, 'sine', 0.12, null, 0.07); },
    join() { tone(523, 0.14, 'triangle', 0.16); tone(784, 0.2, 'triangle', 0.16, null, 0.1); },
    beep(go) { tone(go ? 1046 : 440, go ? 0.55 : 0.22, 'square', 0.13); },
    engineStart, stopEngine,
    overtake() { noise(0.35, 0.16, 500, 2400); },
    fanfare() { stopEngine(); [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.34, 'triangle', 0.17, null, i * 0.14));
      noise(0.8, 0.05, 1200, 3000); }
  };
})();

// ------------------------------------------------------------- servidor
let ws = null;
function connectWS() {
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
  ws.onmessage = (m) => {
    let ev; try { ev = JSON.parse(m.data); } catch (e) { return; }
    if (ev.type === 'status') {
      $('status-text').textContent = ev.message || '';
      $('status').classList.toggle('online', ev.state === 'online');
    } else if (ev.type === 'gift') onGift(ev);
    else if (ev.type === 'follow' || ev.type === 'share') {
      const p = personOf(ev);
      queueBanner(p, (ev.type === 'share' ? '🦜 ' : '➕ ') + escapeHTML(p.name) +
        (ev.type === 'share' ? ' compartilhou a live!' : ' seguiu! Manda um presente pra correr 🚗'));
    }
  };
  ws.onclose = () => setTimeout(connectWS, 3000);
}
connectWS();
function sendWS(obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }

// ------------------------------------------------------------- tela/config
$('sound-toggle').textContent = 'Som: ' + (sfx.enabled ? 'sim' : 'não');
$('sound-toggle').onclick = () => { $('sound-toggle').textContent = 'Som: ' + (sfx.toggle() ? 'sim' : 'não'); };
$('fullscreen').onclick = () => { if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen(); };
function useAccount(name) { if (name) sendWS({ type: 'setUsername', username: name }); $('account').value = ''; }
$('account-use').onclick = () => useAccount($('account').value.trim());
$('account-main').onclick = () => useAccount('eutahw');
$('account-test').onclick = () => useAccount('cortes_ptx13');
$('start-btn').onclick = () => {
  state.started = true; sfx.unlock();
  $('start-screen').classList.add('hidden');
  startCollect();
};
// painel escondido: segurar canto superior esquerdo
let holdTimer = null;
function toggleTestPanel() {
  const panel = $('test-panel');
  if (panel.classList.contains('hidden')) { fillConfig(); panel.classList.remove('hidden'); markPadSelection(); }
  else panel.classList.add('hidden');
}
$('hold-zone').addEventListener('pointerdown', () => {
  holdTimer = setTimeout(toggleTestPanel, 900);
});
['pointerup', 'pointerleave'].forEach((ev) => $('hold-zone').addEventListener(ev, () => clearTimeout(holdTimer)));
$('test-close').onclick = () => $('test-panel').classList.add('hidden');
function fillConfig() {
  $('cfg-collect').value = cfg.collectSec; $('cfg-race').value = cfg.raceSec;
  $('cfg-podium').value = cfg.podiumSec; $('cfg-dist').value = cfg.distPerPoint;
  $('cfg-npc').checked = cfg.npc;
  $('cfg-gifts').innerHTML = Object.entries(GIFTS).map(([k, g]) =>
    '<label>' + g.icon + ' ' + g.label + ' <input type="number" min="0" max="9999" id="cfg-pts-' + k + '" value="' + g.points + '"></label>').join('');
  $('test-grid').innerHTML = Object.entries(GIFTS).map(([k, g]) =>
    '<button data-gift="' + k + '">' + g.icon + ' ' + g.label + ' (+' + g.points + ')</button>').join('');
  document.querySelectorAll('#test-grid button').forEach((b, i) => {
    b.onclick = () => { padSel = i; markPadSelection();
      sendWS({ type: 'demo', gift: b.dataset.gift, from: $('test-name').value || 'Teste' }); };
  });
  markPadSelection();
}
$('cfg-save').onclick = () => {
  cfg.collectSec = Math.max(10, +$('cfg-collect').value || 60);
  cfg.raceSec = Math.max(15, +$('cfg-race').value || 30);
  cfg.podiumSec = Math.max(3, +$('cfg-podium').value || 12);
  cfg.distPerPoint = Math.max(1, +$('cfg-dist').value || 10);
  cfg.npc = $('cfg-npc').checked;
  for (const k in GIFTS) { const el = $('cfg-pts-' + k); if (el) GIFTS[k].points = Math.max(0, +el.value || 0); }
  saveCfg(); fillConfig(); updateBoard();
};
$('test-players').onclick = () => {
  ['Ana', 'Beto', 'Cris', 'Duda', 'Enzo'].forEach((name, i) => {
    setTimeout(() => sendWS({ type: 'demo', gift: ['rose', 'heart_hands', 'gg', 'mini_dino', 'capybara'][i], from: name }), i * 250);
  });
};
$('test-skip').onclick = () => { state.phaseT = Math.min(state.phaseT, 0.05); };

// ------------------------------------------------------------- controle
// Controle Bluetooth estilo PlayStation (sem guia na tela):
// quadrado rosa abre/fecha o painel de teste; com o painel aberto,
// D-pad/analógico navega nos presentes, X azul manda o selecionado e
// círculo vermelho fecha. Fora do painel, X larga/pula a fase e
// Start abre o painel.
let padSel = 0;
function padButtons() { return [...document.querySelectorAll('#test-grid button')]; }
function markPadSelection() {
  const btns = padButtons();
  if (!btns.length) return;
  padSel = Math.max(0, Math.min(btns.length - 1, padSel));
  btns.forEach((b, i) => b.classList.toggle('pad-selected', i === padSel));
  btns[padSel].scrollIntoView({ block: 'nearest' });
}
function movePadSelection(dx, dy) {
  const btns = padButtons();
  if (!btns.length) return;
  const cols = 2; // grade de presentes tem 2 colunas
  padSel = Math.max(0, Math.min(btns.length - 1, padSel + dx + dy * cols));
  markPadSelection();
}
const padPrev = {};
let padRepeatAt = 0, padRepeatDir = '';
function pollGamepad() {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  const pad = pads && [...pads].find(Boolean);
  if (!pad) return;
  const pressed = (i) => !!(pad.buttons[i] && pad.buttons[i].pressed);
  const edge = (name, down, fn) => { if (down && !padPrev[name]) fn(); padPrev[name] = down; };
  const panelOpen = !$('test-panel').classList.contains('hidden');
  edge('square', pressed(2), toggleTestPanel);
  edge('circle', pressed(1), () => { if (panelOpen) $('test-panel').classList.add('hidden'); });
  edge('x', pressed(0), () => {
    sfx.unlock();
    if (panelOpen) { const b = padButtons()[padSel]; if (b) b.click(); }
    else if (!state.started) $('start-btn').click();
    else state.phaseT = Math.min(state.phaseT, 0.05); // pula a fase
  });
  edge('start', pressed(9), () => { if (!panelOpen) toggleTestPanel(); });
  if (!panelOpen) { padRepeatDir = ''; return; }
  // direção: D-pad ou analógico esquerdo, com repetição ao segurar
  const ax = pad.axes[0] || 0, ay = pad.axes[1] || 0;
  let dir = '', dx = 0, dy = 0;
  if (pressed(14) || ax < -0.55) { dir = 'left'; dx = -1; }
  else if (pressed(15) || ax > 0.55) { dir = 'right'; dx = 1; }
  else if (pressed(12) || ay < -0.6) { dir = 'up'; dy = -1; }
  else if (pressed(13) || ay > 0.6) { dir = 'down'; dy = 1; }
  const now = performance.now();
  if (dir && (dir !== padRepeatDir || now - padRepeatAt > 220)) {
    movePadSelection(dx, dy);
    padRepeatDir = dir; padRepeatAt = now;
  } else if (!dir) padRepeatDir = '';
}
window.addEventListener('gamepadconnected', (e) => {
  // só vibra pra confirmar, sem aviso na tela
  if (e.gamepad.vibrationActuator) e.gamepad.vibrationActuator.playEffect('dual-rumble',
    { duration: 160, strongMagnitude: 0.5, weakMagnitude: 0.5 }).catch(() => {});
});

// ------------------------------------------------------------- loop 30fps
let last = performance.now(), acc = 0, boardT = 0;
function frame(now) {
  requestAnimationFrame(frame);
  pollGamepad();
  acc += now - last; last = now;
  if (acc < 1000 / 30) return;
  const dt = Math.min(0.1, acc / 1000); acc = 0;
  state.t += dt;
  tickPhase(dt); tickBanner();
  drawScene(); drawCars(); drawConfetti(dt);
  // contagem regressiva
  const remain = state.phase === 'race' && state.countdown > 0 ? state.countdown : state.phaseT;
  const mm = Math.floor(Math.max(0, remain) / 60), ss = Math.floor(Math.max(0, remain) % 60);
  $('count').textContent = mm + ':' + String(ss).padStart(2, '0');
  $('count').classList.toggle('urgent', remain <= 5.5 && state.phase !== 'podium' && state.phase !== 'final');
  $('count-label').textContent = state.phase === 'collect' ? 'ARRECADAÇÃO'
    : state.phase === 'race' ? (state.countdown > 0 ? 'LARGADA' : 'CORRIDA')
    : state.phase === 'final' ? 'RANK FINAL' : 'PÓDIO';
  boardT += dt;
  if (boardT > 0.25) { boardT = 0; if (state.phase !== 'podium' && state.phase !== 'final') updateBoard(); }
}
startCollect(); state.started = false; // pista viva atrás da tela inicial
requestAnimationFrame(frame);
