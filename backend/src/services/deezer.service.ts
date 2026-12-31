import {
  DeezerAlbum,
  DeezerAlbumDetail,
  DeezerArtist,
  DeezerChartArtist,
  DeezerCollection,
  DeezerGenre,
  DeezerSearchOptions,
  DeezerTrack,
  DeezerTrackDetail,
} from '../types/deezer.types';

export type DeezerErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'TIMEOUT'
  | 'RATE_LIMITED'
  | 'UPSTREAM_ERROR'
  | 'UNAVAILABLE_ENDPOINT'
  | 'INVALID_RESPONSE';

export class DeezerServiceError extends Error {
  constructor(
    message: string,
    public readonly code: DeezerErrorCode,
    public readonly statusCode: number,
    public readonly upstreamStatus?: number,
  ) {
    super(message);
    this.name = 'DeezerServiceError';
  }
}

export interface DeezerServiceOptions {
  baseUrl?: string;
  timeoutMs?: number;
  maxConcurrentRequests?: number;
  minRequestIntervalMs?: number;
}

const DEFAULT_BASE_URL = 'https://api.deezer.com';
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_MAX_CONCURRENT = 4;
const DEFAULT_MIN_INTERVAL_MS = 120;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_QUERY_LENGTH = 200;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isArtist(value: unknown): value is DeezerArtist {
  return (
    isRecord(value) &&
    typeof value.id === 'number' &&
    typeof value.name === 'string' &&
    typeof value.link === 'string'
  );
}

function isAlbum(value: unknown): value is DeezerAlbum {
  return (
    isRecord(value) &&
    typeof value.id === 'number' &&
    typeof value.title === 'string' &&
    typeof value.link === 'string'
  );
}

function isAlbumDetail(value: unknown): value is DeezerAlbumDetail {
  return isAlbum(value) && isRecord(value.artist) && typeof value.artist.id === 'number';
}

function isTrackDetail(value: unknown): value is DeezerTrackDetail {
  return isTrack(value) && isRecord(value.album) && typeof value.album.id === 'number';
}

function isGenre(value: unknown): value is DeezerGenre {
  return isRecord(value) && typeof value.id === 'number' && typeof value.name === 'string';
}

function isChartArtist(value: unknown): value is DeezerChartArtist {
  return isRecord(value) && typeof value.id === 'number' && typeof value.name === 'string';
}

function isTrack(value: unknown): value is DeezerTrack {
  return (
    isRecord(value) &&
    typeof value.id === 'number' &&
    typeof value.title === 'string' &&
    typeof value.link === 'string' &&
    isRecord(value.artist) &&
    typeof value.artist.id === 'number' &&
    typeof value.artist.name === 'string'
  );
}

export class DeezerService {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxConcurrentRequests: number;
  private readonly minRequestIntervalMs: number;
  private activeRequests = 0;
  private lastRequestStart = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(options: DeezerServiceOptions = {}) {
    this.baseUrl = options.baseUrl ?? process.env.DEEZER_API_BASE_URL ?? DEFAULT_BASE_URL;
    this.timeoutMs = options.timeoutMs ?? parsePositiveInt(process.env.DEEZER_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);
    this.maxConcurrentRequests =
      options.maxConcurrentRequests ?? parsePositiveInt(process.env.DEEZER_MAX_CONCURRENT, DEFAULT_MAX_CONCURRENT);
    this.minRequestIntervalMs =
      options.minRequestIntervalMs ?? parseNonNegativeInt(process.env.DEEZER_MIN_INTERVAL_MS, DEFAULT_MIN_INTERVAL_MS);
  }

  async searchArtists(query: string, options?: DeezerSearchOptions): Promise<DeezerCollection<DeezerArtist>> {
    const params = this.buildSearchParams(query, options);
    return this.request(`search/artist?${params.toString()}`, (payload) =>
      this.parseCollection(payload, isArtist, 'artist search'),
    );
  }

  async searchTracks(query: string, options?: DeezerSearchOptions): Promise<DeezerCollection<DeezerTrack>> {
    const params = this.buildSearchParams(query, options);
    return this.request(`search/track?${params.toString()}`, (payload) =>
      this.parseCollection(payload, isTrack, 'track search'),
    );
  }

  async searchAlbums(query: string, options?: DeezerSearchOptions): Promise<DeezerCollection<DeezerAlbum>> {
    const params = this.buildSearchParams(query, options);
    return this.request(`search/album?${params.toString()}`, (payload) =>
      this.parseCollection(payload, isAlbum, 'album search'),
    );
  }

  async getArtist(id: string | number): Promise<DeezerArtist> {
    const artistId = this.parseArtistId(id);
    return this.request(`artist/${artistId}`, (payload) => {
      if (!isArtist(payload)) {
        throw new DeezerServiceError('Deezer API returned an invalid artist response', 'INVALID_RESPONSE', 502);
      }
      return payload;
    });
  }

