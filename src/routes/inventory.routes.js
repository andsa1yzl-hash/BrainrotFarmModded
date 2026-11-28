import { Router } from 'express';
import { prisma } from '../db.js';
import { authMiddleware } from '../auth.js';

export const inventoryRouter = Router();

inventoryRouter.get('/', authMiddleware, async (req, res) => {
  const items = await prisma.inventoryItem.findMany({
    where: { userId: req.userId },
    include: { pet: true },
    orderBy: { price: 'desc' },
  });

  res.json(
    items.map((i) => ({
      id: i.id,
      petId: i.petId,
      name: i.pet.name,
      image: i.pet.image,
      mutation: i.mutation,
      price: i.price.toString(),
    }))
  );
});

inventoryRouter.post('/:id/sell', authMiddleware, async (req, res) => {
  const item = await prisma.inventoryItem.findFirst({
    where: { id: req.params.id, userId: req.userId },
  });
  if (!item) return res.status(404).json({ error: 'not_found' });

  await prisma.$transaction([
    prisma.inventoryItem.delete({ where: { id: item.id } }),
    prisma.user.update({
      where: { id: req.userId },
      data: { balance: { increment: item.price } },
    }),
  ]);

  res.json({ ok: true, soldFor: item.price.toString() });
});
