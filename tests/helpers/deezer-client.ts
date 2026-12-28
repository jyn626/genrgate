import * as fs from 'node:fs';
import * as path from 'node:path';
import { DeezerService, DeezerServiceError } from '../../src/services/deezer.service';
import { DeezerDiscoveryClient } from '../../src/services/discovery.service';
import {
  DeezerAlbum,
  DeezerArtist,
  DeezerChartArtist,
  DeezerCollection,
  DeezerGenre,
  DeezerSearchOptions,
  DeezerTrack,
} from '../../src/types/deezer.types';

export type DiscoveryDeezerClient = DeezerDiscoveryClient;

export type RecordingMap = Record<string, unknown>;

function key(method: string, args: unknown[]): string {
  return `${method}:${JSON.stringify(args)}`;
}

interface RecordedError {
  __recordedError: true;
  code: string;
  statusCode: number;
  message: string;
}

function isRecordedError(value: unknown): value is RecordedError {
  return typeof value === 'object' && value !== null && (value as RecordedError).__recordedError === true;
}

/** Wraps the real DeezerService and captures genuine API responses for deterministic tests. */
export class RecordingDeezerClient implements DiscoveryDeezerClient {
  readonly recordings: RecordingMap;

  constructor(
    private readonly real: DeezerService,
    initial: RecordingMap = {},
  ) {
    this.recordings = { ...initial };
  }

  private async capture<T>(method: string, args: unknown[], loader: () => Promise<T>): Promise<T> {
    const k = key(method, args);
    if (Object.prototype.hasOwnProperty.call(this.recordings, k)) {
      return this.fromRecording(this.recordings[k]) as T;
    }
    try {
      const value = await loader();
      this.recordings[k] = value;
      return value;
    } catch (error) {
      if (error instanceof DeezerServiceError) {
        this.recordings[k] = {
          __recordedError: true,
          code: error.code,
          statusCode: error.statusCode,
          message: error.message,
        } satisfies RecordedError;
      }
      throw error;
    }
  }

  private fromRecording(value: unknown): unknown {
    if (isRecordedError(value)) {
      throw new DeezerServiceError(value.message, value.code as DeezerServiceError['code'], value.statusCode);
    }
    return value;
  }

  getGenres() {
    return this.capture('getGenres', [], () => this.real.getGenres());
  }

  getGenreArtists(id: string | number, options?: DeezerSearchOptions) {
    return this.capture('getGenreArtists', [id, options ?? null], () => this.real.getGenreArtists(id, options));
  }

  getArtist(id: string | number) {
    return this.capture('getArtist', [id], () => this.real.getArtist(id));
  }

  getArtistRelated(id: string | number, options?: DeezerSearchOptions) {
    return this.capture('getArtistRelated', [id, options ?? null], () => this.real.getArtistRelated(id, options));
  }

  getArtistDiscography(id: string | number, options?: DeezerSearchOptions) {
    return this.capture('getArtistDiscography', [id, options ?? null], () => this.real.getArtistDiscography(id, options));
  }

  getArtistTopTracks(id: string | number, options?: DeezerSearchOptions) {
    return this.capture('getArtistTopTracks', [id, options ?? null], () => this.real.getArtistTopTracks(id, options));
  }

  searchArtists(query: string, options?: DeezerSearchOptions) {
    return this.capture('searchArtists', [query, options ?? null], () => this.real.searchArtists(query, options));
  }

  searchAlbums(query: string, options?: DeezerSearchOptions) {
    return this.capture('searchAlbums', [query, options ?? null], () => this.real.searchAlbums(query, options));
  }

  save(filePath: string): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify(this.recordings, null, 2)}\n`, 'utf8');
  }
}

/** Serves previously captured real Deezer responses; never invents data. */
export class FixtureDeezerClient implements DiscoveryDeezerClient {
  private readonly recordings: RecordingMap;

  constructor(filePath: string) {
    this.recordings = JSON.parse(fs.readFileSync(filePath, 'utf8')) as RecordingMap;
  }

  private async lookup<T>(method: string, args: unknown[]): Promise<T> {
    const k = key(method, args);
    if (!Object.prototype.hasOwnProperty.call(this.recordings, k)) {
      throw new Error(`No recorded Deezer response for ${k}`);
    }
    const value = this.recordings[k];
    if (isRecordedError(value)) {
      throw new DeezerServiceError(value.message, value.code as DeezerServiceError['code'], value.statusCode);
    }
    return value as T;
  }

  getGenres() {
    return this.lookup<DeezerCollection<DeezerGenre>>('getGenres', []);
  }

  getGenreArtists(id: string | number, options?: DeezerSearchOptions) {
    return this.lookup<DeezerCollection<DeezerChartArtist>>('getGenreArtists', [id, options ?? null]);
  }

  getArtist(id: string | number) {
    return this.lookup<DeezerArtist>('getArtist', [id]);
  }

  getArtistRelated(id: string | number, options?: DeezerSearchOptions) {
    return this.lookup<DeezerCollection<DeezerArtist>>('getArtistRelated', [id, options ?? null]);
  }

  getArtistDiscography(id: string | number, options?: DeezerSearchOptions) {
    return this.lookup<DeezerCollection<DeezerAlbum>>('getArtistDiscography', [id, options ?? null]);
  }

  getArtistTopTracks(id: string | number, options?: DeezerSearchOptions) {
    return this.lookup<DeezerCollection<DeezerTrack>>('getArtistTopTracks', [id, options ?? null]);
  }

  searchArtists(query: string, options?: DeezerSearchOptions) {
    return this.lookup<DeezerCollection<DeezerArtist>>('searchArtists', [query, options ?? null]);
  }

  searchAlbums(query: string, options?: DeezerSearchOptions) {
    return this.lookup<DeezerCollection<DeezerAlbum>>('searchAlbums', [query, options ?? null]);
  }
}
