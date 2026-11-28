import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import { config } from './config.js';

export function initSocket(httpServer) {
  const io = new Server(httpServer, {
    cors: { origin: config.corsOrigin, credentials: true },
  });

  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    if (!token) return next(new Error('no_token'));
    try {
      const payload = jwt.verify(token, config.jwtSecret);
      socket.userId = payload.sub;
      next();
    } catch {
      next(new Error('bad_token'));
    }
  });

  io.on('connection', (socket) => {
    socket.join(`user:${socket.userId}`);

    socket.on('rocket:join', () => {
      socket.join('rocket');
    });

    socket.on('disconnect', () => {});
  });

  return io;
}
