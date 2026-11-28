import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import {
  verifyTelegramInitData,
  signJwt,
  upsertUserFromTelegram,
} from '../auth.js';

export const authRouter = Router();

const bodySchema = z.object({ initData: z.string().min(10) });

authRouter.post('/telegram', async (req, res) => {
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'bad_body' });

  const tgUser = verifyTelegramInitData(parsed.data.initData, config.tgBotToken);
  if (!tgUser) return res.status(401).json({ error: 'bad_init_data' });

  const user = await upsertUserFromTelegram(tgUser);
  const token = signJwt(user.id);

  res.json({
    token,
    user: {
      id: user.id,
      tgId: user.tgId.toString(),
      username: user.username,
      firstName: user.firstName,
      balance: user.balance.toString(),
      wagerLeft: user.wagerLeft.toString(),
    },
  });
});
