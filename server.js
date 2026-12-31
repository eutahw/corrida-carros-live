'use strict';
/*
 * Corrida de Carros — servidor da live
 * -----------------------------------------
 * Serve o jogo (public/) e escuta os eventos da live do TikTok
 * (presentes, chat, curtidas) com tiktok-live-connector, repassando
 * tudo em tempo real para a página do jogo via WebSocket.
 *
 * Sem login e sem senha: a conexão lê os mesmos eventos públicos que
 * qualquer espectador da live recebe. A conta acompanhada pode ser
 * trocada na tela do jogo (padrão @eutahw, teste na @Cortes_ptx13).
 *
 * Variáveis de ambiente:
 *   PORT                    porta (o Render define sozinho)
 *   TIKTOK_USERNAME         conta inicial (padrão: eutahw)
 *   SIGN_API_KEY            opcional, chave da Euler Stream
 *   DISABLE_TIKTOK_CONNECT  "1" desliga a conexão real (usado nos testes)
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const DISABLE_CONNECT = process.env.DISABLE_TIKTOK_CONNECT === '1';
const publicDir = path.join(__dirname, 'public');
const startedAt = Date.now();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.ico': 'image/x-icon'
};

// ---------------------------------------------------------------- presentes
// Cada presente conhecido vira uma "chave" que o jogo sabe transformar
// em efeito. Nomes em inglês (como o TikTok entrega) e em português.
const GIFT_KEYS = [
  { key: 'rose',            names: ['rose', 'rosa'] },
  { key: 'love_you',        names: ['i love you', 'love you', 'amo voce', 'amo vc', 'te amo'] },
  { key: 'heart_me',        names: ['heart me'] },
  { key: 'super_gg',        names: ['super gg', 'bow and arrow', 'bow arrow', 'arco e flecha', 'arco', 'flecha', 'cupid', 'cupido', 'archer', 'arqueiro'] },
  { key: 'gg',              names: ['gg'] },
  { key: 'candy_cane',      names: ['candy cane', 'bengala doce', 'bengala'] },
  { key: 'heart_hands',     names: ['heart hands', 'heart hand', 'maos fazendo coracao', 'maos de coracao', 'finger heart'] },
  { key: 'fireworks',       names: ['fireworks', 'firework', 'fogos de artificio', 'fogos', 'rojao', 'firecracker'] },
  { key: 'mini_dino',       names: ['mini dino', 'mini dinosaur', 'mini dinossauro', 'dinossauro', 'dino'] },
  { key: 'hood',            names: ['capuz do bem', 'capuz', 'hood of good', 'good hood', 'hood'] },
  { key: 'perfume',         names: ['perfume'] },
  { key: 'capybara',        names: ['capybara', 'capivara'] },
  { key: 'donut',           names: ['donut', 'doughnut', 'rosquinha'] },
  { key: 'mustache',        names: ['hat and mustache', 'mustache hat', 'chapeu e bigode', 'chapeu de bigode', 'mustache', 'moustache', 'bigode'] },
  { key: 'coconut_tree',    names: ['palm tree', 'coconut tree', 'coqueiro', 'palmeira', 'coconut', 'coco'] },
  { key: 'piranhas',        names: ['corgi', 'corgiu', 'piranhas', 'piranha'] },
  { key: 'galaxy',          names: ['galaxy', 'galaxia'] }
];
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
function giftKeyOf(name) {
  const n = norm(name);
  const all = GIFT_KEYS.flatMap((g) => g.names.map((name2) => ({ key: g.key, name: norm(name2) })));
  // Nome exato primeiro (ex.: "GG" e "Dino" não podem casar por pedaço
  // dentro de outro nome); depois o nome conhecido mais longo contido.
  const exact = all.find((a) => n === a.name);
  if (exact) return exact.key;
  const hit = all
    .filter((a) => a.name.length >= 4)
    .sort((a, b) => b.name.length - a.name.length)
    .find((a) => n.includes(a.name));
  return hit ? hit.key : 'other';
}

// ---------------------------------------------------------------- estado
let username = cleanUsername(process.env.TIKTOK_USERNAME || 'eutahw') || 'eutahw';
let liveStatus = { state: 'aguardando', message: 'Procurando a live...' };
// Evidência real de sala ao vivo: connect() resolver NÃO basta (a conexão
// pode ficar "zumbi": socket aberto numa sala velha/morta, sem evento
// nenhum chegando, e o jogo mostrava AO VIVO sem presente ativar).
// Só vira AO VIVO quando chega evento de verdade da sala.
let lastEventAt = null;        // último evento real recebido (qualquer conexão)
let connectionEventAt = null;  // último evento real da conexão atual
const EVIDENCE_TIMEOUT_MS = Number(process.env.LIVE_EVIDENCE_TIMEOUT_MS || 30000);
const SILENCE_TIMEOUT_MS = Number(process.env.LIVE_SILENCE_TIMEOUT_MS || 90000);

function safeLogText(value) {
  // Logs/status nunca devem expor a conta conectada nem a sala.
  return String(value || '')
    .replace(new RegExp('\\b' + username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'gi'), '[conta]')
    .replace(/@[A-Za-z0-9._]+/g, '[conta]')
    .replace(/\b(roomId|sala)\s*[:=]?\s*[A-Za-z0-9_-]+/gi, '$1 [oculta]');
}

function cleanUsername(raw) {
  // O TikTok trata o @ com maiúscula como conta inexistente na busca da
  // live (Cortes_ptx13 = user_not_found, cortes_ptx13 resolve), então
  // normaliza tudo para minúsculas.
  const u = String(raw || '').trim().replace(/^@/, '').toLowerCase();
  return /^[a-z0-9._]{2,24}$/.test(u) ? u : null;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const clean = decodeURIComponent(url.pathname);

  // Saúde / acordar o Render (plano free dorme quando fica parado).
  if (clean === '/health' || clean === '/api/status') {
    return sendJson(res, 200, {
      ok: true,
      app: 'corrida-de-carros',
      status: liveStatus,
      lastEventSecondsAgo: lastEventAt ? Math.round((Date.now() - lastEventAt) / 1000) : null,
      clients: wss ? wss.clients.size : 0,
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000)
    });
  }

  // Disparo manual de presente (reserva / teste): POST /api/demo
  // Corpo: {"gift":"galaxy","from":"Yara"}
  if (clean === '/api/demo' && req.method === 'POST') {
    let body = '';
    req.on('data', (chunk) => { body += chunk; if (body.length > 4096) req.destroy(); });
    req.on('end', () => {
      try {
        const data = JSON.parse(body || '{}');
        const ev = data.share ? demoShareEvent(data.from, data.avatar)
          : demoGiftEvent(data.gift, data.from, data.avatar);
        broadcast(ev);
        sendJson(res, 200, { ok: true, event: ev });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: 'JSON inválido' });
      }
    });
    return;
  }

  const file = clean === '/' ? 'index.html' : clean.replace(/^\//, '');
  const full = path.join(publicDir, file);
  if (!full.startsWith(publicDir) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Não encontrado');
  }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(full)] || 'application/octet-stream',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  fs.createReadStream(full).pipe(res);
});

function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

// ---------------------------------------------------------------- websocket
const wss = new WebSocketServer({ server });
function broadcast(obj) {
  const msg = JSON.stringify(obj);
  for (const client of wss.clients) if (client.readyState === 1) client.send(msg);
}
function setStatus(state, message) {
  liveStatus = { state, message };
  console.log('[status]', message);
  broadcast({ type: 'status', ...liveStatus });
}

const DEMO_NAMES = {
  rose: 'Rosa', gg: 'GG', candy_cane: 'Bengala Doce', heart_hands: 'Mãos fazendo coração',
  mini_dino: 'Mini Dino', capybara: 'Capivara', donut: 'Donut',
  mustache: 'Chapéu e Bigode', coconut_tree: 'Coqueiro', piranhas: 'Corgi',
  super_gg: 'Super GG', perfume: 'Perfume',
  love_you: 'Amo você', heart_me: 'Heart Me', fireworks: 'Fogos de Artifício', hood: 'Capuz do Bem',
  galaxy: 'Galáxia', other: 'Presente'
};
const DEMO_COINS = {
  rose: 1, gg: 1, candy_cane: 1, heart_hands: 5, mini_dino: 10, capybara: 30,
  donut: 30, mustache: 99, coconut_tree: 199, piranhas: 299,
  super_gg: 100, galaxy: 1000, perfume: 20,
  love_you: 1, heart_me: 1, fireworks: 5, hood: 10, other: 1
};
function demoShareEvent(from, avatar) {
  return {
    type: 'share',
    demo: true,
    from: String(from || 'Teste').slice(0, 40),
    avatar: avatarOf({ profilePictureUrl: avatar }),
    uniqueId: null
  };
}
function demoGiftEvent(gift, from, avatar) {
  const key = DEMO_NAMES[gift] ? gift : giftKeyOf(gift);
  return {
    type: 'gift',
    demo: true,
    giftKey: key,
    giftName: DEMO_NAMES[key] || 'Presente',
    from: String(from || 'Teste').slice(0, 40),
    // Presente de teste não tem fotinha: o jogo mostra a inicial do nome.
    avatar: avatarOf({ profilePictureUrl: avatar }),
    uniqueId: null,
    repeatCount: 1,
    diamonds: DEMO_COINS[key] || 1
  };
}

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'status', ...liveStatus }));
  ws.on('message', (raw) => {
    let data;
    try { data = JSON.parse(raw); } catch (e) { return; }
    if (data.type === 'demo') {
      broadcast(data.share ? demoShareEvent(data.from, data.avatar)
        : demoGiftEvent(data.gift, data.from, data.avatar));
    } else if (data.type === 'demoShare') {
      broadcast(demoShareEvent(data.from, data.avatar));
    } else if (data.type === 'setUsername') {
      const next = cleanUsername(data.username);
      if (!next) {
        ws.send(JSON.stringify({ type: 'status', ...liveStatus, error: 'Nome de conta inválido' }));
        return;
      }
      // Digitar o mesmo @ de novo força reconexão limpa (destrava conexão zumbi).
      switchUsername(next);
    } else if (data.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong', at: Date.now() }));
    }
  });
});

// ---------------------------------------------------------------- tiktok
let TikTokLiveConnection = null;
let WebcastEvent = null;
try {
  const lib = require('tiktok-live-connector');
  TikTokLiveConnection = lib.TikTokLiveConnection;
  WebcastEvent = lib.WebcastEvent;
  // A rota Euler de roomId exige plano Business, então fica SEMPRE
  // desligada, com ou sem chave: com SIGN_API_KEY válida ela gerava
  // 401 intermitente. A chave gratuita serve só pra assinatura do
  // WebSocket (options.apiKey); a sala é resolvida pelas rotas públicas.
  if (lib.IsLiveRouteConfig) lib.IsLiveRouteConfig.skipFetchRoomIdFromEulerRoute = true;
  if (lib.RoomIdRouteConfig) lib.RoomIdRouteConfig.skipFetchRoomIdFromEulerRoute = true;
} catch (err) {
  console.error('[tiktok] biblioteca não carregou:', safeLogText(err && err.message));
}

let connection = null;
let connecting = false;
let retryTimer = null;
let evidenceTimer = null;
let silenceTimer = null;
let generation = 0; // invalida callbacks de conexões antigas ao trocar de @

function userNameOf(data) {
  const u = (data && data.user) || data || {};
  return u.nickname || u.uniqueId || u.displayId || 'Visitante';
}
// Fotinha de quem mandou: o tiktok-live-connector entrega
// profilePictureUrl no evento (achatado) e avatarLarge no usuário cru.
// Só repassa URL https (CDN do TikTok) e curta, nada de outro esquema.
function avatarOf(data) {
  const u = (data && data.user) || {};
  const candidates = [
    data && data.profilePictureUrl,
    u.profilePictureUrl,
    u.avatarLarge && u.avatarLarge.urlList && u.avatarLarge.urlList[0],
    u.avatarMedium && u.avatarMedium.urlList && u.avatarMedium.urlList[0],
    u.avatarThumb && u.avatarThumb.urlList && u.avatarThumb.urlList[0],
    data && data.userDetails && data.userDetails.profilePictureUrls
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && /^https:\/\//i.test(c) && c.length <= 600) return c;
  }
  return null;
}
function uniqueIdOf(data) {
  const u = (data && data.user) || data || {};
  const id = u.uniqueId || u.displayId || null;
  return typeof id === 'string' && id.length <= 40 ? id : null;
}
function giftOf(data) {
  const info = data.extendedGiftInfo || data.gift || {};
  return {
    name: info.name || data.giftName || (data.gift && data.gift.name) || 'Presente',
    diamonds: Number(info.diamond_count || info.diamondCount || data.diamondCount || 1),
    repeatCount: Math.max(1, Number(data.repeatCount || 1)),
    repeatEnd: data.repeatEnd !== false
  };
}

function scheduleRetry(delayMs) {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(connectTikTok, delayMs == null ? 30000 : delayMs);
}

function clearWatchdogs() {
  clearTimeout(evidenceTimer); evidenceTimer = null;
  clearTimeout(silenceTimer); silenceTimer = null;
}

// Chegou evento real da sala: agora sim é AO VIVO. Rearma o watchdog de
// silêncio — se a sala ficar muda por muito tempo, a conexão morreu.
function noteLiveEvent(gen) {
  if (gen !== generation) return;
  lastEventAt = Date.now();
  connectionEventAt = lastEventAt;
  clearTimeout(evidenceTimer); evidenceTimer = null;
  if (liveStatus.state !== 'online') setStatus('online', 'AO VIVO');
  clearTimeout(silenceTimer);
  silenceTimer = setTimeout(() => {
    if (gen !== generation) return;
    console.error('[tiktok] silêncio longo sem evento da sala; reconectando');
    forceReconnect('A conexão com a live ficou muda. Reconectando...', 3000);
  }, SILENCE_TIMEOUT_MS);
}

// Derruba a conexão atual (zumbi ou não) e reconecta do zero.
function forceReconnect(message, delayMs) {
  disconnectCurrent();
  setStatus('aguardando', message);
  scheduleRetry(delayMs == null ? 3000 : delayMs);
}

function disconnectCurrent() {
  generation += 1;
  clearTimeout(retryTimer);
  clearWatchdogs();
  connectionEventAt = null;
  connecting = false;
  if (connection) {
    try { connection.disconnect(); } catch (e) { /* já caiu */ }
    connection = null;
  }
}

