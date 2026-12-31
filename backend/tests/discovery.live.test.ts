import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app';

/** Live end-to-end checks against the public Deezer API (npm run test:live). */
jest.setTimeout(120_000);

const server = createApp().listen(0);
const port = (server.address() as AddressInfo).port;

async function get(path: string) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`);
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

afterAll(() => {
  server.close();
});

describe('live discovery endpoints', () => {
  test('Guided by Voices (underground)', async () => {
    const { status, body } = await get('/api/discovery/artist?q=Guided%20by%20Voices&level=underground&limit=5');
    console.log('--- LIVE: Guided by Voices (underground) ---\n' + JSON.stringify({
      status,
      seed: body.seed,
      artists: body.artists?.map((a: any) => ({
        name: a.artist.name,
        id: a.artist.id,
        score: a.score,
        fans: a.popularity.fanCount,
        index: a.popularity.index,
        genres: a.genres.map((g: any) => g.name),
      })),
      tracks: body.tracks?.map((t: any) => `${t.track.title} [${t.track.artist.name}]`),
      levelFilter: body.meta?.levelFilter,
      cache: body.meta?.cache,
    }, null, 2));
    expect(status).toBe(200);
    expect(body.seed).toEqual({ type: 'artist', id: 5053, name: 'Guided by Voices' });
    expect(body.artists.length).toBeGreaterThan(0);
    expect(body.artists.map((a: any) => a.artist.id)).not.toContain(5053);
    expect(new Set(body.artists.map((a: any) => a.artist.id)).size).toBe(body.artists.length);
    expect(body.meta.levelFilter.applied).toBe('underground-max');
  });

  test('NewJeans (underground)', async () => {
    const { status, body } = await get('/api/discovery/artist/178008437?level=underground&limit=5');
    console.log('--- LIVE: NewJeans (underground) ---\n' + JSON.stringify({
      status,
      seed: body.seed,
      artists: body.artists?.map((a: any) => ({
        name: a.artist.name,
        id: a.artist.id,
        score: a.score,
        fans: a.popularity.fanCount,
        index: a.popularity.index,
        genres: a.genres.map((g: any) => g.name),
      })),
      tracks: body.tracks?.map((t: any) => `${t.track.title} [${t.track.artist.name}]`),
      levelFilter: body.meta?.levelFilter,
      cache: body.meta?.cache,
    }, null, 2));
    expect(status).toBe(200);
    expect(body.seed).toEqual({ type: 'artist', id: 178008437, name: 'NewJeans' });
    expect(body.artists.map((a: any) => a.artist.id)).not.toContain(178008437);
    expect(new Set(body.artists.map((a: any) => a.artist.id)).size).toBe(body.artists.length);
  });

  test.each([
    { label: 'Alternative', path: 'q=Alternative', level: 'underground', genreId: 85 },
    { label: 'Rock (id 152)', path: '152', level: 'balanced', genreId: 152 },
    { label: 'Electro', path: 'q=Electro', level: 'mainstream', genreId: 106 },
    { label: 'Jazz', path: 'q=Jazz', level: 'underground', genreId: 129 },
  ])('genre $label ($level)', async ({ label, path, level, genreId }) => {
    const url = path.startsWith('q=')
      ? `/api/discovery/genre?${path}&level=${level}&limit=5`
      : `/api/discovery/genre/${path}?level=${level}&limit=5`;
    const { status, body } = await get(url);
    console.log(`--- LIVE: Genre ${label} (${level}) ---\n` + JSON.stringify({
      status,
      seed: body.seed,
      artists: body.artists?.map((a: any) => ({
        name: a.artist.name,
        score: a.score,
        fans: a.popularity.fanCount,
        index: a.popularity.index,
        genres: a.genres.map((g: any) => g.name),
      })),
      tracks: body.tracks?.map((t: any) => `${t.track.title} [${t.track.artist.name}]`),
      fallbackUsed: body.meta?.levelFilter?.fallbackUsed,
      cache: body.meta?.cache,
    }, null, 2));
    expect(status).toBe(200);
    expect(body.seed.id).toBe(genreId);
    expect(new Set(body.artists.map((a: any) => a.artist.id)).size).toBe(body.artists.length);
    expect(body.artists.every((a: any) => a.genres.some((g: any) => g.id === genreId))).toBe(true);
  });

  test('error responses', async () => {
    const missing = await get('/api/discovery/artist/999999999999');
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('NOT_FOUND');

    const badGenre = await get('/api/discovery/genre/9999');
    expect(badGenre.status).toBe(404);

    const badLevel = await get('/api/discovery/artist/5053?level=invalid');
    expect(badLevel.status).toBe(400);
    expect(badLevel.body.error.code).toBe('INVALID_INPUT');
  });
});
