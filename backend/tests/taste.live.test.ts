import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app';

/** Live end-to-end checks against the public Deezer API (npm run test:live). */
jest.setTimeout(180_000);

const server = createApp().listen(0);
const port = (server.address() as AddressInfo).port;

async function post(path: string, body: unknown) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

afterAll(() => {
  server.close();
});

const PROFILES = [
  { label: 'indie roots', artists: ['Guided by Voices', 'Pavement', 'The Velvet Underground'], expectTop: 'Lou Reed' },
  { label: 'hyperpop / alt-pop', artists: ['NewJeans', 'PinkPantheress', 'FKA twigs'], expectTop: 'Charli xcx' },
  { label: 'shoegaze / dream pop', artists: ['My Bloody Valentine', 'Slowdive', 'Cocteau Twins'], expectTop: 'Cranes' },
];

const MODES = ['familiar', 'adjacent', 'deep-cuts'] as const;

describe('live taste-based recommendations', () => {
  const created: Array<{ label: string; profileId: string; favoriteIds: number[] }> = [];
  const topSets: Record<string, Set<number>> = {};

  test.each(PROFILES)('builds a profile and recommends in all modes for $label', async ({ label, artists, expectTop }) => {
    const createdProfile = await post('/api/taste/profile', { artists });
    console.log(`--- LIVE: Profile ${label} ---\n` + JSON.stringify({
      status: createdProfile.status,
      profileId: createdProfile.body.profileId,
      favoriteArtists: createdProfile.body.profile?.favoriteArtists?.map((a: any) => ({
        id: a.id, name: a.name, genres: a.genres.map((g: any) => g.name),
      })),
      genreWeights: createdProfile.body.profile?.genreWeights,
      eraWeights: createdProfile.body.profile?.eraWeights,
      attributes: createdProfile.body.profile?.attributes,
      adjacentGenres: createdProfile.body.profile?.adjacentGenres,
    }, null, 2));
    expect(createdProfile.status).toBe(201);
    expect(createdProfile.body.profile.favoriteArtists.length).toBeGreaterThanOrEqual(2);
    expect(Object.keys(createdProfile.body.profile.genreWeights).length).toBeGreaterThan(0);
    const profileId = createdProfile.body.profileId as string;
    const favoriteIds = createdProfile.body.profile.favoriteArtists.map((a: any) => a.id) as number[];
    created.push({ label, profileId, favoriteIds });

    for (const mode of MODES) {
      const { status, body } = await post('/api/taste/recommendations', {
        profileId, mode, limit: 6, includeTracks: true,
      });
      console.log(`--- LIVE: ${label} (${mode}) ---\n` + JSON.stringify({
        status,
        mode: body.mode,
        fallbackUsed: body.meta?.fallbackUsed,
        candidateCount: body.meta?.candidateCount,
        artists: body.artists?.map((a: any) => ({
          name: a.artist.name,
          id: a.artist.id,
          score: a.score,
          fans: a.artist.nb_fan,
          index: a.popularityIndex,
          connections: a.connections.length,
          kinds: a.sourceKinds,
          genres: a.genres.map((g: any) => g.name),
          breakdown: a.breakdown,
        })),
        tracks: body.tracks?.map((t: any) => `${t.track.title} [${t.track.artist.name}]`),
        cache: body.meta?.cache,
      }, null, 2));
      expect(status).toBe(200);
      expect(body.mode).toBe(mode);
      expect(body.artists.length).toBeGreaterThan(0);
      const ids = body.artists.map((a: any) => a.artist.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of favoriteIds) expect(ids).not.toContain(id);
      expect(body.meta.limitations.length).toBeGreaterThan(0);
      if (mode === 'familiar') {
        topSets[label] = new Set(ids);
        expect(body.artists.slice(0, 5).map((a: any) => a.artist.name)).toContain(expectTop);
      }
      if (mode === 'deep-cuts') {
        expect(body.artists.every((a: any) => (a.popularityIndex ?? 1) <= 0.66)).toBe(true);
      }
    }
  });

  test('contrasting profiles return meaningfully different artists', () => {
    const [roots, hyperpop, shoegaze] = Object.values(topSets);
    expect([...roots].filter((id) => hyperpop.has(id)).length).toBeLessThanOrEqual(1);
    expect([...roots].filter((id) => shoegaze.has(id)).length).toBeLessThanOrEqual(2);
    expect([...hyperpop].filter((id) => shoegaze.has(id)).length).toBeLessThanOrEqual(1);
  });

  test('feedback changes recommendations without a database', async () => {
    const profileId = created[0].profileId;
    const before = await post('/api/taste/recommendations', {
      profileId, mode: 'familiar', limit: 5, includeTracks: false,
    });
    const target = before.body.artists[0];
    const feedback = await post(`/api/taste/profile/${profileId}/feedback`, {
      type: 'already_know', artistId: target.artist.id,
    });
    expect(feedback.status).toBe(200);
    expect(feedback.body.profile.feedback.known).toContain(target.artist.id);
    const after = await post('/api/taste/recommendations', {
      profileId, mode: 'familiar', limit: 5, includeTracks: false,
    });
    expect(after.body.artists.map((a: any) => a.artist.id)).not.toContain(target.artist.id);
  });

  test('error responses', async () => {
    expect((await post('/api/taste/recommendations', {})).status).toBe(400);
    expect((await post('/api/taste/recommendations', { artists: PROFILES[0].artists, mode: 'invalid' })).status).toBe(400);
  });
});
