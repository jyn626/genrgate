import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { RequestCache } from '../src/discovery/request-cache';
import {
  DEFAULT_RANKING_WEIGHTS,
  computeGenreSimilarity,
  computePopularityFit,
  computePopularityIndex,
  scoreCandidate,
  scoreTrack,
} from '../src/discovery/ranking';
import { DiscoveryError, DiscoveryService } from '../src/services/discovery.service';
import { DiscoveryResult } from '../src/types/discovery.types';
import { createApp } from '../src/app';
import { FixtureDeezerClient } from './helpers/deezer-client';

/**
 * Deterministic tests backed by real Deezer API responses recorded from live
 * discovery runs (tests/fixtures/deezer-recordings.json). No metadata is invented.
 */
const fixturePath = path.join(__dirname, 'fixtures', 'deezer-recordings.json');
const client = new FixtureDeezerClient(fixturePath);
const discovery = new DiscoveryService({ deezer: client });

function assertClean(result: DiscoveryResult, options: { seedId: number; targetGenreId?: number }): void {
  expect(result.seed.id).toBe(options.seedId);
  const ids = result.artists.map((item) => item.artist.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids).not.toContain(options.seedId);
  expect(result.artists.length).toBeGreaterThan(0);
  for (const item of result.artists) {
    expect(item.score).toBeGreaterThanOrEqual(0);
    expect(item.score).toBeLessThanOrEqual(1);
    expect(item.popularity.index === null || (item.popularity.index >= 0 && item.popularity.index <= 1)).toBe(true);
    expect(item.reasons.length).toBeGreaterThan(0);
    if (options.targetGenreId !== undefined) {
      expect(item.genres.map((genre) => genre.id)).toContain(options.targetGenreId);
    }
  }
  const trackIds = result.tracks.map((item) => item.track.id);
  expect(new Set(trackIds).size).toBe(trackIds.length);
  expect(result.meta.limitations.length).toBeGreaterThan(0);
  expect(result.meta.popularityFormula).toContain('log10');
}

describe('ranking logic (unit)', () => {
  const config = {
    level: 'underground' as const,
    weights: DEFAULT_RANKING_WEIGHTS,
    fanLogMax: 7,
    albumLogMax: 3,
    trackRankLogMax: 6,
    undergroundMax: 0.55,
    mainstreamMin: 0.65,
  };

  test('popularity index is log-scaled and null without signals', () => {
    expect(computePopularityIndex(null, null, config)).toBeNull();
    expect(computePopularityIndex(0, 0, config)).toBe(0);
    const small = computePopularityIndex(500, 5, config) as number;
    const large = computePopularityIndex(5_000_000, 100, config) as number;
    expect(small).toBeGreaterThan(0);
    expect(large).toBeGreaterThan(small);
    expect(large).toBeLessThanOrEqual(1);
  });

  test('popularityFit reflects the selected discovery level', () => {
    expect(computePopularityFit(0.9, 'mainstream')).toBeGreaterThan(computePopularityFit(0.2, 'mainstream'));
    expect(computePopularityFit(0.2, 'underground')).toBeGreaterThan(computePopularityFit(0.9, 'underground'));
    expect(computePopularityFit(0.5, 'balanced')).toBe(1);
    expect(computePopularityFit(0.9, 'balanced')).toBeLessThan(0.5);
  });

  test('genre similarity uses overlap against target genres and returns null without data', () => {
    expect(computeGenreSimilarity([85, 152], [85, 132])).toBe(0.5);
    expect(computeGenreSimilarity([85], [85])).toBe(1);
    expect(computeGenreSimilarity([], [85])).toBeNull();
  });

  test('underground and mainstream levels prefer opposite popularity bands', () => {
    const niche = scoreCandidate(
      { fanCount: 800, albumCount: 4, genreIds: [85], relatedness: 0.8 },
      [85],
      { ...config, level: 'underground' },
    );
    const famous = scoreCandidate(
      { fanCount: 4_000_000, albumCount: 80, genreIds: [85], relatedness: 0.8 },
      [85],
      { ...config, level: 'underground' },
    );
    expect(niche.score).toBeGreaterThan(famous.score);
    expect(niche.inLevelBand).toBe(true);
    expect(famous.inLevelBand).toBe(false);

    const mainstreamFamous = scoreCandidate(
      { fanCount: 4_000_000, albumCount: 80, genreIds: [85], relatedness: 0.8 },
      [85],
      { ...config, level: 'mainstream' },
    );
    expect(mainstreamFamous.score).toBeGreaterThan(famous.score);
    expect(mainstreamFamous.inLevelBand).toBe(true);
  });

  test('weights are configurable and missing signals redistribute weight', () => {
    const signals = { fanCount: 1000, albumCount: 10, genreIds: [85], relatedness: 0.2 };
    const genreHeavy = scoreCandidate(signals, [85], {
      ...config,
      weights: { genreSimilarity: 0.9, relatedness: 0.05, popularityFit: 0.05 },
    });
    const relatedHeavy = scoreCandidate(signals, [85], {
      ...config,
      weights: { genreSimilarity: 0.05, relatedness: 0.9, popularityFit: 0.05 },
    });
    expect(genreHeavy.score).toBeGreaterThan(relatedHeavy.score);

    const withoutGenres = scoreCandidate({ ...signals, genreIds: [] }, [85], config);
    expect(withoutGenres.breakdown.genreSimilarity).toBeNull();
    expect(withoutGenres.score).toBeGreaterThan(0);
  });

  test('track score combines artist score with Deezer track ranking', () => {
    const lowRank = scoreTrack(100, 0.8, config);
    const highRank = scoreTrack(5_000_000, 0.8, config);
    expect(lowRank).toBeGreaterThan(highRank);
  });
});

