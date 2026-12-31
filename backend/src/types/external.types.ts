/** Common internal format for external music providers. No provider payloads leak into API responses. */

export type ExternalProvider = 'musicbrainz' | 'discogs' | 'listenbrainz';

export interface SourceAttribution {
  provider: ExternalProvider | 'deezer';
  /** Provider native identifier (MBID, Discogs id, ListenBrainz username or recording MBID). */
  externalId?: string;
  /** Human readable source label, for example "MusicBrainz artist genres". */
  label: string;
  /** Link back to the provider record where required by its terms. */
  url?: string;
  /** Data license or terms note when relevant. */
  license?: string;
}

export interface ExternalRelationship {
  provider: ExternalProvider;
  /** Exact provider relationship type or "lb-radio-similar-artist". */
  kind: string;
  targetId: string;
  targetName: string;
  /** 0..1 when the provider gives an ordering or score, otherwise null. */
  strength: number | null;
  source: SourceAttribution;
}

export interface ExternalNameTag {
  name: string;
  /** Provider vote or occurrence count when published, otherwise null. */
  count: number | null;
  source: SourceAttribution;
}

export interface NormalizedArtist {
  provider: ExternalProvider;
  externalId: string;
  name: string;
  disambiguation: string | null;
  country: string | null;
  beginYear: number | null;
  genres: ExternalNameTag[];
  tags: ExternalNameTag[];
  relationships: ExternalRelationship[];
  urls: string[];
  /** Deezer artist id verified through a provider-published Deezer link, never inferred from a name. */
  deezerArtistId?: number | null;
  profileText?: string;
  source: SourceAttribution;
}

export interface NormalizedRelease {
  provider: ExternalProvider;
  externalId: string;
  title: string;
  artistId: string | null;
  artistName: string | null;
  /** YYYY, YYYY-MM, or YYYY-MM-DD when published. */
  date: string | null;
  primaryType: string | null;
  secondaryTypes: string[];
  status: string | null;
  labels: string[];
  genres: ExternalNameTag[];
  formats: string[];
  country: string | null;
  /** MusicBrainz release MBIDs published in Discogs release identifiers (identifier bridge). */
  musicBrainzIds?: string[];
  source: SourceAttribution;
}

export interface NormalizedRecording {
  provider: ExternalProvider;
  externalId: string;
  title: string;
  artistId: string | null;
  artistName: string | null;
  isrcs: string[];
  date: string | null;
  genres: ExternalNameTag[];
  /** Community listening count from ListenBrainz radio, never an obscurity claim. */
  listenCount: number | null;
  /** Collaborative filtering score from ListenBrainz user history, when present. */
  cfScore: number | null;
  source: SourceAttribution;
}

export interface ExternalArtistBundle {
  artist: NormalizedArtist | null;
  releases: NormalizedRelease[];
  sources: SourceAttribution[];
  limitations: string[];
}

export interface ProviderStatus {
  provider: ExternalProvider;
  enabled: boolean;
  configured: boolean;
  available: boolean;
  authentication: 'none' | 'user-token' | 'consumer-credentials';
  rateLimit: string;
  license: string;
  attribution: string;
  limitations: string[];
  lastError: string | null;
  lastSuccessAt: string | null;
}

export interface ExternalStatusResult {
  providers: ProviderStatus[];
  attribution: string[];
  limitations: string[];
  cache: { hits: number; misses: number };
}

export interface ExternalCandidateSignals {
  tagOverlap: number | null;
  sharedTags: string[];
  sharedLabels: string[];
  relationships: ExternalRelationship[];
  releaseEvidence: string[];
  communityListenCount: number | null;
  /** Additive bonus (0..0.15) using only signals that actually exist. */
  rankingBonus: number;
  reasons: string[];
  sources: SourceAttribution[];
}

export type ExternalRadioMode = 'easy' | 'medium' | 'hard';

export interface ExternalArtistRecommendation {
  artist: NormalizedArtist;
  /** ListenBrainz radio listen count attached to this similar artist, when available. */
  listenCount: number | null;
  recordings: NormalizedRecording[];
  sources: SourceAttribution[];
}

export interface UserHistoryRecommendations {
  /** Distinguishes user listening-history collaborative filtering from seed-artist radio. */
  kind: 'listenbrainz-user-history-cf';
  userName: string;
  modelId: string | null;
  lastUpdated: string | null;
  /** CF score published by ListenBrainz, attached to each normalized recording. */
  recordings: Array<NormalizedRecording & { cfScore: number }>;
  sources: SourceAttribution[];
  limitations: string[];
}
