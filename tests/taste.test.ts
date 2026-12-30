import express from 'express';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { RequestCache } from '../src/discovery/request-cache';
import { errorHandler } from '../src/middleware/error.middleware';
import { createTasteRoutes } from '../src/routes/taste.routes';
import { TasteService } from '../src/services/taste.service';
import {
  DEFAULT_TASTE_WEIGHTS,
  TASTE_LIMITATIONS,
  TASTE_MODE_CONFIGS,
  computeConnectionStrength,
  computeObscurityFit,
  computeTasteSimilarity,
  profileMeanPopularity,
  scoreTasteCandidate,
  selectDiverseCandidates,
} from '../src/taste/taste-ranking';
import { summarizeProfile } from '../src/taste/taste-utils';
import { TasteProfileData, TasteRecommendationResult } from '../src/types/taste.types';
import { FixtureDeezerClient } from './helpers/deezer-client';

/**
 * Deterministic tests backed by genuine Deezer API responses captured in
 * tests/fixtures/deezer-recordings.json (same fixture as discovery tests).
 */
const fixturePath = path.join(__dirname, 'fixtures', 'deezer-recordings.json');
const fixture = new FixtureDeezerClient(fixturePath);

function service(): TasteService {
  return new TasteService({ deezer: fixture, cache: new RequestCache(60_000) });
}

const PROFILES = {
  indieRoots: ['Guided by Voices', 'Pavement', 'The Velvet Underground'],
  hyperpop: ['NewJeans', 'PinkPantheress', 'FKA twigs'],
  shoegaze: ['My Bloody Valentine', 'Slowdive', 'Cocteau Twins'],
};

function assertClean(result: TasteRecommendationResult, favoriteNames: string[]): void {
  const ids = result.artists.map((item) => item.artist.id);
  expect(ids.length).toBeGreaterThan(0);
  expect(new Set(ids).size).toBe(ids.length);
  for (const item of result.artists) {
    expect(item.score).toBeGreaterThanOrEqual(0);
    expect(item.score).toBeLessThanOrEqual(1);
    expect(item.reasons.length).toBeGreaterThan(0);
    expect(item.breakdown.diversityPenalty).not.toBeNull();
    expect(item.popularityIndex === null || (item.popularityIndex >= 0 && item.popularityIndex <= 1)).toBe(true);
  }
  const favoriteIds = result.profile.favoriteArtists.map((artist) => artist.id);
  for (const id of favoriteIds) expect(ids).not.toContain(id);
  for (const name of favoriteNames) {
    expect(result.profile.favoriteArtists.map((artist) => artist.name.toLowerCase())).toContain(name.toLowerCase());
  }
  expect(result.meta.limitations.slice(0, TASTE_LIMITATIONS.length)).toEqual(TASTE_LIMITATIONS);
  expect(result.meta.limitations.length).toBeGreaterThanOrEqual(TASTE_LIMITATIONS.length);
  const trackIds = result.tracks.map((item) => item.track.id);
  expect(new Set(trackIds).size).toBe(trackIds.length);
}

