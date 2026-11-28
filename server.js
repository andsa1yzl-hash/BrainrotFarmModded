import http from 'http';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import express from 'express';
import cors from 'cors';
import jwt from 'jsonwebtoken';
import Database from 'better-sqlite3';
import { Server as SocketServer } from 'socket.io';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ============ КОНФИГ ============
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev_secret_change_me';
const TG_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';

// ============ БД ============
const db = new Database(path.join(__dirname, 'db.sqlite'));
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    tg_id TEXT UNIQUE,
    username TEXT,
    first_name TEXT,
    photo_url TEXT,
    balance REAL DEFAULT 0,
    wager_left REAL DEFAULT 0,
    client_seed TEXT DEFAULT '',
    server_seed TEXT DEFAULT '',
    server_seed_hash TEXT DEFAULT '',
    nonce INTEGER DEFAULT 0,
    created_at INTEGER DEFAULT (strftime('%s','now'))
  );

  CREATE TABLE IF NOT EXISTS pets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    image TEXT NOT NULL,
    price REAL NOT NULL,
    rarity TEXT DEFAULT 'common'
  );

  CREATE TABLE IF NOT EXISTS inventory (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    pet_id TEXT NOT NULL,
    mutation TEXT,
    price REAL NOT NULL,
    created_at INTEGER DEFAULT (strftime('%s','now'))
  );

  CREATE TABLE IF NOT EXISTS drops (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    source TEXT NOT NULL,
    source_id TEXT,
    pet_id TEXT,
    price REAL NOT NULL,
    server_seed TEXT,
    client_seed TEXT,
    nonce INTEGER,
    roll REAL,
    created_at INTEGER DEFAULT (strftime('%s','now'))
  );

  CREATE TABLE IF NOT EXISTS cases (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    image TEXT NOT NULL,
    price REAL NOT NULL
  );

  CREATE TABLE IF NOT EXISTS case_items (
    id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL,
    pet_id TEXT NOT NULL,
    weight REAL NOT NULL
  );
