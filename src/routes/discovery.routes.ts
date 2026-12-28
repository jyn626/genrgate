import { NextFunction, Request, Response, Router } from 'express';
import {
  DISCOVERY_LIMITATIONS,
  DiscoveryError,
  POPULARITY_FORMULA,
  discoveryService,
} from '../services/discovery.service';
import { DISCOVERY_LEVELS, DiscoveryLevel, RankingWeights } from '../types/discovery.types';

export const discoveryRoutes = Router();

type AsyncHandler = (req: Request, res: Response) => Promise<void>;

function asyncHandler(fn: AsyncHandler) {
  return (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };
}

interface CommonOptions {
  level?: DiscoveryLevel;
  limit?: number;
  includeTracks?: boolean;
  weights?: Partial<RankingWeights>;
}

function parseIntQuery(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw new DiscoveryError(`Query parameter "${name}" must be a non-negative integer`, 'INVALID_INPUT', 400);
  }
  return Number(value);
}

function parseLevel(value: unknown): DiscoveryLevel | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !DISCOVERY_LEVELS.includes(value as DiscoveryLevel)) {
    throw new DiscoveryError(`level must be one of: ${DISCOVERY_LEVELS.join(', ')}`, 'INVALID_INPUT', 400);
  }
  return value as DiscoveryLevel;
}

function parseIncludeTracks(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new DiscoveryError('includeTracks must be "true" or "false"', 'INVALID_INPUT', 400);
}

function parseFloatQuery(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value)) {
    throw new DiscoveryError(`Query parameter "${name}" must be a number between 0 and 1`, 'INVALID_INPUT', 400);
  }
  return Number(value);
}

function parseCommonOptions(req: Request): CommonOptions {
  const weights: Partial<RankingWeights> = {};
  const genreWeight = parseFloatQuery(req.query.genreWeight, 'genreWeight');
  const relatednessWeight = parseFloatQuery(req.query.relatednessWeight, 'relatednessWeight');
  const popularityWeight = parseFloatQuery(req.query.popularityWeight, 'popularityWeight');
  if (genreWeight !== undefined) weights.genreSimilarity = genreWeight;
  if (relatednessWeight !== undefined) weights.relatedness = relatednessWeight;
  if (popularityWeight !== undefined) weights.popularityFit = popularityWeight;

  return {
    level: parseLevel(req.query.level),
    limit: parseIntQuery(req.query.limit, 'limit'),
    includeTracks: parseIncludeTracks(req.query.includeTracks),
    weights: Object.keys(weights).length > 0 ? weights : undefined,
  };
}

function parseQueryText(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new DiscoveryError(`Query parameter "${name}" is required`, 'INVALID_INPUT', 400);
  }
  return value.trim();
}

function parseIdParam(value: string | string[], name: string): string {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw new DiscoveryError(`${name} must be a non-negative integer`, 'INVALID_INPUT', 400);
  }
  return value;
}

discoveryRoutes.get('/levels', (_req, res) => {
  const config = discoveryService.getConfig();
  res.json({
    levels: DISCOVERY_LEVELS,
    defaultLevel: config.defaultLevel,
    weights: config.weights,
    bands: {
      undergroundMax: config.undergroundMax,
      mainstreamMin: config.mainstreamMin,
    },
    popularityFormula: POPULARITY_FORMULA,
    limitations: DISCOVERY_LIMITATIONS,
  });
});

discoveryRoutes.get('/genres', asyncHandler(async (_req, res) => {
  res.json(await discoveryService.getGenres());
}));

discoveryRoutes.get(
  '/artist/:id',
  asyncHandler(async (req, res) => {
    res.json(
      await discoveryService.discoverByArtist({
        artistId: parseIdParam(req.params.id, 'artistId'),
        ...parseCommonOptions(req),
      }),
    );
  }),
);

discoveryRoutes.get(
  '/artist',
  asyncHandler(async (req, res) => {
    res.json(
      await discoveryService.discoverByArtist({
        artistName: parseQueryText(req.query.q, 'q'),
        ...parseCommonOptions(req),
      }),
    );
  }),
);

discoveryRoutes.get(
  '/genre/:id',
  asyncHandler(async (req, res) => {
    res.json(
      await discoveryService.discoverByGenre({
        genreId: parseIdParam(req.params.id, 'genreId'),
        ...parseCommonOptions(req),
      }),
    );
  }),
);

discoveryRoutes.get(
  '/genre',
  asyncHandler(async (req, res) => {
    res.json(
      await discoveryService.discoverByGenre({
        genreName: parseQueryText(req.query.q, 'q'),
        ...parseCommonOptions(req),
      }),
    );
  }),
);
