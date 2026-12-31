import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app';

/** Live checks against real optional provider APIs (npm run test:live). */
jest.setTimeout(180_000);

const server = createApp().listen(0);
const port = (server.address() as AddressInfo).port;
const BASE = `http://127.0.0.1:${port}`;

const RADIOHEAD_MBID = 'a74b1b7f-71a5-4011-9441-d0b5e4122711';

async function get(requestPath: string) {
  const response = await fetch(`${BASE}${requestPath}`);
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

async function post(requestPath: string, body: unknown) {
  const response = await fetch(`${BASE}${requestPath}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

afterAll(() => server.close());

describe('live optional provider endpoints', () => {
  it('reports real provider status, licensing, and limitations without requiring credentials', async () => {
    const { status, body } = await get('/api/external/status');
    expect(status).toBe(200);
    expect(body.providers.map((p: any) => p.provider)).toEqual(['musicbrainz', 'discogs', 'listenbrainz']);
    expect(body.providers[1].configured).toBe(false);
    expect(body.attribution.join(' ')).toContain('MusicBrainz');
    expect(body.limitations.join(' ')).toContain('identifiers');
  });

  it('returns real seed-artist LB radio similarities, separated from user history', async () => {
    const { status, body } = await get(`/api/external/radio/artist/${RADIOHEAD_MBID}?mode=medium&maxSimilarArtists=3&maxRecordingsPerArtist=1`);
    expect(status).toBe(200);
    expect(body.kind).toBe('listenbrainz-seed-artist-radio');
    expect(body.recommendations.length).toBeGreaterThan(0);
    expect(body.recommendations[0].artist.externalId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(body.sources.length).toBeGreaterThan(0);
  });

  it('returns real ListenBrainz user-history CF records with attribution', async () => {
    const { status, body } = await get('/api/external/recommendations/user/iliekcomputers?count=3');
    expect(status).toBe(200);
    expect(body.kind).toBe('listenbrainz-user-history-cf');
    expect(body.recordings.length).toBeGreaterThan(0);
    expect(body.recordings[0].title.length).toBeGreaterThan(0);
    expect(body.recordings[0].cfScore).toBeGreaterThan(0);
    expect(body.sources[0].provider).toBe('listenbrainz');
  });

  it('degrades gracefully if MusicBrainz is rate limited or unavailable', async () => {
    const { status, body } = await get(`/api/external/artist?mbid=${RADIOHEAD_MBID}`);
    expect([200, 404, 503]).toContain(status);
    if (status === 200) {
      expect(body.sources.some((s: any) => s.provider === 'musicbrainz')).toBe(true);
    } else {
      expect(body.error.code).toBeTruthy();
    }
  });
});

describe('live contrasting taste profiles with optional external enrichment', () => {
  const PROFILES = [
    { label: 'indie roots', artists: ['Guided by Voices', 'Pavement', 'The Velvet Underground'] },
    { label: 'hyperpop / alt-pop', artists: ['NewJeans', 'PinkPantheress', 'FKA twigs'] },
  ];

  for (const item of PROFILES) {
    it(`${item.label}: preserves real Deezer results and separates external provenance`, async () => {
      const { status, body } = await post('/api/taste/recommendations', {
        artists: item.artists,
        mode: 'deep-cuts',
        limit: 4,
        includeTracks: false,
        external: { enabled: true },
      });
      expect(status).toBe(200);
      expect(body.artists.length).toBeGreaterThan(0);
      expect(body.meta.external.enabled).toBe(true);
      expect(body.meta.external.providers).toHaveLength(3);
      for (const candidate of body.artists) {
        expect(candidate.artist.id).toBeGreaterThan(0);
        expect(typeof candidate.artist.name).toBe('string');
        if (candidate.external) {
          expect(candidate.external.rankingBonus).toBeGreaterThan(0);
          expect(candidate.external.rankingBonus).toBeLessThanOrEqual(0.15);
          expect(candidate.external.sources.length).toBeGreaterThan(0);
          expect(candidate.external.releaseEvidence.join(' ')).not.toMatch(/obscure|underground/i);
        }
      }
    });
  }

  it('keeps user-history CF separate from taste candidate scoring', async () => {
    const { status, body } = await post('/api/taste/recommendations', {
      artists: ['My Bloody Valentine', 'Slowdive', 'Cocteau Twins'],
      mode: 'adjacent',
      limit: 3,
      includeTracks: false,
      external: { enabled: true, listenbrainzUser: 'iliekcomputers' },
    });
    expect(status).toBe(200);
    expect(body.externalUserHistory.kind).toBe('listenbrainz-user-history-cf');
    expect(body.externalUserHistory.recordings.length).toBeGreaterThan(0);
    expect(body.meta.external.notes.join(' ')).toContain('returned separately');
    expect(body.artists.every((candidate: any) => !candidate.external?.reasons.some((r: string) => r.includes('user-history')))).toBe(true);
  });
});
