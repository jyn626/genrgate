import { RequestCache } from '../discovery/request-cache';
import { clamp01, computePopularityIndex, round } from '../discovery/ranking';
import { DeezerAlbum, DeezerAlbumDetail, DeezerArtist } from '../types/deezer.types';
import { Connection, GenreRef, TasteCandidateInput, TasteProfileData } from '../types/taste.types';
import { TasteDeezerClient } from './taste-client';
import {
  albumGenreIds,
  attributesFromAlbums,
  buildGenreMap,
  eraWeightsFromAlbums,
  genreRefs,
} from './taste-utils';

export interface TasteExpansionConfig {
  relatedFetchLimit: number;
  hop2SourceLimit: number;
  hop2RelatedLimit: number;
  radioSourceLimit: number;
  radioLimit: number;
  genreSearchLimit: number;
  genreAlbumSearchLimit: number;
  albumFetchLimit: number;
  maxEnriched: number;
  albumDetailCandidates: number;
}

export const DEFAULT_TASTE_EXPANSION_CONFIG: TasteExpansionConfig = {
  relatedFetchLimit: 20,
  hop2SourceLimit: 4,
  hop2RelatedLimit: 15,
  radioSourceLimit: 2,
  radioLimit: 20,
  genreSearchLimit: 3,
  genreAlbumSearchLimit: 50,
  albumFetchLimit: 6,
  maxEnriched: 18,
  albumDetailCandidates: 6,
};

interface PoolEntry {
  artist: DeezerArtist | null;
  connections: Connection[];
  sourceKinds: Set<string>;
  priority: number;
}

async function optional<T>(promise: Promise<T>): Promise<T | null> {
  try {
    return await promise;
  } catch {
    return null;
  }
}

export class TasteExpansion {
  private readonly config: TasteExpansionConfig;

  constructor(
    private readonly deezer: TasteDeezerClient,
    private readonly cache: RequestCache,
    config: Partial<TasteExpansionConfig> = {},
  ) {
    this.config = { ...DEFAULT_TASTE_EXPANSION_CONFIG, ...config };
  }

  getConfig(): TasteExpansionConfig {
    return { ...this.config };
  }