describe('request deduplication (unit)', () => {
  test('concurrent identical lookups share a single loader', async () => {
    const cache = new RequestCache(60_000);
    let calls = 0;
    const loader = async () => {
      calls += 1;
      return 'ok';
    };
    const [a, b] = await Promise.all([cache.get('k', loader), cache.get('k', loader)]);
    expect(a).toBe('ok');
    expect(b).toBe('ok');
    expect(calls).toBe(1);
    expect(cache.getStats()).toEqual({ hits: 1, misses: 1 });
  });

  test('failed lookups are not cached', async () => {
    const cache = new RequestCache(60_000);
    let calls = 0;
    const loader = async () => {
      calls += 1;
      if (calls === 1) throw new Error('transient');
      return 'recovered';
    };
    await expect(cache.get('k', loader)).rejects.toThrow('transient');
    await expect(cache.get('k', loader)).resolves.toBe('recovered');
    expect(calls).toBe(2);
  });
});

describe('artist-based discovery (recorded Deezer data)', () => {
  test('Guided by Voices: underground recommendations exclude seed, dedupe, and carry genre/track data', async () => {
    const result = await discovery.discoverByArtist({
      artistName: 'Guided by Voices',
      level: 'underground',
      limit: 5,
    });
    assertClean(result, { seedId: 5053 });
    expect(result.meta.targetGenres).toEqual([{ id: 85, name: 'Alternative' }]);
    expect(result.artists.filter((item) => item.genres.some((genre) => genre.id === 85)).length).toBeGreaterThanOrEqual(4);
    expect(result.meta.levelFilter).toMatchObject({ applied: 'underground-max', threshold: 0.55 });
    expect(result.artists.every((item) => (item.popularity.index as number) <= 0.55)).toBe(true);
    expect(result.artists[0].artist.name).toBe('Superchunk');
    expect(result.tracks.length).toBeGreaterThan(0);
  });

  test('Guided by Voices: underground vs mainstream prioritize different popularity bands', async () => {
    const underground = await discovery.discoverByArtist({
      artistId: 5053,
      level: 'underground',
      limit: 5,
    });
    const mainstream = await discovery.discoverByArtist({
      artistId: 5053,
      level: 'mainstream',
      limit: 5,
    });
    assertClean(underground, { seedId: 5053 });
    assertClean(mainstream, { seedId: 5053 });

    const avg = (list: DiscoveryResult['artists']) =>
      list.reduce((sum, item) => sum + (item.popularity.index as number), 0) / list.length;
    expect(avg(mainstream.artists)).toBeGreaterThan(avg(underground.artists));
    expect(mainstream.meta.levelFilter.applied).toBe('mainstream-min');
    expect(mainstream.meta.levelFilter.fallbackUsed).toBe(true);
    expect(mainstream.artists[0].artist.name).toBe('The Flaming Lips');
  });

  test('NewJeans: related artists and tracks are real, unique, and exclude NewJeans', async () => {
    const result = await discovery.discoverByArtist({
      artistId: 178008437,
      level: 'underground',
      limit: 5,
    });
    assertClean(result, { seedId: 178008437 });
    expect(result.seed.name).toBe('NewJeans');
    expect(result.meta.targetGenres.map((genre) => genre.name)).toContain('Asian Music');
    expect(result.meta.targetGenres.length).toBeGreaterThan(0);
    expect(result.artists[0].artist.name).toBe('KiiiKiii');
    expect(result.tracks.length).toBeGreaterThan(0);
    expect(result.tracks.every((item) => item.track.artist.id !== 178008437)).toBe(true);
  });

  test('artist discovery supports includeTracks=false and custom ranking weights', async () => {
    const result = await discovery.discoverByArtist({
      artistId: 5053,
      level: 'balanced',
      limit: 4,
      includeTracks: false,
      weights: { genreSimilarity: 0.8, relatedness: 0.1, popularityFit: 0.1 },
    });
    assertClean(result, { seedId: 5053 });
    expect(result.tracks).toEqual([]);
    expect(result.meta.rankingWeights).toEqual({ genreSimilarity: 0.8, relatedness: 0.1, popularityFit: 0.1 });
  });
});

