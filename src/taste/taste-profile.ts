import { randomUUID } from 'node:crypto';
import { RequestCache } from '../discovery/request-cache';
import { DeezerAlbum, DeezerAlbumDetail, DeezerArtist, DeezerGenre, DeezerTrack, DeezerTrackDetail } from '../types/deezer.types';
import {
  ArtistInput,
  GenreRef,
  TasteFeedbackState,
  TasteProfileData,
  TasteRequest,
  TasteSeedArtist,
  TasteSeedTrack,
  TrackInput,
} from '../types/taste.types';
import { TasteDeezerClient } from './taste-client';
import { TasteError } from './taste-error';
import { TASTE_LIMITATIONS } from './taste-ranking';
import {
  albumGenreIds,
  attributesFromAlbums,
  buildGenreMap,
  decadeOf,
  eraWeightsFromAlbums,
  genreRefs,
  releaseYear,
  round,
} from './taste-utils';

export interface TasteProfileConfig {
  relatedFetchLimit: number;
  albumFetchLimit: number;
  albumDetailLimit: number;
  artistSearchLimit: number;
  trackSearchLimit: number;
  maxArtists: number;
  maxTracks: number;
  maxProfiles: number;
}

export const DEFAULT_TASTE_PROFILE_CONFIG: TasteProfileConfig = {
  relatedFetchLimit: 20,
  albumFetchLimit: 6,
  albumDetailLimit: 2,
  artistSearchLimit: 5,
  trackSearchLimit: 5,
  maxArtists: 12,
  maxTracks: 8,
  maxProfiles: 100,
};

export function createEmptyFeedback(): TasteFeedbackState {
  return {
    liked: [],
    disliked: [],
    known: [],
    boost: [],
    discountedSources: [],
  };
}

async function optional<T>(promise: Promise<T>): Promise<T | null> {
  try {
    return await promise;
  } catch {
    return null;
  }
}

function artistInputOf(value: number | string | ArtistInput): ArtistInput {
  return typeof value === 'number' || typeof value === 'string' ? { id: typeof value === 'number' ? value : undefined, name: typeof value === 'string' ? value : undefined } : value;
}

function trackInputOf(value: number | string | TrackInput): TrackInput {
  return typeof value === 'number' || typeof value === 'string' ? { id: typeof value === 'number' ? value : undefined, title: typeof value === 'string' ? value : undefined } : value;
}

export class TasteProfileBuilder {
  private readonly config: TasteProfileConfig;

  constructor(
    private readonly deezer: TasteDeezerClient,
    private readonly cache: RequestCache,
    config: Partial<TasteProfileConfig> = {},
  ) {
    this.config = { ...DEFAULT_TASTE_PROFILE_CONFIG, ...config };
  }

  getConfig(): TasteProfileConfig {
    return { ...this.config };
  }

