import { NextFunction, Request, Response, Router } from 'express';
import { DeezerServiceError, deezerService } from '../services/deezer.service';
import { DeezerSearchOptions } from '../types/deezer.types';

export const deezerRoutes = Router();

type AsyncHandler = (req: Request, res: Response) => Promise<void>;

function asyncHandler(fn: AsyncHandler) {
  return (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };
}

function parseQueryText(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new DeezerServiceError('Query parameter "q" is required', 'INVALID_INPUT', 400);
  }
  return value.trim();
}

function parseIntegerParam(value: unknown, name: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw new DeezerServiceError(`Query parameter "${name}" must be a non-negative integer`, 'INVALID_INPUT', 400);
  }
  return Number(value);
}

function parseIdParam(value: string | string[]): string {
  if (typeof value !== 'string') {
    throw new DeezerServiceError('Artist id must be a positive integer', 'INVALID_INPUT', 400);
  }
  return value;
}

function parseSearchOptions(req: Request): DeezerSearchOptions {
  return {
    limit: parseIntegerParam(req.query.limit, 'limit'),
    offset: parseIntegerParam(req.query.offset, 'offset'),
  };
}

deezerRoutes.get(
  '/search/artists',
  asyncHandler(async (req, res) => {
    const result = await deezerService.searchArtists(parseQueryText(req.query.q), parseSearchOptions(req));
    res.json(result);
  }),
);

deezerRoutes.get(
  '/search/tracks',
  asyncHandler(async (req, res) => {
    const result = await deezerService.searchTracks(parseQueryText(req.query.q), parseSearchOptions(req));
    res.json(result);
  }),
);

deezerRoutes.get(
  '/search/albums',
  asyncHandler(async (req, res) => {
    const result = await deezerService.searchAlbums(parseQueryText(req.query.q), parseSearchOptions(req));
    res.json(result);
  }),
);

deezerRoutes.get(
  '/artists/:id',
  asyncHandler(async (req, res) => {
    const artist = await deezerService.getArtist(parseIdParam(req.params.id));
    res.json(artist);
  }),
);

deezerRoutes.get(
  '/artists/:id/albums',
  asyncHandler(async (req, res) => {
    const discography = await deezerService.getArtistDiscography(
      parseIdParam(req.params.id),
      parseSearchOptions(req),
    );
    res.json(discography);
  }),
);