describe('genre exploration (recorded Deezer data)', () => {
  test.each([
    { genreName: 'Alternative', genreId: 85, level: 'underground' as const },
    { genreId: 152, genreName: 'Rock', level: 'balanced' as const },
    { genreName: 'Electro', genreId: 106, level: 'mainstream' as const },
    { genreName: 'Jazz', genreId: 129, level: 'underground' as const },
  ])('$genreName ($level) returns verified genre artists', async ({ genreName, genreId, level }) => {
    const result = await discovery.discoverByGenre({ genreName, level, limit: 5 });
    assertClean(result, { seedId: genreId, targetGenreId: genreId });
    expect(result.seed).toEqual({ type: 'genre', id: genreId, name: genreName });
    expect(result.meta.targetGenres).toEqual([{ id: genreId, name: genreName }]);
    expect(result.meta.levelFilter.applied).toBe(
      level === 'balanced' ? 'none' : level === 'underground' ? 'underground-max' : 'mainstream-min',
    );
    expect(result.artists.every((item) => item.genres.some((genre) => genre.id === genreId))).toBe(true);
    expect(result.tracks.length).toBeGreaterThan(0);
  });

  test('genre lookup by id matches lookup by name', async () => {
    const byId = await discovery.discoverByGenre({ genreId: 85, level: 'underground', limit: 5, includeTracks: false });
    const byName = await discovery.discoverByGenre({ genreName: 'Alternative', level: 'underground', limit: 5, includeTracks: false });
    expect(byId.seed).toEqual(byName.seed);
    expect(byId.artists.map((item) => item.artist.id)).toEqual(byName.artists.map((item) => item.artist.id));
  });
});

describe('validation and error handling', () => {
  test('rejects invalid levels, limits, weights, and missing seeds', async () => {
    await expect(discovery.discoverByArtist({ artistId: 5053, level: 'unknown' as never })).rejects.toThrow(DiscoveryError);
    await expect(discovery.discoverByArtist({ artistId: 5053, limit: 0 })).rejects.toThrow(DiscoveryError);
    await expect(discovery.discoverByArtist({ artistId: 5053, weights: { popularityFit: 5 } })).rejects.toThrow(
      DiscoveryError,
    );
    await expect(discovery.discoverByArtist({})).rejects.toThrow('Provide either artistId or artistName');
    await expect(discovery.discoverByGenre({})).rejects.toThrow('Provide either genreId or genreName');
    await expect(discovery.discoverByGenre({ genreName: '   ' })).rejects.toThrow(DiscoveryError);
    await expect(discovery.discoverByGenre({ genreId: 9999 })).rejects.toThrow(DiscoveryError);
  });

  test('propagates Deezer NOT_FOUND for nonexistent artists', async () => {
    await expect(discovery.discoverByArtist({ artistId: 999999999999 })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      statusCode: 404,
    });
  });

  test('HTTP endpoints expose levels and validate query parameters without upstream calls', async () => {
    const server = createApp().listen(0);
    const port = (server.address() as AddressInfo).port;
    try {
      const levels = await fetch(`http://127.0.0.1:${port}/api/discovery/levels`);
      expect(levels.status).toBe(200);
      const body = await levels.json();
      expect(body.levels).toEqual(['mainstream', 'balanced', 'underground']);
      expect(body.limitations.length).toBeGreaterThan(0);

      for (const url of [
        '/api/discovery/artist/5053?level=invalid',
        '/api/discovery/artist',
        '/api/discovery/genre',
        '/api/discovery/genre?q=Rock&limit=-1',
        '/api/discovery/artist/5053?genreWeight=9',
        '/api/discovery/artist/5053?includeTracks=maybe',
      ]) {
        const res = await fetch(`http://127.0.0.1:${port}${url}`);
        expect(res.status).toBe(400);
        expect((await res.json()).error.code).toBe('INVALID_INPUT');
      }
    } finally {
      server.close();
    }
  });
});