  /** Explores real Deezer graph, radio, and album-verified genre connections. */
  async expand(profile: TasteProfileData): Promise<TasteCandidateInput[]> {
    const favoriteIds = new Set(profile.artists.map((seed) => seed.artist.id));
    const pool = new Map<number, PoolEntry>();
    const genreMap = await this.genreMap();

    const register = (
      artist: DeezerArtist | null,
      artistId: number,
      connection: Connection | null,
      sourceKind: string,
    ): void => {
      if (favoriteIds.has(artistId)) return;
      const entry = pool.get(artistId) ?? {
        artist: null,
        connections: [],
        sourceKinds: new Set<string>(),
        priority: 0,
      };
      if (artist && (!entry.artist || typeof entry.artist.nb_fan !== 'number')) {
        entry.artist = artist;
      }
      if (connection) {
        entry.connections.push(connection);
        entry.priority += connection.strength;
      } else {
        entry.priority += 0.22;
      }
      entry.sourceKinds.add(sourceKind);
      pool.set(artistId, entry);
    };

    // 1) Hop-1: /artist/:id/related for every favorite (cached from profile building).
    const relatedLists = await Promise.all(
      profile.artists.map((seed) =>
        optional(
          this.cache.get(`artist:${seed.artist.id}:related`, () =>
            this.deezer.getArtistRelated(seed.artist.id, { limit: this.config.relatedFetchLimit }),
          ),
        ),
      ),
    );
    relatedLists.forEach((list, index) => {
      const seed = profile.artists[index];
      for (const related of list?.data ?? []) {
        if (favoriteIds.has(related.id)) continue;
        const known = seed.related.find((r) => r.id === related.id);
        register(related, related.id, {
          favoriteId: seed.artist.id,
          favoriteName: seed.artist.name,
          strength: known?.strength ?? 0.5,
          rank: known?.rank ?? null,
          hop: 1,
        }, 'related-hop-1');
      }
    });

    // 2) Hop-2: related artists of top hop-1 neighbors reveal shared scenes.
    const hop2Sources = [...pool.values()]
      .filter((entry) => entry.artist !== null)
      .sort((a, b) => b.priority - a.priority)
      .slice(0, this.config.hop2SourceLimit);
    await Promise.all(
      hop2Sources.map(async (source) => {
        const origin = source.artist as DeezerArtist;
        const parentStrength = source.connections.reduce((max, c) => Math.max(max, c.strength), 0);
        const list = await optional(
          this.cache.get(`artist:${origin.id}:related`, () =>
            this.deezer.getArtistRelated(origin.id, { limit: this.config.hop2RelatedLimit }),
          ),
        );
        (list?.data ?? []).forEach((related, index) => {
          if (favoriteIds.has(related.id)) return;
          const positionStrength = round(1 - index / Math.max(1, (list?.data.length ?? 1)));
          register(related, related.id, {
            favoriteId: origin.id,
            favoriteName: origin.name,
            strength: round(positionStrength * parentStrength * 0.55),
            rank: index + 1,
            hop: 2,
            via: origin.name,
          }, 'related-hop-2');
        });
      }),
    );

    // 3) Artist radio: real scene/track-level placements for favorite artists.
    const radioSeeds = profile.artists.slice(0, this.config.radioSourceLimit);
    const radioLists = await Promise.all(
      radioSeeds.map((seed) =>
        optional(
          this.cache.get(`artist:${seed.artist.id}:radio:${this.config.radioLimit}`, () =>
            this.deezer.getArtistRadio(seed.artist.id, { limit: this.config.radioLimit }),
          ),
        ),
      ),
    );
    radioLists.forEach((list, index) => {
      const seed = radioSeeds[index];
      const data = list?.data ?? [];
      data.forEach((track, position) => {
        if (favoriteIds.has(track.artist.id)) return;
        register(null, track.artist.id, {
          favoriteId: seed.artist.id,
          favoriteName: seed.artist.name,
          strength: round(0.35 * (1 - position / Math.max(1, data.length))),
          rank: position + 1,
          hop: 1,
          via: 'artist radio',
        }, 'radio');
      });
    });

    // 4) Album-verified genre search for favorite genres and one adjacent genre.
    const topGenres = Object.entries(profile.genreWeights)
      .sort((a, b) => b[1] - a[1])
      .slice(0, Math.max(1, this.config.genreSearchLimit - 1))
      .map(([id]) => ({ id: Number(id), name: profile.genreNames[Number(id)] }))
      .filter((genre): genre is GenreRef => Boolean(genre.name));
    const adjacentGenre = profile.adjacentGenres[0]?.coOccurredWith[0];
    const searchGenres = adjacentGenre ? [...topGenres, adjacentGenre] : topGenres;
    await Promise.all(
      searchGenres.map(async (genre) => {
        const albums = await optional(
          this.cache.get(`search:albums:${genre.name.toLowerCase()}`, () =>
            this.deezer.searchAlbums(genre.name, { limit: this.config.genreAlbumSearchLimit }),
          ),
        );
        for (const album of albums?.data ?? []) {
          if (!album.artist || favoriteIds.has(album.artist.id) || album.genre_id !== genre.id) continue;
          const favoriteMatch = profile.artists.find((seed) => seed.genres.some((g) => g.id === genre.id));
          register(null, album.artist.id, favoriteMatch ? {
            favoriteId: favoriteMatch.artist.id,
            favoriteName: favoriteMatch.artist.name,
            strength: 0.22,
            rank: null,
            hop: 1,
            via: `album genre ${genre.name}`,
          } : null, `genre:${genre.name}`);
        }
      }),
    );

    const targets = this.selectEnrichmentTargets(pool);
    const adjacentGenreIds = new Set(
      profile.adjacentGenres.flatMap((entry) => entry.coOccurredWith.map((genre) => genre.id)),
    );

    const candidates = await Promise.all(
      targets.map(async ({ id, entry }, targetIndex) => {
        const artist =
          entry.artist && typeof entry.artist.nb_fan === 'number' && typeof entry.artist.nb_album === 'number'
            ? entry.artist
            : await optional(this.cache.get(`artist:${id}`, () => this.deezer.getArtist(id)));
        if (!artist) return null;
        const albums = await optional(
          this.cache.get(`artist:${id}:albums`, () =>
            this.deezer.getArtistDiscography(id, { limit: this.config.albumFetchLimit }),
          ),
        );
        const albumList: Array<DeezerAlbum | DeezerAlbumDetail> = [...(albums?.data ?? [])];
        if (targetIndex < this.config.albumDetailCandidates && albumList.length > 0) {
          const detail = await optional(
            this.cache.get(`album:${albumList[0].id}`, () => this.deezer.getAlbum(albumList[0].id)),
          );
          if (detail) albumList.push(detail);
        }
        const albumGenres = genreRefs(albumGenreIds(albumList), genreMap);
        return {
          artist,
          genres: albumGenres,
          eraWeights: eraWeightsFromAlbums(albumList),
          attributes: attributesFromAlbums(albumList),
          popularityIndex: computePopularityIndex(
            typeof artist.nb_fan === 'number' ? artist.nb_fan : null,
            typeof artist.nb_album === 'number' ? artist.nb_album : null,
            { fanLogMax: 7, albumLogMax: 3 },
          ),
          connections: entry.connections,
          adjacentGenres: albumGenres.filter((genre) => adjacentGenreIds.has(genre.id)),
          sourceKinds: [...entry.sourceKinds],
        } satisfies TasteCandidateInput;
      }),
    );

    return candidates.filter((candidate): candidate is TasteCandidateInput => candidate !== null);
  }

