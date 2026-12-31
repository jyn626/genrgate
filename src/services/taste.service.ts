import { clamp01, computePopularityFit, round } from '../discovery/ranking';
import { RequestCache, sharedRequestCache } from '../discovery/request-cache';
import { TasteDeezerClient } from '../taste/taste-client';
import { TasteError } from '../taste/taste-error';
import { DEFAULT_TASTE_EXPANSION_CONFIG, TasteExpansion } from '../taste/taste-expansion';
import { DEFAULT_TASTE_PROFILE_CONFIG, TasteProfileBuilder, TasteProfileStore } from '../taste/taste-profile';
import {
  DEFAULT_TASTE_WEIGHTS,
  TASTE_FORMULA,
  TASTE_LIMITATIONS,
  TASTE_MODE_CONFIGS,
  profileMeanPopularity,
  scoreTasteCandidate,
  selectDiverseCandidates,
} from '../taste/taste-ranking';
import { summarizeProfile } from '../taste/taste-utils';
import { DeezerArtist, DeezerTrack } from '../types/deezer.types';
import { ExternalCandidateSignals, ExternalStatusResult, UserHistoryRecommendations } from '../types/external.types';
import {
  FEEDBACK_TYPES,
  FeedbackType,
  TASTE_MODES,
  TasteFeedback,
  TasteMode,
  TasteProfileData,
  TasteRankingWeights,
  TasteRecommendationResult,
  TasteRequest,
  TasteTrackRecommendation,
} from '../types/taste.types';
import { deezerService } from './deezer.service';
import { ExternalDiscoveryService, externalDiscoveryService } from './external-discovery.service';

export interface TasteServiceConfig {
  defaultMode: TasteMode;
  defaultLimit: number;
  maxLimit: number;
  topTrackArtists: number;
  tracksPerArtist: number;
  cacheTtlMs: number;
}

export const DEFAULT_TASTE_SERVICE_CONFIG: TasteServiceConfig = {
  defaultMode: 'familiar',
  defaultLimit: 10,
  maxLimit: 30,
  topTrackArtists: 3,
  tracksPerArtist: 3,
  cacheTtlMs: 60_000,
};

export interface TasteServiceOptions {
  deezer?: TasteDeezerClient;
  cache?: RequestCache;
  profileStore?: TasteProfileStore;
  profileConfig?: Partial<typeof DEFAULT_TASTE_PROFILE_CONFIG>;
  expansionConfig?: Partial<typeof DEFAULT_TASTE_EXPANSION_CONFIG>;
  config?: Partial<TasteServiceConfig>;
  /** Optional external provider enrichment; disabled unless requested. */
  external?: ExternalDiscoveryService;
  /** Default opt-in for external enrichment (EXTERNAL_TASTE_ENABLED=true). */
  externalEnabledByDefault?: boolean;
}

function appendUnique(target: number[], values: number[]): void {
  for (const value of values) {
    if (!target.includes(value)) target.push(value);
  }
}

export class TasteService {
  private readonly deezer: TasteDeezerClient;
  private readonly cache: RequestCache;
  private readonly store: TasteProfileStore;
  private readonly config: TasteServiceConfig;
  private readonly builder: TasteProfileBuilder;
  private readonly expansion: TasteExpansion;
  private readonly external: ExternalDiscoveryService | undefined;
  private readonly externalEnabledByDefault: boolean;

  constructor(options: TasteServiceOptions = {}) {
    this.deezer = options.deezer ?? deezerService;
    this.cache = options.cache ?? new RequestCache(options.config?.cacheTtlMs ?? DEFAULT_TASTE_SERVICE_CONFIG.cacheTtlMs);
    this.store = options.profileStore ?? new TasteProfileStore();
    this.config = { ...DEFAULT_TASTE_SERVICE_CONFIG, ...options.config };
    this.builder = new TasteProfileBuilder(this.deezer, this.cache, options.profileConfig);
    this.expansion = new TasteExpansion(this.deezer, this.cache, options.expansionConfig);
    this.external = options.external;
    this.externalEnabledByDefault = options.externalEnabledByDefault ?? process.env.EXTERNAL_TASTE_ENABLED === 'true';
  }

