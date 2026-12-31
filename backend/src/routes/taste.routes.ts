import { NextFunction, Request, Response, Router } from 'express';
import { TasteError } from '../taste/taste-error';
import { TasteService, tasteService } from '../services/taste.service';
import { TasteFeedback, TasteMode, TasteRequest } from '../types/taste.types';

type AsyncHandler = (req: Request, res: Response) => Promise<void>;

function asyncHandler(fn: AsyncHandler) {
  return (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };
}

function bodyObject(req: Request): Record<string, unknown> {
  if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
    throw new TasteError('Request body must be a JSON object', 'INVALID_INPUT', 400);
  }
  return req.body as Record<string, unknown>;
}

function parseLimit(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value);
  throw new TasteError('limit must be a positive integer', 'INVALID_INPUT', 400);
}

function parseBoolean(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new TasteError('includeTracks must be true or false', 'INVALID_INPUT', 400);
}

export function createTasteRoutes(service: TasteService = tasteService): Router {
  const tasteRoutes = Router();

  tasteRoutes.get('/modes', (_req, res) => {
    res.json(service.getConfig());
  });

  tasteRoutes.post('/profile', asyncHandler(async (req, res) => {
    const result = await service.createProfile(bodyObject(req) as TasteRequest);
    res.status(201).json(result);
  }));

  tasteRoutes.get('/profile/:profileId', asyncHandler(async (req, res) => {
    res.json({ profileId: req.params.profileId, profile: service.getProfile(String(req.params.profileId)) });
  }));

  tasteRoutes.post('/profile/:profileId/feedback', asyncHandler(async (req, res) => {
    const body = bodyObject(req);
    if (typeof body.type !== 'string') {
      throw new TasteError('feedback requires a type', 'INVALID_INPUT', 400);
    }
    const feedback: TasteFeedback = {
      type: body.type as TasteFeedback['type'],
      artistId: typeof body.artistId === 'number' || typeof body.artistId === 'string' ? body.artistId : undefined,
      artistName: typeof body.artistName === 'string' ? body.artistName : undefined,
    };
    const result = await service.applyFeedback(String(req.params.profileId), feedback);
    res.json(result);
  }));

  tasteRoutes.post('/recommendations', asyncHandler(async (req, res) => {
    const result = await service.recommend(bodyObject(req) as TasteRequest);
    res.json(result);
  }));

  tasteRoutes.get('/recommendations', asyncHandler(async (req, res) => {
    const q = req.query;
    const artists = typeof q.artists === 'string' && q.artists.trim()
      ? q.artists.split(',').map((name) => ({ name: name.trim() })).filter((item) => item.name)
      : undefined;
    const request: TasteRequest = {
      profileId: typeof q.profileId === 'string' ? q.profileId : undefined,
      artists,
      mode: q.mode as TasteMode | undefined,
      limit: parseLimit(q.limit),
      includeTracks: parseBoolean(q.includeTracks),
      external: q.external !== undefined || q.listenbrainzUser !== undefined
        ? {
            enabled: q.external === undefined ? undefined : parseBoolean(q.external),
            listenbrainzUser: typeof q.listenbrainzUser === 'string' ? q.listenbrainzUser : undefined,
          }
        : undefined,
    };
    res.json(await service.recommend(request));
  }));

  return tasteRoutes;
}

export const tasteRoutes = createTasteRoutes();