describe('taste ranking logic (unit)', () => {
  test('connection strength combines multiple favorites and respects discounts', () => {
    const connections = [
      { favoriteId: 1, favoriteName: 'A', strength: 0.8, rank: 1, hop: 1 as const },
      { favoriteId: 2, favoriteName: 'B', strength: 0.6, rank: 2, hop: 1 as const },
    ];
    const single = computeConnectionStrength(connections.slice(0, 1));
    const combined = computeConnectionStrength(connections) as number;
    expect(combined).toBeGreaterThan(single as number);
    expect(combined).toBeLessThanOrEqual(1);
    expect(computeConnectionStrength([])).toBeNull();
    expect(computeConnectionStrength(connections, new Set([1]))).toBeLessThan(combined);
  });

  test('obscurity fit targets profile visibility, mid, or low popularity per mode', () => {
    expect(computeObscurityFit(0.7, TASTE_MODE_CONFIGS.familiar, 0.7) as number).toBeGreaterThan(
      computeObscurityFit(0.1, TASTE_MODE_CONFIGS.familiar, 0.7) as number,
    );
    expect(computeObscurityFit(0.45, TASTE_MODE_CONFIGS.adjacent, 0.7)).toBe(1);
    expect(computeObscurityFit(0.1, TASTE_MODE_CONFIGS['deep-cuts'], 0.7) as number).toBeGreaterThan(
      computeObscurityFit(0.9, TASTE_MODE_CONFIGS['deep-cuts'], 0.7) as number,
    );
    expect(computeObscurityFit(null, TASTE_MODE_CONFIGS.familiar, 0.7)).toBeNull();
  });

  test('taste similarity uses real genre weights, release eras, attributes, and adjacent genres', () => {
    const profile: TasteProfileData = {
      artists: [],
      tracks: [],
      genres: [],
      genreWeights: { 85: 0.7, 152: 0.3 },
      genreNames: { 85: 'Alternative', 152: 'Rock' },
      adjacentGenres: [{ genre: { id: 85, name: 'Alternative' }, coOccurredWith: [{ id: 132, name: 'Pop' }] }],
      eraWeights: { 1990: 1 },
      attributes: { explicitRatio: 0, recordTypes: { album: 5 }, labels: ['4AD'] },
      feedback: { liked: [], disliked: [], known: [], boost: [], discountedSources: [] },
      limitations: [],
    };
    const strong = computeTasteSimilarity(
      { genreIds: [85, 152], eraWeights: { 1990: 1 }, attributes: profile.attributes },
      profile,
      TASTE_MODE_CONFIGS.familiar,
    ) as number;
    const weak = computeTasteSimilarity(
      { genreIds: [116], eraWeights: { 2020: 1 }, attributes: { explicitRatio: 1, recordTypes: {}, labels: [] } },
      profile,
      TASTE_MODE_CONFIGS.familiar,
    ) as number;
    expect(strong).toBeGreaterThan(weak);
    const adjacentScore = computeTasteSimilarity(
      { genreIds: [132], eraWeights: {}, attributes: { explicitRatio: null, recordTypes: {}, labels: [] } },
      profile,
      TASTE_MODE_CONFIGS.adjacent,
    );
    expect(adjacentScore).not.toBeNull();
    expect(computeTasteSimilarity(
      { genreIds: [], eraWeights: {}, attributes: { explicitRatio: null, recordTypes: {}, labels: [] } },
      profile,
      TASTE_MODE_CONFIGS.familiar,
    )).toBe(0);
  });

  test('MMR selection penalizes redundancy and deep-cuts enforces its popularity gate', () => {
    const profile: TasteProfileData = {
      artists: [], tracks: [], genres: [],
      genreWeights: { 85: 1 }, genreNames: { 85: 'Alternative' }, adjacentGenres: [],
      eraWeights: { 1990: 1 },
      attributes: { explicitRatio: 0, recordTypes: { album: 2 }, labels: [] },
      feedback: { liked: [], disliked: [], known: [], boost: [], discountedSources: [] },
      limitations: [],
    };
    const artist = (id: number, fan: number) => ({
      id, name: `Artist ${id}`, link: '', picture: '', picture_small: '', picture_medium: '',
      picture_big: '', picture_xl: '', nb_album: 5, nb_fan: fan, radio: false, tracklist: '', type: 'artist' as const,
    });
    const inputs = [100, 500, 2000, 10000].map((fan, index) => ({
      artist: artist(index + 1, fan),
      genres: [{ id: 85, name: 'Alternative' }],
      eraWeights: { 1990: 1 },
      attributes: profile.attributes,
      popularityIndex: fan / 100000,
      connections: [{ favoriteId: 99, favoriteName: 'Favorite', strength: 0.5, rank: 1, hop: 1 as const }],
      adjacentGenres: [],
      sourceKinds: ['related-hop-1'],
    }));
    const scored = inputs.map((input) =>
      scoreTasteCandidate(input, profile, TASTE_MODE_CONFIGS.familiar, DEFAULT_TASTE_WEIGHTS, 0.7),
    );
    const familiar = selectDiverseCandidates(scored, 4, TASTE_MODE_CONFIGS.familiar, DEFAULT_TASTE_WEIGHTS, profile);
    expect(familiar.selected.length).toBe(4);
    expect(familiar.selected[0].breakdown.diversityPenalty).toBe(0);
    expect(familiar.selected[1].breakdown.diversityPenalty).toBeGreaterThan(0);

    const deepCuts = selectDiverseCandidates(scored, 4, TASTE_MODE_CONFIGS['deep-cuts'], TASTE_MODE_CONFIGS['deep-cuts'].weights, profile);
    expect(deepCuts.selected.every((item) => (item.popularityIndex ?? 1) <= 0.66)).toBe(true);
  });
});