  async build(request: TasteRequest, existing?: TasteProfileData): Promise<TasteProfileData> {
    const artistInputs = (request.artists ?? []).slice(0, this.config.maxArtists).map(artistInputOf);
    const trackInputs = (request.tracks ?? []).slice(0, this.config.maxTracks).map(trackInputOf);
    const genreInputs = request.genres ?? [];
    if (artistInputs.length + trackInputs.length + genreInputs.length === 0 && !existing) {
      throw new TasteError('Provide at least one artist, track, or genre', 'INVALID_INPUT', 400);
    }

    const genres = await this.cache.get('genres', () => this.deezer.getGenres());
    const genreMap = buildGenreMap(genres.data);

    const resolvedArtists = await Promise.all(
      artistInputs.map(async (input) => {
        const artist = await this.resolveArtist(input);
        const [related, discography] = await Promise.all([
          this.cache.get(`artist:${artist.id}:related`, () =>
            this.deezer.getArtistRelated(artist.id, { limit: this.config.relatedFetchLimit }),
          ),
          this.cache.get(`artist:${artist.id}:albums`, () =>
            this.deezer.getArtistDiscography(artist.id, { limit: this.config.albumFetchLimit }),
          ),
        ]);
        const details = await this.fetchAlbumDetails(discography.data.slice(0, this.config.albumDetailLimit));
        const albums: Array<DeezerAlbum | DeezerAlbumDetail> = [...discography.data, ...details];
        const validGenres = genreRefs(albumGenreIds(albums), genreMap);
        const relatedWithStrength = related.data.map((item, index) => ({
          id: item.id,
          name: item.name,
          strength: round(1 - index / Math.max(1, related.data.length)),
          rank: index + 1,
        }));
        const seed: TasteSeedArtist = {
          artist,
          genres: validGenres,
          eraWeights: eraWeightsFromAlbums(discography.data),
          explicitRatio: attributesFromAlbums(discography.data).explicitRatio,
          recordTypes: attributesFromAlbums(discography.data).recordTypes,
          labels: details.map((album) => album.label).filter((label): label is string => typeof label === 'string'),
          related: relatedWithStrength,
        };
        return { seed, albums };
      }),
    );

    const resolvedTracks = await Promise.all(
      trackInputs.map(async (input) => this.resolveTrack(input, genreMap)),
    );

    const explicitGenres: GenreRef[] = genreInputs.map((input) => this.resolveGenre(input, genreMap));

    const allSeeds = existing ? [...existing.artists, ...resolvedArtists.map((r) => r.seed)] : resolvedArtists.map((r) => r.seed);
    const allTrackSeeds = existing ? [...existing.tracks, ...resolvedTracks] : resolvedTracks;
    const allExplicitGenres = existing ? [...existing.genres, ...explicitGenres] : explicitGenres;
    const allAlbums: Array<DeezerAlbum | DeezerAlbumDetail> = [
      ...resolvedArtists.flatMap((r) => r.albums),
      ...resolvedTracks.map((t) => t.trackAlbum).filter((album): album is DeezerAlbumDetail => album !== null),
    ];

    const { genreWeights, genreNames, adjacentGenres } = this.buildGenreModel(
      allExplicitGenres,
      allSeeds,
      allTrackSeeds,
      allAlbums,
      genreMap,
    );
    const eraWeights = this.buildEraWeights(allSeeds, allTrackSeeds);
    const attributes = this.buildAttributes(allSeeds, allTrackSeeds, allAlbums);
    const limitations = [...TASTE_LIMITATIONS];
    if (allTrackSeeds.length === 0) {
      limitations.push('No favorite tracks were supplied, so BPM and track-level popularity signals are unavailable.');
    }
    if (Object.keys(genreWeights).length === 0) {
      limitations.push('No album genre metadata was available for the supplied favorites; genre similarity could not be computed.');
    }
    if (allSeeds.length < 2) {
      limitations.push('Fewer than two favorite artists were supplied, so multi-favorite connection strength is limited.');
    }

    return {
      artists: allSeeds,
      tracks: allTrackSeeds,
      genres: allExplicitGenres,
      genreWeights,
      genreNames,
      adjacentGenres,
      eraWeights,
      attributes,
      feedback: existing ? existing.feedback : createEmptyFeedback(),
      limitations,
    };
  }

  private async resolveArtist(input: ArtistInput): Promise<DeezerArtist> {
    if (input.id !== undefined) {
      const id = this.parsePositiveId(input.id, 'artist id');
      return this.cache.get(`artist:${id}`, () => this.deezer.getArtist(id));
    }
    const query = input.name?.trim();
    if (!query) {
      throw new TasteError('Each artist input needs an id or name', 'INVALID_INPUT', 400);
    }
    const search = await this.cache.get(`search:artists:${query.toLowerCase()}`, () =>
      this.deezer.searchArtists(query, { limit: this.config.artistSearchLimit }),
    );
    const best = search.data.find((artist) => artist.name.toLowerCase() === query.toLowerCase()) ?? search.data[0];
    if (!best) {
      throw new TasteError(`No Deezer artist found for "${query}"`, 'NOT_FOUND', 404);
    }
    return this.cache.get(`artist:${best.id}`, () => this.deezer.getArtist(best.id));
  }