`);

// ============ СИД ПЕТОВ И КЕЙСОВ ============
const seedPets = db.prepare(`INSERT OR IGNORE INTO pets (id, name, image, price, rarity) VALUES (?, ?, ?, ?, ?)`);
const PETS = [
  ['noobini-pizzanini', 'Noobini Pizzanini', '/pets/noobini-pizzanini.webp', 50, 'common'],
  ['strawberry-elephant', 'Strawberry Elephant', '/pets/strawberry-elephant.webp', 500, 'rare'],
  ['la-supreme-combinasion', 'La Supreme Combinasion', '/pets/la-supreme-combinasion.webp', 5000, 'legendary'],
  ['dragon-canneloni', 'Dragon Canneloni', '/pets/dragon-canneloni.webp', 1500, 'epic'],
  ['john-pork', 'John Pork', '/pets/john-pork.webp', 800, 'rare'],
  ['kraken', 'Kraken', '/pets/kraken.webp', 3000, 'legendary'],
  ['meowl', 'Meowl', '/pets/meowl.webp', 400, 'rare'],
  ['garama', 'Garama', '/pets/garama.webp', 250, 'common'],
];
for (const p of PETS) seedPets.run(...p);

const seedCases = db.prepare(`INSERT OR IGNORE INTO cases (id, name, image, price) VALUES (?, ?, ?, ?)`);
const CASES = [
  ['starter', 'Стартовый кейс', '/cases/starter-case.webp', 100],
  ['autumn', 'Осенний кейс', '/cases/autumn-case.webp', 500],
  ['hell', 'Адский кейс', '/cases/hell-case.webp', 2000],
  ['allin', 'ALL-IN кейс', '/cases/allin-case.webp', 10000],
];
for (const c of CASES) seedCases.run(...c);

// веса для стартового кейса (сумма = 100)
db.exec(`DELETE FROM case_items WHERE case_id = 'starter'`);
const seedItem = db.prepare(`INSERT INTO case_items (id, case_id, pet_id, weight) VALUES (?, ?, ?, ?)`);
const STARTER_ITEMS = [
  ['noobini-pizzanini', 55],
  ['garama', 20],
  ['meowl', 12],
  ['strawberry-elephant', 8],
  ['john-pork', 3],
  ['dragon-canneloni', 1.5],
  ['kraken', 0.4],
  ['la-supreme-combinasion', 0.1],
];
for (const [petId, w] of STARTER_ITEMS) {
  seedItem.run(crypto.randomUUID(), 'starter', petId, w);
}

// для остальных кейсов — копия с другими весами (упрощённо)
function ensureCaseItems(caseId, weights) {
  const count = db.prepare(`SELECT COUNT(*) as c FROM case_items WHERE case_id = ?`).get(caseId).c;
  if (count > 0) return;
  for (const [petId, w] of weights) {
    seedItem.run(crypto.randomUUID(), caseId, petId, w);
  }
}
ensureCaseItems('autumn', [['garama', 40], ['meowl', 30], ['strawberry-elephant', 20], ['john-pork', 7], ['dragon-canneloni', 2.5], ['kraken', 0.5]]);
ensureCaseItems('hell', [['john-pork', 40], ['strawberry-elephant', 30], ['dragon-canneloni', 20], ['kraken', 8], ['la-supreme-combinasion', 2]]);
ensureCaseItems('allin', [['dragon-canneloni', 50], ['kraken', 30], ['la-supreme-combinasion', 20]]);

// ============ ХЕЛПЕРЫ ============
function genServerSeed() { return crypto.randomBytes(32).toString('hex'); }
function hashServerSeed(s) { return crypto.createHash('sha256').update(s).digest('hex'); }
function computeRoll(serverSeed, clientSeed, nonce) {
  const h = crypto.createHmac('sha256', serverSeed).update(`${clientSeed}:${nonce}`).digest('hex');
  return parseInt(h.slice(0, 8), 16) / 0x100000000;
}
function pickWeighted(items, roll) {
  const total = items.reduce((s, i) => s + i.weight, 0);
  let acc = 0;
  const target = roll * total;
  for (const it of items) { acc += it.weight; if (target < acc) return it; }
  return items[items.length - 1];
}
function signJwt(userId) { return jwt.sign({ sub: userId }, JWT_SECRET, { expiresIn: '30d' }); }

function verifyTgInitData(initData, botToken) {
  if (!botToken) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');
  const dcs = [...params.entries()].sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const calc = crypto.createHmac('sha256', secret).update(dcs).digest('hex');
  if (calc !== hash) return null;
  const u = params.get('user');
  return u ? JSON.parse(u) : null;
}

function authMw(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'no_token' });
  try {
    const p = jwt.verify(token, JWT_SECRET);
    req.userId = p.sub;
    next();
  } catch {
    return res.status(401).json({ error: 'bad_token' });
  }
}

// ============ EXPRESS ============
const app = express();
app.use(cors({ origin: CORS_ORIGIN, credentials: true }));
app.use(express.json({ limit: '2mb' }));

app.get('/api/health', (_req, res) => res.json({ ok: true, ts: Date.now() }));

// ---- AUTH ----
app.post('/api/auth/telegram', (req, res) => {
  const { initData } = req.body || {};
  if (!initData) return res.status(400).json({ error: 'no_init_data' });

  const tgUser = verifyTgInitData(initData, TG_BOT_TOKEN);
  if (!tgUser) return res.status(401).json({ error: 'bad_init_data' });

  const tgId = String(tgUser.id);
  let user = db.prepare(`SELECT * FROM users WHERE tg_id = ?`).get(tgId);
  if (!user) {
    const id = crypto.randomUUID();
    db.prepare(`INSERT INTO users (id, tg_id, username, first_name, photo_url, balance) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(id, tgId, tgUser.username || null, tgUser.first_name || null, tgUser.photo_url || null, 1000);
    user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(id);
  }

  res.json({ token: signJwt(user.id), user: publicUser(user) });
});

