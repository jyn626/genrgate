import { DeezerArtist, DeezerTrack, DeezerTrackDetail } from './deezer.types';
import { ExternalCandidateSignals, ExternalStatusResult, UserHistoryRecommendations } from './external.types';

export type TasteMode = 'familiar' | 'adjacent' | 'deep-cuts';
export const TASTE_MODES: readonly TasteMode[] = ['familiar', 'adjacent', 'deep-cuts'];

export type FeedbackType = 'like' | 'dislike' | 'already_know' | 'more_like_this';
export const FEEDBACK_TYPES: readonly FeedbackType[] = ['like', 'dislike', 'already_know', 'more_like_this'];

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

export interface TasteExternalOptions {
  /** Opt in to optional external provider signals (off by default). */
  enabled?: boolean;
  /** Optional ListenBrainz username; user-history CF is returned separately, never merged into taste scores. */
  listenbrainzUser?: string;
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
  external?: TasteExternalOptions;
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

export interface TasteSeedArtist {
  artist: DeezerArtist;
  genres: GenreRef[];
  /** Decade -> share of that artist's albums released in the decade. */
  eraWeights: Record<number, number>;
  explicitRatio: number | null;
  recordTypes: Record<string, number>;
  labels: string[];
  /** Direct /artist/:id/related entries with position-derived strength. */
  related: Array<{ id: number; name: string; strength: number; rank: number }>;
}

export interface TasteSeedTrack {
  track: DeezerTrackDetail;
  genres: GenreRef[];
  releaseYear: number | null;
  explicit: boolean;
  label: string | null;
  /** BPM from /track/:id when Deezer publishes a non-zero value. */
  bpm: number | null;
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

export interface TasteProfileData {
  artists: TasteSeedArtist[];
  tracks: TasteSeedTrack[];
  genres: GenreRef[];
  /** Normalized weight per genre id from explicit genres, favorite album genres, and track album genres. */
  genreWeights: Record<number, number>;
  genreNames: Record<number, string>;
  /** Genres observed together on the same real album, used for adjacent discovery. */
  adjacentGenres: Array<{ genre: GenreRef; coOccurredWith: GenreRef[] }>;
  eraWeights: Record<number, number>;
  attributes: {
    explicitRatio: number | null;
    recordTypes: Record<string, number>;
    labels: string[];
  };
  feedback: TasteFeedbackState;
  limitations: string[];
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
  genreWeights: Record<number, string>;
  adjacentGenres: Array<{ genre: GenreRef; coOccurredWith: GenreRef[] }>;
  eraWeights: Record<number, number>;
  attributes: TasteProfileData['attributes'];
  feedback: TasteFeedbackState;
  limitations: string[];
}

export interface TasteCandidateInput {
  artist: DeezerArtist;
  genres: GenreRef[];
  eraWeights: Record<number, number>;
  attributes: TasteProfileData['attributes'];
  popularityIndex: number | null;
  connections: Connection[];
  adjacentGenres: GenreRef[];
  sourceKinds: string[];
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
  /** Optional identifier-verified external signals and attribution, when external enrichment is enabled. */
  external?: ExternalCandidateSignals | null;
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
  /** Separate ListenBrainz user-history CF result, when requested; never merged with taste scoring. */
  externalUserHistory?: UserHistoryRecommendations | null;
  meta: {
    config: TasteModeConfig;
    candidateCount: number;
    fallbackUsed: boolean;
    limitations: string[];
    feedbackApplied: FeedbackType[];
    cache: { hits: number; misses: number };
    external?: (ExternalStatusResult & { enabled: boolean; notes: string[] }) | null;
  };
}
