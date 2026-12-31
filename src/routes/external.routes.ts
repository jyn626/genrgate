import { NextFunction, Request, Response, Router } from 'express';
import { isMbid } from '../discovery/external-identity';
import { ExternalDiscoveryService, externalDiscoveryService } from '../services/external-discovery.service';
import { TasteError } from '../taste/taste-error';
import { ExternalRadioMode } from '../types/external.types';

type AsyncHandler = (req: Request, res: Response) => Promise<void>;

function asyncHandler(fn: AsyncHandler) {
  return (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };
}

function parseIntParam(value: unknown, name: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined;
  const raw = Array.isArray(value) ? value[0] : value;
  const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new TasteError(`${name} must be an integer between ${min} and ${max}`, 'INVALID_INPUT', 400);
  }
  return parsed;
}

function singleQuery(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

const RADIO_MODES: readonly ExternalRadioMode[] = ['easy', 'medium', 'hard'];

export function createExternalRoutes(service: ExternalDiscoveryService = externalDiscoveryService): Router {
  const routes = Router();

  routes.get('/status', (_req, res) => {
    res.json(service.getStatus());
  });

  routes.get('/artist', asyncHandler(async (req, res) => {
    const deezerId = parseIntParam(req.query.deezerId, 'deezerId', 1, Number.MAX_SAFE_INTEGER);
    const mbid = singleQuery(req.query.mbid);
    if (mbid && !isMbid(mbid)) {
      throw new TasteError('mbid must be a valid MusicBrainz UUID', 'INVALID_INPUT', 400);
    }
    const discogsId = parseIntParam(req.query.discogsId, 'discogsId', 1, Number.MAX_SAFE_INTEGER);
    const name = singleQuery(req.query.name);
    if (!deezerId && !mbid && !discogsId && !name) {
      throw new TasteError('Provide deezerId, mbid, discogsId, or name', 'INVALID_INPUT', 400);
    }
    const bundle = await service.getArtistContext({ deezerId, mbid, discogsId, name });
    if (!bundle) {
      res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'No verified external artist metadata could be resolved' },
      });
      return;
    }
    res.json(bundle);
  }));

  routes.get('/artist/:deezerId', asyncHandler(async (req, res) => {
    const deezerId = parseIntParam(req.params.deezerId, 'deezerId', 1, Number.MAX_SAFE_INTEGER);
    const bundle = await service.getArtistContext({ deezerId, name: singleQuery(req.query.name) });
    if (!bundle) {
      res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'No verified external artist metadata could be resolved' },
      });
      return;
    }
    res.json(bundle);
  }));

  /** Seed-artist LB radio from a MusicBrainz artist MBID, NOT user listening history. */
  routes.get('/radio/artist/:mbid', asyncHandler(async (req, res) => {
    const mbid = String(req.params.mbid ?? '').trim();
    if (!isMbid(mbid)) {
      throw new TasteError('mbid must be a valid MusicBrainz UUID', 'INVALID_INPUT', 400);
    }
    const rawMode = singleQuery(req.query.mode);
    if (rawMode && !RADIO_MODES.includes(rawMode as ExternalRadioMode)) {
      throw new TasteError('mode must be easy, medium, or hard', 'INVALID_INPUT', 400);
    }
    const result = await service.getSeedArtistRadio(mbid, {
      mode: rawMode as ExternalRadioMode | undefined,
      maxSimilarArtists: parseIntParam(req.query.maxSimilarArtists, 'maxSimilarArtists', 1, 10),
      maxRecordingsPerArtist: parseIntParam(req.query.maxRecordingsPerArtist, 'maxRecordingsPerArtist', 1, 5),
    });
    res.json(result);
  }));

  /** User listening-history collaborative filtering, explicitly separate from seed-artist radio. */
  routes.get('/recommendations/user/:username', asyncHandler(async (req, res) => {
    const username = String(req.params.username ?? '').trim();
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/.test(username) || username.includes('..')) {
      throw new TasteError('Invalid ListenBrainz username', 'INVALID_INPUT', 400);
    }
    const count = parseIntParam(req.query.count, 'count', 1, 25);
    const offset = parseIntParam(req.query.offset, 'offset', 0, 1000);
    res.json(await service.getUserHistoryRecommendations(username, count ?? 10, offset ?? 0));
  }));

  return routes;
}

export const externalRoutes = createExternalRoutes();