  getConfig(): {
    service: TasteServiceConfig;
    profile: typeof DEFAULT_TASTE_PROFILE_CONFIG;
    expansion: typeof DEFAULT_TASTE_EXPANSION_CONFIG;
    modes: typeof TASTE_MODE_CONFIGS;
    formula: string;
    limitations: string[];
  } {
    return {
      service: { ...this.config },
      profile: this.builder.getConfig(),
      expansion: this.expansion.getConfig(),
      modes: TASTE_MODE_CONFIGS,
      formula: TASTE_FORMULA,
      limitations: TASTE_LIMITATIONS,
    };
  }

  async createProfile(request: TasteRequest): Promise<{ profileId: string; profile: ReturnType<typeof summarizeProfile> }> {
    const profile = await this.builder.build(request);
    const withFeedback = request.feedback?.length
      ? await this.applyFeedbackToProfile(profile, request.feedback)
      : profile;
    const profileId = this.store.save(withFeedback);
    return { profileId, profile: summarizeProfile(withFeedback) };
  }

  getProfile(profileId: string): ReturnType<typeof summarizeProfile> {
    return summarizeProfile(this.store.get(profileId));
  }

  async applyFeedback(
    profileId: string,
    feedback: TasteFeedback,
  ): Promise<{ profileId: string; profile: ReturnType<typeof summarizeProfile>; applied: FeedbackType[] }> {
    const existing = this.store.get(profileId);
    const updated = await this.applyFeedbackToProfile(existing, [feedback]);
    this.store.replace(profileId, updated);
    return { profileId, profile: summarizeProfile(updated), applied: [feedback.type] };
  }

  async recommend(request: TasteRequest): Promise<TasteRecommendationResult> {
    const options = this.normalizeRequest(request);
    let profile = request.profileId ? this.store.get(request.profileId) : undefined;
    const hasInlineInputs =
      (request.artists?.length ?? 0) + (request.tracks?.length ?? 0) + (request.genres?.length ?? 0) > 0;
    if (hasInlineInputs || !profile) {
      profile = await this.builder.build(request, profile);
    }
    const feedbackApplied = [...new Set((request.feedback ?? []).map((item) => item.type))];
    if (feedbackApplied.length > 0) {
      profile = await this.applyFeedbackToProfile(profile, request.feedback ?? []);
    }

    const inputs = await this.expansion.expand(profile);
    const modeConfig = TASTE_MODE_CONFIGS[options.mode];
    const weights = options.weights;
    const meanIndex = profileMeanPopularity(profile);
    const externalEnabled = Boolean(this.external) && (request.external?.enabled ?? this.externalEnabledByDefault);

    let externalSignals = new Map<number, ExternalCandidateSignals>();
    let externalUserHistory: UserHistoryRecommendations | null = null;
    let externalMeta: (ExternalStatusResult & { enabled: boolean; notes: string[] }) | null = null;
    let externalLimitations: string[] = [];
    let scored = inputs.map((input) =>
      scoreTasteCandidate(input, profile as TasteProfileData, modeConfig, weights, meanIndex),
    );

    if (externalEnabled && this.external) {
      const annotation = await this.external.annotateCandidateSignals(
        profile,
        [...scored].sort((a, b) => b.baseScore - a.baseScore),
        {
          listenbrainzUser: request.external?.listenbrainzUser?.trim() || undefined,
        },
      );
      externalSignals = annotation.signals;
      externalUserHistory = annotation.userHistory;
      externalLimitations = [...annotation.status.limitations, ...annotation.notes];
      externalMeta = { ...annotation.status, enabled: true, notes: annotation.notes };
      if (externalSignals.size > 0) {
        const byId = new Map(inputs.map((input) => [input.artist.id, input]));
        scored = scored.map((item) =>
          scoreTasteCandidate(
            byId.get(item.artist.id) ?? {
              artist: item.artist,
              genres: item.genres,
              eraWeights: item.eraWeights,
              attributes: item.attributes,
              popularityIndex: item.popularityIndex,
              connections: item.connections,
              adjacentGenres: item.adjacentGenres,
              sourceKinds: item.sourceKinds,
            },
            profile as TasteProfileData,
            modeConfig,
            weights,
            meanIndex,
            externalSignals.get(item.artist.id) ?? null,
          ),
        );
      }
    }

    const excluded = new Set<number>([
      ...profile.artists.map((seed) => seed.artist.id),
      ...profile.feedback.liked,
      ...profile.feedback.disliked,
      ...profile.feedback.known,
      ...profile.feedback.boost,
    ]);
    const eligible = scored.filter((candidate) => !excluded.has(candidate.artist.id));
    const { selected, fallbackUsed } = selectDiverseCandidates(eligible, options.limit, modeConfig, weights, profile);

    const tracks = options.includeTracks
      ? await this.collectTracks(selected.map((candidate) => ({ artist: candidate.artist, score: candidate.score })), excluded, options.mode, options.limit)
      : [];

    return {
      mode: options.mode,
      profile: summarizeProfile(profile),
      artists: selected,
      tracks,
      ...(externalEnabled ? { externalUserHistory } : {}),
      meta: {
        config: modeConfig,
        candidateCount: inputs.length,
        fallbackUsed,
        limitations: [...profile.limitations, ...externalLimitations],
        feedbackApplied,
        cache: this.cache.getStats(),
        ...(externalEnabled ? { external: externalMeta } : {}),
      },
    };
  }