  async getArtistDiscography(
    id: string | number,
    options?: DeezerSearchOptions,
  ): Promise<DeezerCollection<DeezerAlbum>> {
    const artistId = this.parseArtistId(id);
    const params = this.buildPagingParams(options);
    return this.request(`artist/${artistId}/albums?${params.toString()}`, (payload) =>
      this.parseCollection(payload, isAlbum, 'artist discography'),
    );
  }

  async getAlbum(id: string | number): Promise<DeezerAlbumDetail> {
    const albumId = this.parsePositiveId(id, 'Album id');
    return this.request(`album/${albumId}`, (payload) => {
      if (!isAlbumDetail(payload)) {
        throw new DeezerServiceError('Deezer API returned an invalid album response', 'INVALID_RESPONSE', 502);
      }
      return payload;
    });
  }

  async getTrack(id: string | number): Promise<DeezerTrackDetail> {
    const trackId = this.parsePositiveId(id, 'Track id');
    return this.request(`track/${trackId}`, (payload) => {
      if (!isTrackDetail(payload)) {
        throw new DeezerServiceError('Deezer API returned an invalid track response', 'INVALID_RESPONSE', 502);
      }
      return payload;
    });
  }

  async getArtistRadio(
    id: string | number,
    options?: DeezerSearchOptions,
  ): Promise<DeezerCollection<DeezerTrack>> {
    const artistId = this.parseArtistId(id);
    const params = this.buildPagingParams(options);
    return this.request(`artist/${artistId}/radio?${params.toString()}`, (payload) =>
      this.parseCollection(payload, isTrack, 'artist radio'),
    );
  }

  async getGenres(): Promise<DeezerCollection<DeezerGenre>> {
    return this.request('genre', (payload) => this.parseCollection(payload, isGenre, 'genre list'));
  }

  async getGenreArtists(
    id: string | number,
    options?: DeezerSearchOptions,
  ): Promise<DeezerCollection<DeezerChartArtist>> {
    const genreId = this.parseGenreId(id);
    const params = this.buildPagingParams(options);
    return this.request(`genre/${genreId}/artists?${params.toString()}`, (payload) =>
      this.parseCollection(payload, isChartArtist, 'genre artists'),
    );
  }

  async getArtistRelated(
    id: string | number,
    options?: DeezerSearchOptions,
  ): Promise<DeezerCollection<DeezerArtist>> {
    const artistId = this.parseArtistId(id);
    const params = this.buildPagingParams(options);
    return this.request(`artist/${artistId}/related?${params.toString()}`, (payload) =>
      this.parseCollection(payload, isArtist, 'related artists'),
    );
  }

  async getArtistTopTracks(
    id: string | number,
    options?: DeezerSearchOptions,
  ): Promise<DeezerCollection<DeezerTrack>> {
    const artistId = this.parseArtistId(id);
    const params = this.buildPagingParams(options);
    return this.request(`artist/${artistId}/top?${params.toString()}`, (payload) =>
      this.parseCollection(payload, isTrack, 'artist top tracks'),
    );
  }

  private buildSearchParams(query: string, options?: DeezerSearchOptions): URLSearchParams {
    const trimmed = typeof query === 'string' ? query.trim() : '';
    if (!trimmed) {
      throw new DeezerServiceError('Search query is required', 'INVALID_INPUT', 400);
    }
    if (trimmed.length > MAX_QUERY_LENGTH) {
      throw new DeezerServiceError(`Search query must be ${MAX_QUERY_LENGTH} characters or fewer`, 'INVALID_INPUT', 400);
    }

    const params = this.buildPagingParams(options);
    params.set('q', trimmed);
    return params;
  }

  private buildPagingParams(options?: DeezerSearchOptions): URLSearchParams {
    const limit = options?.limit ?? DEFAULT_LIMIT;
    const offset = options?.offset ?? 0;

    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      throw new DeezerServiceError(`limit must be an integer between 1 and ${MAX_LIMIT}`, 'INVALID_INPUT', 400);
    }
    if (!Number.isInteger(offset) || offset < 0) {
      throw new DeezerServiceError('offset must be a non-negative integer', 'INVALID_INPUT', 400);
    }

