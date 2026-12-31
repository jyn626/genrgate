import express from 'express';
import { errorHandler, notFoundHandler } from './middleware/error.middleware';
import { deezerRoutes } from './routes/deezer.routes';
import { discoveryRoutes } from './routes/discovery.routes';
import { externalRoutes } from './routes/external.routes';
import { tasteRoutes } from './routes/taste.routes';

export function createApp() {
  const app = express();

  app.use(express.json({ limit: '64kb' }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api/deezer', deezerRoutes);
  app.use('/api/discovery', discoveryRoutes);
  app.use('/api/taste', tasteRoutes);
  app.use('/api/external', externalRoutes);
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