// DEV-вход без Telegram (для теста)
app.post('/api/auth/dev', (req, res) => {
  const tgId = 'dev_' + (req.body?.name || 'guest');
  let user = db.prepare(`SELECT * FROM users WHERE tg_id = ?`).get(tgId);
  if (!user) {
    const id = crypto.randomUUID();
    db.prepare(`INSERT INTO users (id, tg_id, username, first_name, balance) VALUES (?, ?, ?, ?, ?)`)
      .run(id, tgId, 'dev', 'Dev User', 10000);
    user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(id);
  }
  res.json({ token: signJwt(user.id), user: publicUser(user) });
});

// ---- USER ----
app.get('/api/user/me', authMw, (req, res) => {
  const u = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.userId);
  if (!u) return res.status(404).json({ error: 'not_found' });
  res.json(publicUser(u));
});

// демо-пополнение (для теста)
app.post('/api/user/deposit', authMw, (req, res) => {
  const amount = Number(req.body?.amount || 0);
  if (!(amount > 0) || amount > 1e6) return res.status(400).json({ error: 'bad_amount' });
  db.prepare(`UPDATE users SET balance = balance + ?, wager_left = wager_left + ? WHERE id = ?`)
    .run(amount, amount * 1.5, req.userId);
  const u = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.userId);
  res.json(publicUser(u));
});

// ---- INVENTORY ----
app.get('/api/inventory', authMw, (req, res) => {
  const rows = db.prepare(`
    SELECT i.id, i.pet_id, i.mutation, i.price, p.name, p.image, p.rarity
    FROM inventory i JOIN pets p ON p.id = i.pet_id
    WHERE i.user_id = ? ORDER BY i.price DESC
  `).all(req.userId);
  res.json(rows.map(r => ({
    id: r.id, petId: r.pet_id, name: r.name, image: r.image,
    rarity: r.rarity, mutation: r.mutation, price: r.price,
  })));
});

app.post('/api/inventory/:id/sell', authMw, (req, res) => {
  const item = db.prepare(`SELECT * FROM inventory WHERE id = ? AND user_id = ?`).get(req.params.id, req.userId);
  if (!item) return res.status(404).json({ error: 'not_found' });
  const tx = db.transaction(() => {
    db.prepare(`DELETE FROM inventory WHERE id = ?`).run(item.id);
    db.prepare(`UPDATE users SET balance = balance + ? WHERE id = ?`).run(item.price, req.userId);
    db.prepare(`INSERT INTO drops (id, user_id, source, source_id, pet_id, price) VALUES (?, ?, 'sell', ?, ?, ?)`)
      .run(crypto.randomUUID(), req.userId, item.id, item.pet_id, item.price);
  });
  tx();
  const u = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.userId);
  res.json({ ok: true, soldFor: item.price, user: publicUser(u) });
});

// ---- CASES ----
app.get('/api/cases', (_req, res) => {
  const rows = db.prepare(`SELECT * FROM cases ORDER BY price ASC`).all();
  res.json(rows.map(c => ({ id: c.id, name: c.name, image: c.image, price: c.price })));
});

app.get('/api/cases/:id', (req, res) => {
  const c = db.prepare(`SELECT * FROM cases WHERE id = ?`).get(req.params.id);
  if (!c) return res.status(404).json({ error: 'not_found' });
  const items = db.prepare(`
    SELECT ci.weight, p.id as pet_id, p.name, p.image, p.price, p.rarity
    FROM case_items ci JOIN pets p ON p.id = ci.pet_id WHERE ci.case_id = ?
  `).all(c.id);
  const total = items.reduce((s, i) => s + i.weight, 0);
  res.json({
    id: c.id, name: c.name, image: c.image, price: c.price,
    items: items.map(i => ({
      petId: i.pet_id, name: i.name, image: i.image, price: i.price, rarity: i.rarity,
      chance: +(i.weight / total * 100).toFixed(2),
    })),
  });
});