  private async resolveTrack(input: TrackInput, genreMap: Map<number, string>): Promise<TasteSeedTrack & { trackAlbum: DeezerAlbumDetail | null }> {
    let detail: DeezerTrackDetail;
    if (input.id !== undefined) {
      const id = this.parsePositiveId(input.id, 'track id');
      detail = await this.cache.get(`track:${id}`, () => this.deezer.getTrack(id));
    } else {
      const query = [input.artist, input.title].filter((part): part is string => Boolean(part?.trim())).join(' ').trim();
      if (!query) {
        throw new TasteError('Each track input needs an id, or a title and/or artist', 'INVALID_INPUT', 400);
      }
      const search = await this.cache.get(`search:tracks:${query.toLowerCase()}`, () =>
        this.deezer.searchTracks(query, { limit: this.config.trackSearchLimit }),
      );
      const best = this.pickTrack(search.data, input);
      if (!best) {
        throw new TasteError(`No Deezer track found for "${query}"`, 'NOT_FOUND', 404);
      }
      detail = await this.cache.get(`track:${best.id}`, () => this.deezer.getTrack(best.id));
    }

    const album = await optional(
      this.cache.get(`album:${detail.album.id}`, () => this.deezer.getAlbum(detail.album.id)),
    );
    const genres = album ? genreRefs(albumGenreIds([album]), genreMap) : [];
    return {
      track: detail,
      genres,
      releaseYear: releaseYear(detail.release_date ?? album?.release_date ?? null),
      explicit: Boolean(detail.explicit_lyrics),
      label: album?.label ?? null,
      bpm: typeof detail.bpm === 'number' && detail.bpm > 0 ? detail.bpm : null,
      trackAlbum: album,
    };
  }

  private pickTrack(tracks: DeezerTrack[], input: TrackInput): DeezerTrack | undefined {
    if (tracks.length === 0) return undefined;
    const title = input.title?.trim().toLowerCase();
    const artist = input.artist?.trim().toLowerCase();
    if (!title && !artist) return tracks[0];
    return tracks.find((track) =>
      (!title || track.title.toLowerCase().includes(title) || title.includes(track.title_short.toLowerCase())) &&
      (!artist || track.artist.name.toLowerCase().includes(artist) || artist.includes(track.artist.name.toLowerCase())),
    ) ?? tracks[0];
  }

  private resolveGenre(input: number | string, genreMap: Map<number, string>): GenreRef {
    if (typeof input === 'number') {
      const id = this.parseNonNegativeId(input, 'genre id');
      const name = genreMap.get(id);
      if (!name) throw new TasteError(`Genre id ${id} was not found in Deezer's genre list`, 'NOT_FOUND', 404);
      return { id, name };
    }
    const query = input.trim().toLowerCase();
    const entry = [...genreMap.entries()].find(([, name]) => name.toLowerCase() === query);
    if (!entry) throw new TasteError(`Genre "${input}" was not found in Deezer's genre list`, 'NOT_FOUND', 404);
    return { id: entry[0], name: entry[1] };
  }

  private async fetchAlbumDetails(albums: DeezerAlbum[]): Promise<DeezerAlbumDetail[]> {
    const results = await Promise.all(
      albums.map((album) =>
        optional(this.cache.get(`album:${album.id}`, () => this.deezer.getAlbum(album.id))),
      ),
    );
    return results.filter((album): album is DeezerAlbumDetail => album !== null);
  }

  private buildGenreModel(
    explicitGenres: GenreRef[],
    seeds: TasteSeedArtist[],
    trackSeeds: TasteSeedTrack[],
    albums: Array<DeezerAlbum | DeezerAlbumDetail>,
    genreMap: Map<number, string>,
  ): {
    genreWeights: Record<number, number>;
    genreNames: Record<number, string>;
    adjacentGenres: Array<{ genre: GenreRef; coOccurredWith: GenreRef[] }>;
  } {
    const raw = new Map<number, number>();
    const genreNames: Record<number, string> = {};
    const nameOf = (id: number): string | undefined => genreMap.get(id);

    for (const genre of explicitGenres) {
      raw.set(genre.id, (raw.get(genre.id) ?? 0) + 1.2);
      genreNames[genre.id] = nameOf(genre.id) ?? genre.name;
    }
    for (const seed of seeds) {
      for (const genre of seed.genres) {
        raw.set(genre.id, (raw.get(genre.id) ?? 0) + 1 / Math.max(1, seeds.length));
        genreNames[genre.id] = nameOf(genre.id) ?? genre.name;
      }
    }
    for (const track of trackSeeds) {
      for (const genre of track.genres) {
        raw.set(genre.id, (raw.get(genre.id) ?? 0) + 0.35);
        genreNames[genre.id] = nameOf(genre.id) ?? genre.name;
      }
    }

    const total = [...raw.values()].reduce((sum, value) => sum + value, 0);
    const genreWeights: Record<number, number> = {};
    for (const [id, value] of raw) {
      genreWeights[id] = total > 0 ? round(value / total) : 0;
    }

    // Adjacent genres come only from distinct genres appearing on the same real album.
    const coOccurrence = new Map<number, Set<number>>();
    for (const album of albums) {
      const ids = albumGenreIds([album]).filter((id) => genreMap.has(id));
      for (const id of ids) {
        const neighbors = coOccurrence.get(id) ?? new Set<number>();
        for (const other of ids) {
          if (other !== id) neighbors.add(other);
        }
        coOccurrence.set(id, neighbors);
      }
    }
    const profileIds = new Set([...raw.keys()]);
    const adjacentGenres: Array<{ genre: GenreRef; coOccurredWith: GenreRef[] }> = [];
    for (const id of profileIds) {
      const neighbors = [...(coOccurrence.get(id) ?? [])].filter((other) => !profileIds.has(other));
      const name = genreNames[id];
      if (neighbors.length > 0 && name) {
        adjacentGenres.push({
          genre: { id, name },
          coOccurredWith: genreRefs(neighbors, genreMap),
        });
      }
    }
    return { genreWeights, genreNames, adjacentGenres };
  }