function switchUsername(next) {
  const same = next === username;
  username = next;
  disconnectCurrent();
  setStatus('conectando', same
    ? 'Reconectando na live...'
    : 'Trocando de conta. Procurando a live...');
  connectTikTok();
}

async function connectTikTok() {
  const gen = generation;
  if (DISABLE_CONNECT) {
    setStatus('offline', 'Modo teste: conexão com a live desligada neste servidor.');
    return;
  }
  if (!TikTokLiveConnection) {
    setStatus('offline', 'Biblioteca do TikTok não carregou. Os botões de demonstração continuam funcionando.');
    return;
  }
  if (connecting || (connection && connection.isConnected)) return;
  connecting = true;
  connectionEventAt = null;
  setStatus('conectando', 'Conectando na live...');

  const options = { enableExtendedGiftInfo: true, processInitialData: false };
  if (process.env.SIGN_API_KEY) options.apiKey = process.env.SIGN_API_KEY;
  connection = new TikTokLiveConnection(username, options);
  const mine = () => gen === generation;

  connection.on(WebcastEvent.GIFT, (data) => {
    if (!mine()) return;
    noteLiveEvent(gen);
    const gift = giftOf(data);
    if (!gift.repeatEnd) return; // combo: só dispara no fim, com a contagem total
    broadcast({
      type: 'gift',
      demo: false,
      giftKey: giftKeyOf(gift.name),
      giftName: gift.name,
      from: userNameOf(data),
      avatar: avatarOf(data),
      uniqueId: uniqueIdOf(data),
      repeatCount: gift.repeatCount,
      diamonds: gift.diamonds
    });
  });
  connection.on(WebcastEvent.CHAT, (data) => {
    if (!mine()) return;
    noteLiveEvent(gen);
    broadcast({ type: 'chat', from: userNameOf(data), comment: String(data.comment || '').slice(0, 200) });
  });
  connection.on(WebcastEvent.LIKE, (data) => {
    if (!mine()) return;
    noteLiveEvent(gen);
    broadcast({ type: 'like', from: userNameOf(data), count: Number(data.likeCount || 1) });
  });
  connection.on(WebcastEvent.FOLLOW, (data) => {
    if (mine()) noteLiveEvent(gen);
    if (mine()) broadcast({ type: 'follow', from: userNameOf(data),
      avatar: avatarOf(data), uniqueId: uniqueIdOf(data) });
  });
  connection.on(WebcastEvent.SHARE, (data) => {
    if (mine()) noteLiveEvent(gen);
    if (mine()) broadcast({ type: 'share', from: userNameOf(data),
      avatar: avatarOf(data), uniqueId: uniqueIdOf(data) });
  });
  connection.on(WebcastEvent.ROOM_USER, (data) => {
    if (mine()) noteLiveEvent(gen);
    if (mine()) broadcast({ type: 'viewers', count: Number(data.viewerCount || data.total || 0) });
  });
  // Entrada de espectador / ação social também provam sala viva.
  if (WebcastEvent.MEMBER) connection.on(WebcastEvent.MEMBER, () => { if (mine()) noteLiveEvent(gen); });
  if (WebcastEvent.SOCIAL) connection.on(WebcastEvent.SOCIAL, () => { if (mine()) noteLiveEvent(gen); });
  connection.on(WebcastEvent.STREAM_END, () => {
    if (!mine()) return;
    clearWatchdogs();
    setStatus('offline', 'A live terminou. Esperando a próxima...');
    scheduleRetry();
  });
  connection.on('error', (err) => console.error('[tiktok]', safeLogText((err && err.message) || err)));
  connection.on('disconnected', () => {
    if (mine() && liveStatus.state !== 'offline') {
      clearWatchdogs();
      setStatus('offline', 'Conexão com a live caiu. Tentando de novo...');
      scheduleRetry(10000);
    }
  });

  const withTimeout = (p, ms) => Promise.race([
    p, new Promise((_, rej) => setTimeout(() => rej(new Error('tempo esgotado')), ms))
  ]);
  try {
    // Conecta direto, sem fetchIsLive() antes: a checagem prévia usa as
    // mesmas rotas (HTML/API) que o TikTok bloqueia em IP de servidor, e
    // falhava mesmo com a live no ar. O connect() resolve a sala sozinho
    // e lança UserOfflineError quando a conta não está ao vivo.
    await withTimeout(connection.connect(), 45000);
    if (!mine()) return;
    if (connectionEventAt) {
      setStatus('online', 'AO VIVO');
    } else {
      // Socket abriu, mas nenhum evento da sala ainda: não é AO VIVO.
      // Se nada chegar no prazo, é conexão zumbi/sala morta: reconecta.
      setStatus('aguardando', 'Conectou, confirmando se a live está no ar...');
      clearTimeout(evidenceTimer);
      evidenceTimer = setTimeout(() => {
        if (!mine() || connectionEventAt) return;
        console.error('[tiktok] connect resolveu sem nenhum evento da sala; reconectando');
        forceReconnect('A live ainda não confirmou. Tentando de novo...', 5000);
      }, EVIDENCE_TIMEOUT_MS);
    }
  } catch (err) {
    if (!mine()) return;
    clearWatchdogs();
    const msg = String((err && err.message) || err);
    console.error('[tiktok] connect falhou:', safeLogText(msg));
    if (/offline|not.*live|UserOffline/i.test(msg)) {
      setStatus('offline', 'A conta ainda não está ao vivo. O jogo tenta de novo sozinho a cada 30s.');
    } else if (/401|api key|Anonymous access/i.test(msg)) {
      setStatus('offline', 'O TikTok pediu uma chave gratuita de assinatura (Euler Stream). Os botões de teste funcionam; tentando de novo em 30s.');
    } else if (/user_not_found/i.test(msg)) {
      setStatus('offline', 'Não achei essa conta no TikTok. Confira o @ digitado (tudo minúsculo) e tente de novo.');
    } else if (/blocked|SIGI_STATE|Invalid response/i.test(msg)) {
      setStatus('offline', 'O TikTok bloqueou a busca da live neste servidor agora. Tentando de novo em 30s...');
      clearTimeout(retryTimer);
      retryTimer = setTimeout(connectTikTok, 30000);
      return;
    } else {
      setStatus('offline', 'Não consegui conectar agora. Tentando de novo em 30s.');
    }
    scheduleRetry();
  } finally {
    if (mine()) connecting = false;
  }
}

server.listen(PORT, HOST, () => {
  console.log('\nCorrida de Carros rodando em http://localhost:' + PORT);
  console.log('Conta da live configurada' + (DISABLE_CONNECT ? ' (conexão desligada: modo teste)' : '') + '\n');
  connectTikTok();
});

process.on('SIGTERM', () => { disconnectCurrent(); server.close(() => process.exit(0)); });