  private normalizeRequest(request: TasteRequest): {
    mode: TasteMode;
    limit: number;
    includeTracks: boolean;
    weights: TasteRankingWeights;
  } {
    const mode = request.mode ?? this.config.defaultMode;
    if (!TASTE_MODES.includes(mode)) {
      throw new TasteError(`mode must be one of: ${TASTE_MODES.join(', ')}`, 'INVALID_INPUT', 400);
    }
    const limit = request.limit ?? this.config.defaultLimit;
    if (!Number.isInteger(limit) || limit < 1 || limit > this.config.maxLimit) {
      throw new TasteError(`limit must be an integer between 1 and ${this.config.maxLimit}`, 'INVALID_INPUT', 400);
    }
    if (request.feedback) {
      for (const entry of request.feedback) {
        if (!FEEDBACK_TYPES.includes(entry.type)) {
          throw new TasteError(`feedback type must be one of: ${FEEDBACK_TYPES.join(', ')}`, 'INVALID_INPUT', 400);
        }
        if (entry.artistId === undefined && !entry.artistName?.trim()) {
          throw new TasteError('Each feedback item needs an artistId or artistName', 'INVALID_INPUT', 400);
        }
      }
    }
    const weights: TasteRankingWeights = { ...DEFAULT_TASTE_WEIGHTS, ...request.weights };
    const values = Object.values(weights);
    if (values.some((value) => !Number.isFinite(value) || value < 0 || value > 1) || values.reduce((a, b) => a + b, 0) <= 0) {
      throw new TasteError('Ranking weights must be between 0 and 1 with a positive sum', 'INVALID_INPUT', 400);
    }
    return { mode, limit, includeTracks: request.includeTracks ?? true, weights };
  }

