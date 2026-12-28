import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from '../src/app';
import { DeezerAlbum, DeezerArtist, DeezerCollection } from '../src/types/deezer.types';

jest.setTimeout(15000);

const GUIDED_BY_VOICES_ID = 5053;
const NONEXISTENT_ARTIST_ID = 999999999999;

let server: Server;
let baseUrl: string;

interface ApiErrorBody {
  error: { code: string; message: string };
}

async function getJson<T>(path: string): Promise<{ status: number; body: T }> {
  const response = await fetch(`${baseUrl}${path}`, {
    headers: { Accept: 'application/json' },
  });
  const body = (await response.json()) as T;
  return { status: response.status, body };
}

function logRaw(label: string, body: unknown): void {
  console.log(`\n--- RAW RESULT: ${label} ---\n${JSON.stringify(body, null, 2)}`);
}

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
});

describe('Deezer API integration', () => {
  test('searching for Guided by Voices', async () => {
    const { status, body } = await getJson<DeezerCollection<DeezerArtist>>(
      '/api/deezer/search/artists?q=Guided%20by%20Voices&limit=3',
    );
    logRaw('Search artists: Guided by Voices', body);

    expect(status).toBe(200);
    expect(Array.isArray(body.data)).toBe(true);
    expect(body.data.length).toBeGreaterThan(0);
    expect(body.total).toBeGreaterThan(0);
    expect(body.data.some((artist) => artist.name.toLowerCase() === 'guided by voices')).toBe(true);
  });

  test('searching for NewJeans', async () => {
    const { status, body } = await getJson<DeezerCollection<DeezerArtist>>(
      '/api/deezer/search/artists?q=NewJeans&limit=3',
    );
    logRaw('Search artists: NewJeans', body);

    expect(status).toBe(200);
    expect(Array.isArray(body.data)).toBe(true);
    expect(body.data.length).toBeGreaterThan(0);
    expect(body.total).toBeGreaterThan(0);
    expect(body.data.some((artist) => artist.name.toLowerCase() === 'newjeans')).toBe(true);
  });

  test('retrieving an artist\'s albums', async () => {
    const { status, body } = await getJson<DeezerCollection<DeezerAlbum>>(
      `/api/deezer/artists/${GUIDED_BY_VOICES_ID}/albums?limit=3`,
    );
    logRaw(`Artist albums: ${GUIDED_BY_VOICES_ID}`, body);

    expect(status).toBe(200);
    expect(Array.isArray(body.data)).toBe(true);
    expect(body.data.length).toBeGreaterThan(0);
    expect(body.data.every((album) => typeof album.id === 'number' && typeof album.title === 'string')).toBe(true);
  });

  test('retrieving artist details', async () => {
    const { status, body } = await getJson<DeezerArtist>(`/api/deezer/artists/${GUIDED_BY_VOICES_ID}`);
    logRaw(`Artist details: ${GUIDED_BY_VOICES_ID}`, body);

    expect(status).toBe(200);
    expect(body.id).toBe(GUIDED_BY_VOICES_ID);
    expect(body.name).toBe('Guided by Voices');
    expect(body.type).toBe('artist');
  });

  test('handling nonexistent artists', async () => {
    const { status, body } = await getJson<ApiErrorBody>(`/api/deezer/artists/${NONEXISTENT_ARTIST_ID}`);
    logRaw(`Nonexistent artist: ${NONEXISTENT_ARTIST_ID}`, body);

    expect(status).toBe(404);
    expect(body.error.code).toBe('NOT_FOUND');
    expect(body.error.message).toBe('no data');
  });
});
