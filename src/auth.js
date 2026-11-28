import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { config } from './config.js';
import { prisma } from './db.js';

/**
 * Проверка initData из Telegram WebApp.
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */
export function verifyTelegramInitData(initData, botToken) {
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;

  params.delete('hash');

  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');

  const secretKey = crypto
    .createHmac('sha256', 'WebAppData')
    .update(botToken)
    .digest();

  const calcHash = crypto
    .createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest('hex');

  if (calcHash !== hash) return null;

  const userRaw = params.get('user');
  if (!userRaw) return null;

  const user = JSON.parse(userRaw);
  return user; // { id, first_name, last_name, username, photo_url, ... }
}

export function signJwt(userId) {
  return jwt.sign({ sub: userId }, config.jwtSecret, { expiresIn: '30d' });
}

export function authMiddleware(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'no_token' });

  try {
    const payload = jwt.verify(token, config.jwtSecret);
    req.userId = payload.sub;
    next();
  } catch {
    return res.status(401).json({ error: 'bad_token' });
  }
}

export async function upsertUserFromTelegram(tgUser) {
  const user = await prisma.user.upsert({
    where: { tgId: BigInt(tgUser.id) },
    update: {
      username: tgUser.username || null,
      firstName: tgUser.first_name || null,
      lastName: tgUser.last_name || null,
      photoUrl: tgUser.photo_url || null,
    },
    create: {
      tgId: BigInt(tgUser.id),
      username: tgUser.username || null,
      firstName: tgUser.first_name || null,
      lastName: tgUser.last_name || null,
      photoUrl: tgUser.photo_url || null,
    },
  });
  return user;
}
