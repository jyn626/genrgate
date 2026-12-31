import { ErrorRequestHandler, Request, Response } from 'express';
import { DeezerServiceError } from '../services/deezer.service';
import { DiscoveryError } from '../services/discovery.service';
import { ExternalServiceError } from '../services/external-http';
import { TasteError } from '../taste/taste-error';

export const notFoundHandler = (_req: Request, res: Response): void => {
  res.status(404).json({
    error: { code: 'NOT_FOUND', message: 'Endpoint not found' },
  });
};

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof DeezerServiceError || err instanceof DiscoveryError || err instanceof TasteError || err instanceof ExternalServiceError) {
    res.status(err.statusCode).json({
      error: { code: err.code, message: err.message },
    });
    return;
  }

  console.error('Unexpected error:', err);
  res.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
  });
};