  private buildEraWeights(seeds: TasteSeedArtist[], trackSeeds: TasteSeedTrack[]): Record<number, number> {
    const raw: Record<number, number> = {};
    for (const seed of seeds) {
      for (const [decade, weight] of Object.entries(seed.eraWeights)) {
        raw[Number(decade)] = (raw[Number(decade)] ?? 0) + weight / Math.max(1, seeds.length);
      }
    }
    for (const track of trackSeeds) {
      if (track.releaseYear !== null) {
        const decade = decadeOf(track.releaseYear);
        raw[decade] = (raw[decade] ?? 0) + 1 / Math.max(1, trackSeeds.length);
      }
    }
    const total = Object.values(raw).reduce((sum, value) => sum + value, 0);
    const result: Record<number, number> = {};
    for (const [decade, value] of Object.entries(raw)) {
      result[Number(decade)] = total > 0 ? round(value / total) : 0;
    }
    return result;
  }

  private buildAttributes(
    seeds: TasteSeedArtist[],
    trackSeeds: TasteSeedTrack[],
    albums: Array<DeezerAlbum | DeezerAlbumDetail>,
  ): TasteProfileData['attributes'] {
    const ratios = [...seeds.map((seed) => seed.explicitRatio), ...trackSeeds.map((track) => Number(track.explicit))]
      .filter((value): value is number => value !== null);
    const recordTypes: Record<string, number> = {};
    for (const album of albums) {
      if (album.record_type) {
        recordTypes[album.record_type] = (recordTypes[album.record_type] ?? 0) + 1;
      }
    }
    const labels = new Set<string>();
    for (const seed of seeds) for (const label of seed.labels) labels.add(label);
    for (const track of trackSeeds) if (track.label) labels.add(track.label);
    return {
      explicitRatio: ratios.length > 0 ? round(ratios.reduce((sum, value) => sum + value, 0) / ratios.length) : null,
      recordTypes,
      labels: [...labels],
    };
  }

  private parsePositiveId(value: number | string, label: string): number {
    const parsed = typeof value === 'number' ? value : /^\d+$/.test(value.trim()) ? Number(value.trim()) : NaN;
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw new TasteError(`${label} must be a positive integer`, 'INVALID_INPUT', 400);
    }
    return parsed;
  }

  private parseNonNegativeId(value: number | string, label: string): number {
    const parsed = typeof value === 'number' ? value : /^\d+$/.test(value.trim()) ? Number(value.trim()) : NaN;
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      throw new TasteError(`${label} must be a non-negative integer`, 'INVALID_INPUT', 400);
    }
    return parsed;
  }
}

/** In-memory only: no authentication or database. */
export class TasteProfileStore {
  private readonly profiles = new Map<string, TasteProfileData>();

  constructor(private readonly maxProfiles = DEFAULT_TASTE_PROFILE_CONFIG.maxProfiles) {}

  save(profile: TasteProfileData): string {
    const id = randomUUID();
    if (this.profiles.size >= this.maxProfiles) {
      const oldest = this.profiles.keys().next().value;
      if (oldest) this.profiles.delete(oldest);
    }
    this.profiles.set(id, profile);
    return id;
  }

  get(id: string): TasteProfileData {
    const profile = this.profiles.get(id);
    if (!profile) {
      throw new TasteError(`Taste profile "${id}" was not found in memory`, 'NOT_FOUND', 404);
    }
    return profile;
  }

  replace(id: string, profile: TasteProfileData): void {
    if (!this.profiles.has(id)) {
      throw new TasteError(`Taste profile "${id}" was not found in memory`, 'NOT_FOUND', 404);
    }
    this.profiles.set(id, profile);
  }
}
