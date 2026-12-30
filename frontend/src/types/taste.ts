import type { DeezerArtist, DeezerTrack } from './deezer';

/** Mirrors src/types/taste.types.ts and actual /api/taste/* responses. */

export type TasteMode = 'familiar' | 'adjacent' | 'deep-cuts';
export const TASTE_MODES = ['familiar', 'adjacent', 'deep-cuts'] as const;

export type FeedbackType = 'like' | 'dislike' | 'already_know' | 'more_like_this';
export const FEEDBACK_TYPES = ['like', 'dislike', 'already_know', 'more_like_this'] as const;

export interface ArtistInput {
  id?: number;
  name?: string;
}

export interface TrackInput {
  id?: number;
  title?: string;
  artist?: string;
}

export interface TasteFeedback {
  type: FeedbackType;
  artistId?: number | string;
  artistName?: string;
}

export interface GenreRef {
  id: number;
  name: string;
}

export interface TasteRankingWeights {
  tasteSimilarity: number;
  connectionStrength: number;
  obscurityFit: number;
  diversity: number;
}

export interface TasteModeConfig {
  weights: TasteRankingWeights;
  /** Minimum multi-favorite connection required by deep-cuts candidates. */
  minConnectionStrength: number;
  /** Maximum allowed popularity index for deep-cuts candidates. */
  maxPopularityIndex: number;
  /** Whether genre adjacency (album-level co-occurrence) is rewarded. */
  preferAdjacentGenres: boolean;
  /** Popularity target for obscurityFit: close to favorites, mid, or low. */
  popularityTarget: 'profile' | 'mid' | 'low';
  /** Penalty applied to artists reached only via a direct /artist/:id/related hop. */
  directRelatedPenalty: number;
}

export interface Connection {
  favoriteId: number;
  favoriteName: string;
  /** 0..1 strength of the Deezer relationship (position-based for hop 1, inherited for hop 2). */
  strength: number;
  rank: number | null;
  hop: 1 | 2;
  via?: string;
}

export interface TasteFeedbackState {
  liked: number[];
  disliked: number[];
  known: number[];
  boost: number[];
  /** Artists whose relationship contributions should be discounted after a dislike. */
  discountedSources: number[];
}

export interface TasteProfileAttributes {
  explicitRatio: number | null;
  recordTypes: Record<string, number>;
  labels: string[];
}

export interface TasteProfileSummary {
  favoriteArtists: Array<{ id: number; name: string; genres: GenreRef[]; eraWeights: Record<number, number> }>;
  favoriteTracks: Array<{
    id: number;
    title: string;
    artist: string;
    genres: GenreRef[];
    releaseYear: number | null;
    bpm: number | null;
  }>;
  favoriteGenres: GenreRef[];
  /** Values are serialized as rounded strings by the backend (see taste-utils.summarizeProfile). */
  genreWeights: Record<number, string>;
  adjacentGenres: Array<{ genre: GenreRef; coOccurredWith: GenreRef[] }>;
  eraWeights: Record<number, number>;
  attributes: TasteProfileAttributes;
  feedback: TasteFeedbackState;
  limitations: string[];
}

export interface TasteScoreBreakdown {
  tasteSimilarity: number | null;
  connectionStrength: number | null;
  obscurityFit: number | null;
  /** MMR redundancy penalty applied during greedy selection (0 when first pick). */
  diversityPenalty: number | null;
}

export interface TasteCandidate {
  artist: DeezerArtist;
  score: number;
  genres: GenreRef[];
  eraWeights: Record<number, number>;
  explicitRatio: number | null;
  recordTypes: Record<string, number>;
  labels: string[];
  popularityIndex: number | null;
  connections: Connection[];
  sharedGenres: GenreRef[];
  adjacentGenres: GenreRef[];
  breakdown: TasteScoreBreakdown;
  /** Real discovery sources that surfaced this artist. */
  sourceKinds: string[];
  reasons: string[];
}

export interface TasteTrackRecommendation {
  track: DeezerTrack;
  score: number;
  artistScore: number;
}

export interface TasteRecommendationResult {
  mode: TasteMode;
  profile: TasteProfileSummary;
  artists: TasteCandidate[];
  tracks: TasteTrackRecommendation[];
  meta: {
    config: TasteModeConfig;
    candidateCount: number;
    fallbackUsed: boolean;
    limitations: string[];
    feedbackApplied: FeedbackType[];
    cache: { hits: number; misses: number };
  };
}

export interface TasteRequest {
  /** Reuse a previously built in-memory profile instead of sending inputs again. */
  profileId?: string;
  artists?: Array<number | string | ArtistInput>;
  tracks?: Array<number | string | TrackInput>;
  genres?: Array<number | string>;
  feedback?: TasteFeedback[];
  mode?: TasteMode;
  limit?: number;
  includeTracks?: boolean;
  weights?: Partial<TasteRankingWeights>;
}

/** GET /api/taste/modes response (TasteService.getConfig()). */
export interface TasteModesResponse {
  service: {
    defaultMode: TasteMode;
    defaultLimit: number;
    maxLimit: number;
    topTrackArtists: number;
    tracksPerArtist: number;
    cacheTtlMs: number;
  };
  profile: {
    relatedFetchLimit: number;
    albumFetchLimit: number;
    albumDetailLimit: number;
    artistSearchLimit: number;
    trackSearchLimit: number;
    maxArtists: number;
    maxTracks: number;
    maxProfiles: number;
  };
  expansion: {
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
  };
  modes: Record<TasteMode, TasteModeConfig>;
  formula: string;
  limitations: string[];
}

/** POST /api/taste/profile response. */
export interface CreateTasteProfileResponse {
  profileId: string;
  profile: TasteProfileSummary;
}

/** GET /api/taste/profile/:profileId response. */
export interface GetTasteProfileResponse {
  profileId: string;
  profile: TasteProfileSummary;
}

/** POST /api/taste/profile/:profileId/feedback response. */
export interface TasteFeedbackResponse {
  profileId: string;
  profile: TasteProfileSummary;
  applied: FeedbackType[];
}
