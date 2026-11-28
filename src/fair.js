import crypto from 'crypto';

export function generateServerSeed() {
  return crypto.randomBytes(32).toString('hex');
}

export function hashServerSeed(seed) {
  return crypto.createHash('sha256').update(seed).digest('hex');
}

export function computeRoll(serverSeed, clientSeed, nonce) {
  const hmac = crypto
    .createHmac('sha256', serverSeed)
    .update(`${clientSeed}:${nonce}`)
    .digest('hex');

  // Берём первые 8 hex-символов → 32-бит int → float [0,1)
  const int = parseInt(hmac.slice(0, 8), 16);
  return int / 0x100000000;
}

export function pickWeighted(items, roll) {
  // items: [{ weight, ... }], roll: [0,1)
  const total = items.reduce((s, i) => s + i.weight, 0);
  let acc = 0;
  const target = roll * total;
  for (const item of items) {
    acc += item.weight;
    if (target < acc) return item;
  }
  return items[items.length - 1];
}
