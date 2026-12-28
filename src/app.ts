import express from 'express';
import { errorHandler, notFoundHandler } from './middleware/error.middleware';
import { deezerRoutes } from './routes/deezer.routes';
import { discoveryRoutes } from './routes/discovery.routes';

export function createApp() {
  const app = express();

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api/deezer', deezerRoutes);
  app.use('/api/discovery', discoveryRoutes);
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
