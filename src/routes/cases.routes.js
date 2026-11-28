import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db.js';
import { authMiddleware } from '../auth.js';
import { computeRoll, pickWeighted, generateServerSeed, hashServerSeed } from '../fair.js';

export const casesRouter = Router();

// Временный пул. Потом вынесем в БД: Case, CaseItem(weight).
const DEMO_CASE = [
  { petId: 'starter_1', name: 'Noobini Pizzanini', image: '/pets/noobini-pizzanini.webp', price: 50, weight: 60 },
  { petId: 'starter_2', name: 'Strawberry Elephant', image: '/pets/strawberry-elephant.webp', price: 500, weight: 30 },
  { petId: 'starter_3', name: 'La Supreme Combinasion', image: '/pets/la-supreme-combinasion.webp', price: 5000, weight: 10 },
];

const openSchema = z.object({
  caseId: z.string().default('starter'),
});

casesRouter.post('/open', authMiddleware, async (req, res) => {
  const parsed = openSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'bad_body' });

  const user = await prisma.user.findUnique({ where: { id: req.userId } });
  if (!user) return res.status(404).json({ error: 'not_found' });

  const price = 100; // цена демо-кейса
  if (Number(user.balance) < price) {
    return res.status(400).json({ error: 'not_enough_balance' });
  }

  // Гарантируем, что у юзера есть пара сидов
  let serverSeed = user.serverSeed;
  let serverSeedHash = user.serverSeedHash;
  let clientSeed = user.clientSeed;
  if (!serverSeed) {
    serverSeed = generateServerSeed();
    serverSeedHash = hashServerSeed(serverSeed);
    clientSeed = clientSeed || Math.random().toString(36).slice(2, 18);
  }

  const nonce = user.nonce + 1;
  const roll = computeRoll(serverSeed, clientSeed, nonce);
  const picked = pickWeighted(DEMO_CASE, roll);

  // Транзакция: списать баланс, начислить пета, записать drop, обновить сиды/nonce
  const result = await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: {
        balance: { decrement: price },
        wagerLeft: { increment: price * 0.15 },
        serverSeed,
        serverSeedHash,
        clientSeed,
        nonce,
      },
    });

    const drop = await tx.drop.create({
      data: {
        userId: user.id,
        source: 'case',
        sourceId: parsed.data.caseId,
        petId: picked.petId,
        price: picked.price,
        serverSeed,
        clientSeed,
        nonce,
        roll,
      },
    });

    return drop;
  });

  res.json({
    ok: true,
    drop: {
      id: result.id,
      petId: picked.petId,
      name: picked.name,
      image: picked.image,
      price: picked.price,
    },
    fair: {
      serverSeedHash,
      clientSeed,
      nonce,
      roll,
    },
  });
});
