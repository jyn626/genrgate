import type { DeezerArtist, DeezerTrack } from './deezer';

/** Mirrors src/types/discovery.types.ts (actual backend discovery responses). */

export type DiscoveryLevel = 'mainstream' | 'balanced' | 'underground';
export const DISCOVERY_LEVELS = ['mainstream', 'balanced', 'underground'] as const;

export interface GenreRef {
  id: number;
  name: string;
}

export interface RankingWeights {
  genreSimilarity: number;
  relatedness: number;
  popularityFit: number;
}

export interface PopularitySignals {
  fanCount: number | null;
  albumCount: number | null;
  /** Log-scaled 0..1 visibility index derived from fanCount and albumCount; null when metadata is missing. */
  index: number | null;
}

export interface ScoreBreakdown {
  genreSimilarity: number | null;
  relatedness: number | null;
  popularityFit: number | null;
}

export interface DiscoveredArtist {
  artist: DeezerArtist;
  /** 0..1 weighted ranking score for the selected discovery level. */
  score: number;
  /** Genres confirmed from the artist's Deezer album metadata. */
  genres: GenreRef[];
  popularity: PopularitySignals;
  /** 0..1 position-based signal from Deezer's related-artists list; null for genre discovery. */
  relatedness: number | null;
  breakdown: ScoreBreakdown;
  /** Evidence behind the score. Popularity metrics are never turned into an underground label. */
  reasons: string[];
}

export interface DiscoveredTrack {
  track: DeezerTrack;
  score: number;
  popularityRank: number;
  genres: GenreRef[];
}

export interface DiscoverySeed {
  type: 'artist' | 'genre';
  id: number;
  name: string;
}

export interface DiscoveryRequest {
  artistId?: string | number;
  artistName?: string;
  genreId?: string | number;
  genreName?: string;
  level?: DiscoveryLevel;
  limit?: number;
  includeTracks?: boolean;
  weights?: Partial<RankingWeights>;
}

export interface DiscoveryResult {
  seed: DiscoverySeed;
  discoveryLevel: DiscoveryLevel;
  artists: DiscoveredArtist[];
  tracks: DiscoveredTrack[];
  meta: {
    targetGenres: GenreRef[];
    rankingWeights: RankingWeights;
    popularityFormula: string;
    levelFilter: {
      applied: 'underground-max' | 'mainstream-min' | 'none';
      threshold: number | null;
      fallbackUsed: boolean;
    };
    limitations: string[];
    cache: { hits: number; misses: number };
  };
}

/** GET /api/discovery/levels response (from src/routes/discovery.routes.ts). */
export interface DiscoveryLevelsResponse {
  levels: readonly DiscoveryLevel[];
  defaultLevel: DiscoveryLevel;
  weights: RankingWeights;
  bands: {
    undergroundMax: number;
    mainstreamMin: number;
  };
  popularityFormula: string;
  limitations: string[];
}

export interface DiscoverySearchParams {
  q?: string;
  level?: DiscoveryLevel;
  limit?: number;
  includeTracks?: boolean;
  genreWeight?: number;
  relatednessWeight?: number;
  popularityWeight?: number;
}