    return new URLSearchParams({ limit: String(limit), offset: String(offset) });
  }

  private parseArtistId(id: string | number): number {
    const value = typeof id === 'string' ? ( /^\d+$/.test(id.trim()) ? Number(id.trim()) : NaN ) : id;
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new DeezerServiceError('Artist id must be a positive integer', 'INVALID_INPUT', 400);
    }
    return value;
  }

  private parsePositiveId(id: string | number, label: string): number {
    const value = typeof id === 'string' ? ( /^\d+$/.test(id.trim()) ? Number(id.trim()) : NaN ) : id;
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new DeezerServiceError(`${label} must be a positive integer`, 'INVALID_INPUT', 400);
    }
    return value;
  }

  private parseGenreId(id: string | number): number {
    const value = typeof id === 'string' ? ( /^\d+$/.test(id.trim()) ? Number(id.trim()) : NaN ) : id;
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new DeezerServiceError('Genre id must be a non-negative integer', 'INVALID_INPUT', 400);
    }
    return value;
  }

  private async acquireRequestSlot(): Promise<void> {
    if (this.activeRequests >= this.maxConcurrentRequests) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    const waitMs = this.lastRequestStart + this.minRequestIntervalMs - Date.now();
    if (waitMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
    }
    this.activeRequests += 1;
    this.lastRequestStart = Date.now();
  }

  private releaseRequestSlot(): void {
    this.activeRequests = Math.max(0, this.activeRequests - 1);
    const next = this.waiters.shift();
    if (next) next();
  }

  private async request<T>(path: string, parse: (payload: unknown) => T): Promise<T> {
    const baseUrl = this.baseUrl.endsWith('/') ? this.baseUrl : `${this.baseUrl}/`;
    const url = new URL(path, baseUrl);
    await this.acquireRequestSlot();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await fetch(url.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });

      if (!response.ok) {
        throw this.httpStatusError(response.status);
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new DeezerServiceError('Deezer API returned invalid JSON', 'INVALID_RESPONSE', 502, response.status);
      }

      this.assertNoApiError(payload, response.status);
      return parse(payload);
    } catch (error) {
      if (error instanceof DeezerServiceError) {
        throw error;
      }
      if (controller.signal.aborted) {
        throw new DeezerServiceError(
          `Deezer API request timed out after ${this.timeoutMs}ms`,
          'TIMEOUT',
          504,
        );
      }
      throw new DeezerServiceError('Unable to reach Deezer API', 'UPSTREAM_ERROR', 502);
    } finally {
      clearTimeout(timer);
      this.releaseRequestSlot();
    }
  }

  private assertNoApiError(payload: unknown, status: number): void {
    if (!isRecord(payload) || !isRecord(payload.error)) {
      return;
    }

    const code = typeof payload.error.code === 'number' ? payload.error.code : 0;
    const message =
      typeof payload.error.message === 'string' ? payload.error.message : 'Deezer API returned an error';

    if (code === 4 || /quota limit exceeded/i.test(message)) {
      throw new DeezerServiceError(`Deezer API rate limit reached: ${message}`, 'RATE_LIMITED', 503, status);
    }
    if (code === 800) {
      throw new DeezerServiceError(message, 'NOT_FOUND', 404, status);
    }
    if (code === 600 || code === 700) {
      throw new DeezerServiceError(`Deezer API endpoint is unavailable: ${message}`, 'UNAVAILABLE_ENDPOINT', 502, status);
    }
    if (code === 500) {
      throw new DeezerServiceError(message, 'INVALID_INPUT', 400, status);
    }
    throw new DeezerServiceError(`Deezer API error: ${message}`, 'UPSTREAM_ERROR', 502, status);
  }

  private httpStatusError(status: number): DeezerServiceError {
    if (status === 400) {
      return new DeezerServiceError('Deezer API rejected the request', 'INVALID_INPUT', 400, status);
    }
    if (status === 404) {
      return new DeezerServiceError('Deezer API endpoint is unavailable', 'UNAVAILABLE_ENDPOINT', 502, status);
    }
    if (status === 429 || status >= 500) {
      return new DeezerServiceError(`Deezer API is unavailable (HTTP ${status})`, 'UPSTREAM_ERROR', 502, status);
    }
    return new DeezerServiceError(`Deezer API returned HTTP ${status}`, 'UPSTREAM_ERROR', 502, status);
  }

  private parseCollection<T>(
    payload: unknown,
    isItem: (value: unknown) => value is T,
    label: string,
  ): DeezerCollection<T> {
    if (!isRecord(payload) || !Array.isArray(payload.data) || !payload.data.every(isItem)) {
      throw new DeezerServiceError(`Deezer API returned an invalid ${label} response`, 'INVALID_RESPONSE', 502);
    }

    const total = typeof payload.total === 'number' ? payload.total : payload.data.length;
    return {
      data: payload.data,
      total,
      ...(typeof payload.next === 'string' ? { next: payload.next } : {}),
      ...(typeof payload.prev === 'string' ? { prev: payload.prev } : {}),
    };
  }
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function parseNonNegativeInt(value: string | undefined, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

export const deezerService = new DeezerService();