  private async genreMap(): Promise<Map<number, string>> {
    const genres = await this.cache.get('genres', () => this.deezer.getGenres());
    return buildGenreMap(genres.data);
  }

  private selectEnrichmentTargets(pool: Map<number, PoolEntry>): Array<{ id: number; entry: PoolEntry }> {
    const entries = [...pool.entries()].map(([id, entry]) => ({ id, entry }));
    const rankScore = ({ entry }: { id: number; entry: PoolEntry }): number => {
      const union = 1 - entry.connections.reduce((complement, c) => complement * (1 - clamp01(c.strength)), 1);
      const sourceBonus = entry.sourceKinds.has('radio') ? 0.05 : 0;
      const knownArtistBonus = entry.artist ? 0.02 : 0;
      return union + sourceBonus + knownArtistBonus;
    };
    const sorted = [...entries].sort((a, b) => rankScore(b) - rankScore(a));
    const picked: Array<{ id: number; entry: PoolEntry }> = [];
    const pickedIds = new Set<number>();
    const take = (items: Array<{ id: number; entry: PoolEntry }>, count: number): void => {
      for (const item of items.slice(0, count)) {
        if (picked.length >= this.config.maxEnriched || pickedIds.has(item.id)) continue;
        picked.push(item);
        pickedIds.add(item.id);
      }
    };
    // Reserve slots for artist radio, album-verified genre searches, and second-degree
    // scenes so recommendations are not dominated by first-hop related artists.
    const bySource = (predicate: (entry: PoolEntry) => boolean) =>
      sorted.filter(({ entry }) => predicate(entry));
    take(bySource((entry) => entry.sourceKinds.has('radio')), 3);
    take(bySource((entry) => [...entry.sourceKinds].some((kind) => kind.startsWith('genre:'))), 3);
    take(bySource((entry) => entry.sourceKinds.has('related-hop-2') && !entry.sourceKinds.has('related-hop-1')), 4);
    take(sorted, this.config.maxEnriched - picked.length);
    return picked;
  }
}