app.post('/api/cases/open', authMw, (req, res) => {
  const { caseId, count } = req.body || {};
  const n = Math.max(1, Math.min(5, Number(count) || 1));
  const c = db.prepare(`SELECT * FROM cases WHERE id = ?`).get(caseId);
  if (!c) return res.status(404).json({ error: 'case_not_found' });

  const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.userId);
  if (!user) return res.status(404).json({ error: 'user_not_found' });

  const totalCost = c.price * n;
  if (user.balance < totalCost) return res.status(400).json({ error: 'not_enough_balance' });

  const items = db.prepare(`
    SELECT ci.weight, p.id as pet_id, p.name, p.image, p.price, p.rarity
    FROM case_items ci JOIN pets p ON p.id = ci.pet_id WHERE ci.case_id = ?
  `).all(c.id);
  if (!items.length) return res.status(500).json({ error: 'case_empty' });

  // готовим сиды
  let serverSeed = user.server_seed || genServerSeed();
  let serverSeedHash = user.server_seed_hash || hashServerSeed(serverSeed);
  let clientSeed = user.client_seed || crypto.randomBytes(8).toString('hex');
  let nonce = user.nonce;

  const results = [];
  const tx = db.transaction(() => {
    for (let k = 0; k < n; k++) {
      nonce += 1;
      const roll = computeRoll(serverSeed, clientSeed, nonce);
      const picked = pickWeighted(items, roll);

      const invId = crypto.randomUUID();
      db.prepare(`INSERT INTO inventory (id, user_id, pet_id, price) VALUES (?, ?, ?, ?)`)
        .run(invId, user.id, picked.pet_id, picked.price);
      db.prepare(`INSERT INTO drops (id, user_id, source, source_id, pet_id, price, server_seed, client_seed, nonce, roll) VALUES (?, ?, 'case', ?, ?, ?, ?, ?, ?, ?)`)
        .run(crypto.randomUUID(), user.id, c.id, picked.pet_id, picked.price, serverSeed, clientSeed, nonce, roll);

      results.push({
        inventoryId: invId,
        petId: picked.pet_id, name: picked.name, image: picked.image,
        rarity: picked.rarity, price: picked.price,
        fair: { serverSeedHash, clientSeed, nonce, roll },
      });
    }

    db.prepare(`
      UPDATE users SET balance = balance - ?, wager_left = wager_left + ?,
        server_seed = ?, server_seed_hash = ?, client_seed = ?, nonce = ?
      WHERE id = ?
    `).run(totalCost, totalCost * 0.15, serverSeed, serverSeedHash, clientSeed, nonce, user.id);
  });
  tx();

  const updated = db.prepare(`SELECT * FROM users WHERE id = ?`).get(user.id);
  res.json({ ok: true, count: n, drops: results, user: publicUser(updated) });
});

// ---- HISTORY ----
app.get('/api/history', authMw, (req, res) => {
  const rows = db.prepare(`
    SELECT d.id, d.source, d.source_id, d.pet_id, d.price, d.roll, d.nonce,
           d.server_seed, d.client_seed, d.created_at, p.name, p.image
    FROM drops d LEFT JOIN pets p ON p.id = d.pet_id
    WHERE d.user_id = ? ORDER BY d.created_at DESC LIMIT 100
  `).all(req.userId);
  res.json(rows);
});

function publicUser(u) {
  return {
    id: u.id, tgId: u.tg_id, username: u.username, firstName: u.first_name,
    photoUrl: u.photo_url, balance: u.balance, wagerLeft: u.wager_left,
    serverSeedHash: u.server_seed_hash, clientSeed: u.client_seed, nonce: u.nonce,
  };
}

// ---- СТАТИКА ----
app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ---- ОШИБКИ ----
app.use((err, _req, res, _next) => {
  console.error('[ERR]', err);
  res.status(500).json({ error: 'internal', message: err.message });
});

// ============ SOCKET.IO + РАКЕТА ============
const server = http.createServer(app);
const io = new SocketServer(server, { cors: { origin: CORS_ORIGIN } });