  private async applyFeedbackToProfile(
    profile: TasteProfileData,
    feedback: TasteFeedback[],
  ): Promise<TasteProfileData> {
    const state = {
      liked: [...profile.feedback.liked],
      disliked: [...profile.feedback.disliked],
      known: [...profile.feedback.known],
      boost: [...profile.feedback.boost],
      discountedSources: [...profile.feedback.discountedSources],
    };
    const enrichIds: number[] = [];
    for (const item of feedback) {
      const artist = await this.resolveFeedbackArtist(item);
      if (item.type === 'like') {
        appendUnique(state.liked, [artist.id]);
        appendUnique(enrichIds, [artist.id]);
      } else if (item.type === 'more_like_this') {
        appendUnique(state.boost, [artist.id]);
        appendUnique(enrichIds, [artist.id]);
      } else if (item.type === 'dislike') {
        appendUnique(state.disliked, [artist.id]);
        appendUnique(state.discountedSources, [artist.id]);
      } else if (item.type === 'already_know') {
        appendUnique(state.known, [artist.id]);
      }
    }
    const enriched = enrichIds.length > 0
      ? await this.builder.build({ artists: enrichIds }, profile)
      : profile;
    return {
      ...enriched,
      feedback: state,
    };
  }

  private async resolveFeedbackArtist(feedback: TasteFeedback): Promise<DeezerArtist> {
    if (feedback.artistId !== undefined) {
      const parsed = typeof feedback.artistId === 'number' ? feedback.artistId : /^\d+$/.test(feedback.artistId.trim()) ? Number(feedback.artistId.trim()) : NaN;
      if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        throw new TasteError('feedback.artistId must be a positive integer', 'INVALID_INPUT', 400);
      }
      return this.cache.get(`artist:${parsed}`, () => this.deezer.getArtist(parsed));
    }
    const query = feedback.artistName?.trim();
    if (!query) {
      throw new TasteError('Each feedback item needs an artistId or artistName', 'INVALID_INPUT', 400);
    }
    const search = await this.cache.get(`search:artists:${query.toLowerCase()}`, () =>
      this.deezer.searchArtists(query, { limit: 5 }),
    );
    const best = search.data.find((artist) => artist.name.toLowerCase() === query.toLowerCase()) ?? search.data[0];
    if (!best) {
      throw new TasteError(`No Deezer artist found for "${query}"`, 'NOT_FOUND', 404);
    }
    return this.cache.get(`artist:${best.id}`, () => this.deezer.getArtist(best.id));
  }

  private async collectTracks(
    sources: Array<{ artist: DeezerArtist; score: number }>,
    excluded: ReadonlySet<number>,
    mode: TasteMode,
    limit: number,
  ): Promise<TasteTrackRecommendation[]> {
    const top = sources.slice(0, this.config.topTrackArtists);
    const lists = await Promise.all(
      top.map(({ artist }) =>
        this.cache.get(`artist:${artist.id}:top:${this.config.tracksPerArtist}`, () =>
          this.deezer.getArtistTopTracks(artist.id, { limit: this.config.tracksPerArtist }),
        ).catch(() => null),
      ),
    );
    const scores = new Map(top.map((item) => [item.artist.id, item.score]));
    const tracks = new Map<number, TasteTrackRecommendation>();
    lists.forEach((list, index) => {
      const source = top[index];
      if (!list) return;
      for (const track of list.data) {
        if (excluded.has(track.artist.id) || tracks.has(track.id)) continue;
        tracks.set(track.id, {
          track,
          artistScore: scores.get(source.artist.id) ?? 0.5,
          score: this.scoreTrack(track, scores.get(source.artist.id) ?? 0.5, mode),
        });
      }
    });
    return [...tracks.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  }

  private scoreTrack(track: DeezerTrack, artistScore: number, mode: TasteMode): number {
    const rankPopularity = clamp01(Math.log10(Math.max(0, track.rank) + 1) / 6);
    const fit =
      mode === 'deep-cuts'
        ? 1 - rankPopularity
        : mode === 'adjacent'
          ? computePopularityFit(rankPopularity, 'balanced')
          : rankPopularity;
    return round(0.6 * artistScore + 0.4 * fit);
  }
}

export const tasteService = new TasteService({
  cache: sharedRequestCache,
  external: externalDiscoveryService,
});
