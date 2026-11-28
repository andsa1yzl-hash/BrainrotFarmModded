import http from 'http';
import express from 'express';
import cors from 'cors';
import { config } from './src/config.js';
import { prisma } from './src/db.js';
import { redis } from './src/redis.js';
import { initSocket } from './src/socket.js';
import { authRouter } from './src/routes/auth.routes.js';
import { userRouter } from './src/routes/user.routes.js';
import { inventoryRouter } from './src/routes/inventory.routes.js';
import { casesRouter } from './src/routes/cases.routes.js';

const app = express();
app.use(cors({ origin: config.corsOrigin, credentials: true }));
app.use(express.json({ limit: '1mb' }));

// health
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, ts: Date.now() });
});

// routes
app.use('/api/auth', authRouter);
app.use('/api/user', userRouter);
app.use('/api/inventory', inventoryRouter);
app.use('/api/cases', casesRouter);

// ошибки
app.use((err, _req, res, _next) => {
  console.error('[ERR]', err);
  res.status(500).json({ error: 'internal' });
});

const server = http.createServer(app);
const io = initSocket(server);

// прокидываем io в req, чтобы роуты могли эмитить
app.set('io', io);

async function start() {
  await prisma.$connect();
  await redis.ping();

  server.listen(config.port, () => {
    console.log(`🚀 API on http://localhost:${config.port}`);
  });
}

start().catch((e) => {
  console.error('Fatal start error:', e);
  process.exit(1);
});

// graceful shutdown
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    console.log(`\n${sig} — shutting down`);
    await prisma.$disconnect();
    await redis.quit();
    server.close(() => process.exit(0));
  });
}