io.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  if (!token) return next(new Error('no_token'));
  try {
    const p = jwt.verify(token, JWT_SECRET);
    socket.userId = p.sub;
    next();
  } catch { next(new Error('bad_token')); }
});

// Ракета: простой раунд каждые ~10 сек
const rocketState = {
  phase: 'waiting',         // waiting | flying | crashed
  multiplier: 1,
  crashAt: 1,
  players: new Map(),       // userId -> { bet, cashout, cashedOut, userName }
  history: [],
};

function startRocketRound() {
  rocketState.phase = 'waiting';
  rocketState.multiplier = 1;
  rocketState.crashAt = 1 + Math.random() * 9; // 1x..10x
  rocketState.players.clear();
  io.emit('rocket:state', { phase: 'waiting', multiplier: 1, crashAt: null, history: rocketState.history });

  setTimeout(() => {
    rocketState.phase = 'flying';
    io.emit('rocket:state', { phase: 'flying', multiplier: 1, history: rocketState.history });

    const tick = setInterval(() => {
      rocketState.multiplier = +(rocketState.multiplier * 1.03).toFixed(2);

      // авто-кэшауты
      for (const [uid, p] of rocketState.players) {
        if (!p.cashedOut && p.autoCashout && rocketState.multiplier >= p.autoCashout) {
          doCashout(uid);
        }
      }

      if (rocketState.multiplier >= rocketState.crashAt) {
        clearInterval(tick);
        rocketState.phase = 'crashed';
        const crashAt = rocketState.multiplier;
        rocketState.history.unshift({ crashAt, ts: Date.now() });
        rocketState.history = rocketState.history.slice(0, 20);
        io.emit('rocket:state', { phase: 'crashed', multiplier: crashAt, crashAt, history: rocketState.history });
        setTimeout(startRocketRound, 4000);
      } else {
        io.emit('rocket:tick', { multiplier: rocketState.multiplier });
      }
    }, 150);
  }, 5000);
}

function doCashout(userId) {
  const p = rocketState.players.get(userId);
  if (!p || p.cashedOut) return;
  p.cashedOut = true;
  const win = +(p.bet * rocketState.multiplier).toFixed(2);
  db.prepare(`UPDATE users SET balance = balance + ? WHERE id = ?`).run(win, userId);
  io.to(`user:${userId}`).emit('rocket:cashout', { multiplier: rocketState.multiplier, win });
}

io.on('connection', (socket) => {
  socket.join(`user:${socket.userId}`);
  socket.emit('rocket:state', { phase: rocketState.phase, multiplier: rocketState.multiplier, history: rocketState.history });

  socket.on('rocket:bet', ({ amount, autoCashout }) => {
    const uid = socket.userId;
    if (rocketState.phase !== 'waiting') return socket.emit('rocket:error', 'round_in_progress');
    const bet = Number(amount);
    if (!(bet > 0)) return socket.emit('rocket:error', 'bad_bet');
    const u = db.prepare(`SELECT * FROM users WHERE id = ?`).get(uid);
    if (!u || u.balance < bet) return socket.emit('rocket:error', 'not_enough_balance');
    if (rocketState.players.has(uid)) return socket.emit('rocket:error', 'already_bet');

    db.prepare(`UPDATE users SET balance = balance - ? WHERE id = ?`).run(bet, uid);
    rocketState.players.set(uid, { bet, autoCashout: Number(autoCashout) || 0, cashedOut: false });
    socket.emit('rocket:bet_ok', { bet });
  });

  socket.on('rocket:cashout', () => {
    if (rocketState.phase !== 'flying') return socket.emit('rocket:error', 'not_flying');
    doCashout(socket.userId);
  });
});

startRocketRound();

// ============ START ============
server.listen(PORT, () => {
  console.log(`🚀 http://localhost:${PORT}`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    console.log(`\n${sig} — bye`);
    try { db.close(); } catch {}
    server.close(() => process.exit(0));
  });
}