describe('taste profile construction', () => {
  test('extracts genres, eras, attributes, related artists, and track metadata from Deezer', async () => {
    const result = await service().recommend({
      artists: PROFILES.indieRoots,
      genres: ['Alternative'],
      tracks: [{ title: 'Harness Your Hopes', artist: 'Pavement' }],
      mode: 'familiar',
      limit: 6,
      includeTracks: true,
    });
    const profile = result.profile;
    expect(profile.favoriteArtists).toHaveLength(3);
    expect(profile.favoriteTracks).toHaveLength(1);
    expect(profile.favoriteGenres).toEqual([{ id: 85, name: 'Alternative' }]);
    expect(Number(profile.genreWeights['85'])).toBeGreaterThan(0);
    expect(Object.keys(profile.eraWeights).length).toBeGreaterThan(0);
    expect(profile.favoriteArtists[0].genres.length).toBeGreaterThan(0);
    expect(profile.favoriteTracks[0].genres.length).toBeGreaterThan(0);
    expect(profile.attributes.recordTypes).toHaveProperty('album');
    expect(result.meta.candidateCount).toBeGreaterThan(0);
    expect(profileMeanPopularity({
      artists: [], tracks: [], genres: [], genreWeights: {}, genreNames: {}, adjacentGenres: [],
      eraWeights: {}, attributes: profile.attributes,
      feedback: { liked: [], disliked: [], known: [], boost: [], discountedSources: [] },
      limitations: [],
    })).toBeNull();
  });

  test('rejects empty taste inputs and unknown modes/weights', async () => {
    const taste = service();
    await expect(taste.createProfile({})).rejects.toMatchObject({ code: 'INVALID_INPUT', statusCode: 400 });
    await expect(taste.recommend({ artists: PROFILES.indieRoots, mode: 'unknown' as never }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT', statusCode: 400 });
    await expect(taste.recommend({ artists: PROFILES.indieRoots, weights: { tasteSimilarity: -1 } }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT', statusCode: 400 });
    expect(() => taste.getProfile('nonexistent')).toThrow(/not found in memory/);
  });
});

describe('contrasting taste profiles', () => {
  const taste = service();

  test.each([
    { label: 'indie roots', artists: PROFILES.indieRoots, expectName: 'Lou Reed' },
    { label: 'hyperpop / alt-pop', artists: PROFILES.hyperpop, expectName: 'Charli xcx' },
    { label: 'shoegaze / dream pop', artists: PROFILES.shoegaze, expectName: 'Cranes' },
  ])('$label produces distinct familiar recommendations', async ({ artists, expectName }) => {
    const result = await taste.recommend({ artists, mode: 'familiar', limit: 8, includeTracks: true });
    assertClean(result, artists);
    expect(result.artists.slice(0, 5).map((item) => item.artist.name)).toContain(expectName);
    expect(result.tracks.length).toBeGreaterThan(0);
    expect(result.artists.some((item) => item.connections.length >= 2)).toBe(true);
    expect(result.artists.some((item) => item.sourceKinds.includes('related-hop-2') || item.sourceKinds.includes('radio') || item.sourceKinds.some((k) => k.startsWith('genre:')))).toBe(true);
  });

  test('different profiles share few recommendations', async () => {
    const results = await Promise.all(
      Object.values(PROFILES).map((artists) => taste.recommend({ artists, mode: 'familiar', limit: 8, includeTracks: false })),
    );
    const sets = results.map((result) => new Set(result.artists.map((item) => item.artist.id)));
    const overlap01 = [...sets[0]].filter((id) => sets[1].has(id)).length;
    const overlap02 = [...sets[0]].filter((id) => sets[2].has(id)).length;
    const overlap12 = [...sets[1]].filter((id) => sets[2].has(id)).length;
    expect(overlap01).toBeLessThanOrEqual(1);
    expect(overlap02).toBeLessThanOrEqual(2);
    expect(overlap12).toBeLessThanOrEqual(1);
  });

  test.each(Object.entries(PROFILES))('modes produce different rankings for %s', async (_label: string, artists: string[]) => {
    const [familiar, adjacent, deepCuts] = await Promise.all(
      (['familiar', 'adjacent', 'deep-cuts'] as const).map((mode) =>
        taste.recommend({ artists, mode, limit: 6, includeTracks: false }),
      ),
    );
    assertClean(familiar, artists);
    assertClean(adjacent, artists);
    assertClean(deepCuts, artists);
    expect(familiar.artists.map((a) => a.artist.id)).not.toEqual(adjacent.artists.map((a) => a.artist.id));
    expect(deepCuts.meta.config.maxPopularityIndex).toBeLessThan(1);
    expect(deepCuts.artists.every((item) => (item.popularityIndex ?? 1) <= 0.66)).toBe(true);
    expect(adjacent.meta.config.preferAdjacentGenres).toBe(true);
  });
});

describe('feedback handling (in-memory only)', () => {
  test('already_know, dislike, and more_like_this update recommendations and profile state', async () => {
    const taste = service();
    const { profileId } = await taste.createProfile({ artists: PROFILES.indieRoots });
    const before = await taste.recommend({ profileId, mode: 'familiar', limit: 6, includeTracks: false });
    const known = before.artists[0];
    await taste.applyFeedback(profileId, { type: 'already_know', artistId: known.artist.id });
    const afterKnow = await taste.recommend({ profileId, mode: 'familiar', limit: 6, includeTracks: false });
    expect(afterKnow.artists.map((a) => a.artist.id)).not.toContain(known.artist.id);
    expect(afterKnow.profile.feedback.known).toContain(known.artist.id);

    const disliked = afterKnow.artists[0];
    await taste.applyFeedback(profileId, { type: 'dislike', artistId: disliked.artist.id });
    const afterDislike = await taste.recommend({ profileId, mode: 'familiar', limit: 6, includeTracks: false });
    expect(afterDislike.artists.map((a) => a.artist.id)).not.toContain(disliked.artist.id);
    expect(afterDislike.profile.feedback.discountedSources).toContain(disliked.artist.id);

    const boosted = afterDislike.artists[0];
    await taste.applyFeedback(profileId, { type: 'more_like_this', artistId: boosted.artist.id });
    const afterBoost = await taste.recommend({ profileId, mode: 'familiar', limit: 6, includeTracks: false });
    expect(afterBoost.profile.favoriteArtists.map((a) => a.id)).toContain(boosted.artist.id);
    expect(afterBoost.profile.feedback.boost).toContain(boosted.artist.id);
  });
});

describe('taste HTTP endpoints (fixture-backed)', () => {
  let server: ReturnType<ReturnType<typeof express>['listen']>;
  let baseUrl: string;

  beforeAll(async () => {
    const app = express();
    app.use(express.json({ limit: '64kb' }));
    app.use('/api/taste', createTasteRoutes(service()));
    app.use(errorHandler);
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function request(method: string, pathname: string, body?: unknown) {
    const response = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, json: (await response.json()) as Record<string, any> };
  }

  test('GET /modes documents modes, formula, and limitations', async () => {
    const { status, json } = await request('GET', '/api/taste/modes');
    expect(status).toBe(200);
    expect(Object.keys(json.modes)).toEqual(['familiar', 'adjacent', 'deep-cuts']);
    expect(json.formula).toContain('diversity');
    expect(json.limitations.length).toBeGreaterThan(0);
  });

  test('profile lifecycle, feedback, and recommendations work over HTTP', async () => {
    const created = await request('POST', '/api/taste/profile', { artists: PROFILES.indieRoots });
    expect(created.status).toBe(201);
    const profileId = created.json.profileId as string;
    expect(profileId).toBeTruthy();

    const fetched = await request('GET', `/api/taste/profile/${profileId}`);
    expect(fetched.status).toBe(200);
    expect(fetched.json.profile.favoriteArtists).toHaveLength(3);

    const recs = await request('POST', '/api/taste/recommendations', {
      profileId, mode: 'deep-cuts', limit: 5, includeTracks: false,
    });
    expect(recs.status).toBe(200);
    expect(recs.json.mode).toBe('deep-cuts');
    expect(recs.json.artists.length).toBeGreaterThan(0);

    const feedback = await request('POST', `/api/taste/profile/${profileId}/feedback`, {
      type: 'already_know', artistId: recs.json.artists[0].artist.id,
    });
    expect(feedback.status).toBe(200);
    expect(feedback.json.applied).toEqual(['already_know']);

    const viaGet = await request('GET', `/api/taste/recommendations?profileId=${profileId}&mode=adjacent&limit=3&includeTracks=false`);
    expect(viaGet.status).toBe(200);
    expect(viaGet.json.artists.length).toBeGreaterThan(0);
  });

  test('invalid inputs and unknown profiles return structured errors', async () => {
    expect((await request('POST', '/api/taste/recommendations', {})).status).toBe(400);
    expect((await request('POST', '/api/taste/recommendations', { artists: PROFILES.indieRoots, mode: 'bogus' })).status).toBe(400);
    expect((await request('POST', '/api/taste/profile', { artists: PROFILES.indieRoots, feedback: [{ type: 'like' }] })).status).toBe(400);
    const missing = await request('GET', '/api/taste/profile/does-not-exist');
    expect(missing.status).toBe(404);
    expect(missing.json.error.code).toBe('NOT_FOUND');
    expect((await request('GET', '/api/taste/recommendations?limit=abc')).status).toBe(400);
  });
});
