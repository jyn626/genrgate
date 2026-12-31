import { normalizeExactName } from '../discovery/external-identity';
import { RequestCache } from '../discovery/request-cache';
import type { ScoredTasteCandidate } from '../taste/taste-ranking';
import {
  ExternalArtistBundle,
  ExternalArtistRecommendation,
  ExternalCandidateSignals,
  ExternalRadioMode,
  ExternalStatusResult,
  NormalizedArtist,
  NormalizedRelease,
  SourceAttribution,
  UserHistoryRecommendations,
} from '../types/external.types';
import { TasteProfileData } from '../types/taste.types';
import { DiscogsService, discogsService } from './discogs.service';
import { ExternalServiceError } from './external-http';
import { ListenBrainzService, listenBrainzService } from './listenbrainz.service';
import { MusicBrainzService, musicBrainzService } from './musicbrainz.service';

const EXTERNAL_LIMITATIONS = [
  'Cross-provider matches require identifiers (MusicBrainz MBIDs, Discogs-published MBIDs, ISRCs, or provider-published Deezer artist links). Similar or even exact names alone never establish identity across providers.',
  'External genre, style, and tag data are community contributed classifications, not measured audio features. Missing metadata produces no bonus and is never filled in.',
  'Small catalogue sizes, sparse tags, low or missing community listen counts, and missing metadata are never treated as obscurity or underground evidence.',
  'ListenBrainz user-history collaborative filtering is kept separate from seed-artist LB radio and from Deezer taste recommendations; they are never silently merged.',
  'All external providers are optional. Outages, authentication requirements, and rate limits degrade gracefully by omitting external signals while Deezer recommendations continue.',
];

const DISCOGS_ATTRIBUTION =
  'This application uses Discogs’ API but is not affiliated with, sponsored or endorsed by Discogs. ‘Discogs’ is a trademark of Zink Media, LLC.';

export interface ExternalDiscoveryServiceOptions {
  musicBrainz?: MusicBrainzService;
  discogs?: DiscogsService;
  listenBrainz?: ListenBrainzService;
  cache?: RequestCache;
  cacheTtlMs?: number;
  maxAnnotatedSeeds?: number;
  maxAnnotatedCandidates?: number;
}

export interface SeedArtistRadioResult {
  kind: 'listenbrainz-seed-artist-radio';
  seedMbid: string;
  mode: ExternalRadioMode;
  recommendations: ExternalArtistRecommendation[];
  sources: SourceAttribution[];
  limitations: string[];
}

export interface ExternalAnnotationResult {
  signals: Map<number, ExternalCandidateSignals>;
  userHistory: UserHistoryRecommendations | null;
  status: ExternalStatusResult;
  notes: string[];
}

function uniqueSources(items: Array<SourceAttribution | null | undefined>): SourceAttribution[] {
  const byKey = new Map<string, SourceAttribution>();
  for (const item of items) {
    if (!item) continue;
    const key = `${item.provider}:${item.label}:${item.url ?? ''}`;
    if (!byKey.has(key)) byKey.set(key, item);
  }
  return [...byKey.values()];
}

function normalizeTagNames(items: NormalizedArtist['genres'] | NormalizedArtist['tags']): Set<string> {
  return new Set(items.map((item) => normalizeExactName(item.name)).filter(Boolean));
}

function errorMessage(error: unknown): string {
  if (error instanceof ExternalServiceError) return error.message;
  return error instanceof Error ? error.message : 'Unknown external provider error';
}

function bridgedMbids(releases: NormalizedRelease[]): Set<string> {
  return new Set(releases.flatMap((release) => release.musicBrainzIds ?? []));
}

/** Optional, additive orchestration of MusicBrainz, Discogs, and ListenBrainz signals. */
export class ExternalDiscoveryService {
  readonly musicBrainz: MusicBrainzService;
  readonly discogs: DiscogsService;
  readonly listenBrainz: ListenBrainzService;
  private readonly cache: RequestCache;
  private readonly maxAnnotatedSeeds: number;
  private readonly maxAnnotatedCandidates: number;

  constructor(options: ExternalDiscoveryServiceOptions = {}) {
    this.musicBrainz = options.musicBrainz ?? musicBrainzService;
    this.discogs = options.discogs ?? discogsService;
    this.listenBrainz = options.listenBrainz ?? listenBrainzService;
    this.cache = options.cache ?? new RequestCache(options.cacheTtlMs ?? 300_000);
    this.maxAnnotatedSeeds = Math.max(1, options.maxAnnotatedSeeds ?? 2);
    this.maxAnnotatedCandidates = Math.max(1, options.maxAnnotatedCandidates ?? 4);
  }

  getStatus(): ExternalStatusResult {
    return {
      providers: [this.musicBrainz.getStatus(), this.discogs.getStatus(), this.listenBrainz.getStatus()],
      attribution: [
        'MusicBrainz (CC0 core metadata; non-commercial API use; https://musicbrainz.org)',
        'ListenBrainz (CC0 public listen data and MusicBrainz metadata; https://listenbrainz.org)',
        ...(this.discogs.isConfigured() ? [DISCOGS_ATTRIBUTION] : []),
      ],
      limitations: [...EXTERNAL_LIMITATIONS],
      cache: this.cache.getStats(),
    };
  }

  /** Builds an external artist bundle only from real, identifier-verified provider records. */
  async getArtistContext(input: {
    deezerId?: number;
    name?: string;
    mbid?: string;
    discogsId?: string | number;
  }): Promise<ExternalArtistBundle | null> {
    const limitations: string[] = [];
    const sources: SourceAttribution[] = [];
    let artist: NormalizedArtist | null = null;
    let releases: NormalizedRelease[] = [];

    if (this.musicBrainz.isConfigured()) {
      try {
        artist = await this.resolveMusicBrainzArtist(input);
        if (artist) sources.push(artist.source);
      } catch (error) {
        limitations.push(`MusicBrainz lookup unavailable: ${errorMessage(error)}`);
      }
    } else {
      limitations.push('MusicBrainz is disabled.');
    }

    if (artist && input.deezerId !== undefined && artist.deezerArtistId !== null && artist.deezerArtistId !== input.deezerId) {
      limitations.push(
        `MusicBrainz artist links to Deezer artist ${artist.deezerArtistId}, not ${input.deezerId}; the identity match was rejected.`,
      );
      return { artist, releases: [], sources: uniqueSources(sources), limitations };
    }

    if (this.discogs.isConfigured()) {
      try {
        const discogsArtist = await this.resolveDiscogsArtist(input);
        if (discogsArtist) {
          const discogsReleases = await this.cache.get(
            `discogs:artist:${discogsArtist.externalId}:releases`,
            () => this.discogs.getArtistReleases(discogsArtist.externalId, 25),
          );
          // Identifier bridge: Discogs release identifiers publish MBIDs. Only attach
          // Discogs catalogue facts when they confirm the resolved MusicBrainz artist,
          // or when the caller explicitly supplied a Discogs artist id.
          const bridgedByMbids = artist !== null && bridgedMbids(discogsReleases).has(artist.externalId);
          const explicitDiscogsId = input.discogsId !== undefined;
          if (bridgedByMbids || explicitDiscogsId) {
            releases = discogsReleases;
            sources.push(discogsArtist.source, ...discogsReleases.map((release) => release.source));
            if (artist === null && explicitDiscogsId) artist = discogsArtist;
          } else {
            limitations.push(
              'Discogs artist was resolved by exact name but has no MusicBrainz identifier bridge; its catalogue data was not attached.',
            );
          }
        }
      } catch (error) {
        limitations.push(`Discogs lookup unavailable: ${errorMessage(error)}`);
      }
    } else {
      limitations.push('Discogs is disabled or missing credentials; its catalogue data was not used.');
    }

    if (artist) {
      try {
        const mbReleases = await this.cache.get(`musicbrainz:artist:${artist.externalId}:release-groups`, () =>
          this.musicBrainz.getReleaseGroups(artist!.externalId, 25),
        );
        releases = [...releases, ...mbReleases];
        sources.push(...mbReleases.map((release) => release.source));
      } catch (error) {
        limitations.push(`MusicBrainz release groups unavailable: ${errorMessage(error)}`);
      }
    }

    limitations.push(...EXTERNAL_LIMITATIONS);
    if (!artist && releases.length === 0) return null;
    return { artist, releases, sources: uniqueSources(sources), limitations };
  }

  /** Seed-artist LB radio (MBID based), explicitly distinct from user listening-history CF. */
  async getSeedArtistRadio(
    mbid: string,
    options: { mode?: ExternalRadioMode; maxSimilarArtists?: number; maxRecordingsPerArtist?: number } = {},
  ): Promise<SeedArtistRadioResult> {
    const mode = options.mode ?? 'medium';
    const recommendations = await this.cache.get(
      `listenbrainz:radio:${mbid}:${mode}:${options.maxSimilarArtists ?? 3}:${options.maxRecordingsPerArtist ?? 2}`,
      () => this.listenBrainz.getSeedArtistRadio(mbid, options),
    );
    return {
      kind: 'listenbrainz-seed-artist-radio',
      seedMbid: mbid,
      mode,
      recommendations,
      sources: uniqueSources(recommendations.flatMap((item) => item.sources)),
      limitations: [
        'These are seed-artist LB radio similarities for a MusicBrainz artist ID, not recommendations derived from a ListenBrainz user\'s listening history.',
        ...EXTERNAL_LIMITATIONS,
      ],
    };
  }

  /** User listening-history CF, never mixed with seed-artist radio or Deezer taste scores. */
  async getUserHistoryRecommendations(
    userName: string,
    count = 10,
    offset = 0,
  ): Promise<UserHistoryRecommendations> {
    return this.cache.get(`listenbrainz:cf:${userName}:${count}:${offset}`, () =>
      this.listenBrainz.getUserHistoryRecommendations(userName, count, offset),
    );
  }

  /**
   * Computes additive external signals for Deezer taste candidates.
   * Only identifier-backed evidence contributes to rankingBonus; provider errors are
   * collected as limitations instead of failing the Deezer recommendation request.
   */
  async annotateCandidateSignals(
    profile: TasteProfileData,
    candidates: ScoredTasteCandidate[],
    options: { listenbrainzUser?: string } = {},
  ): Promise<ExternalAnnotationResult> {
    const signals = new Map<number, ExternalCandidateSignals>();
    const notes: string[] = [];

    let userHistory: UserHistoryRecommendations | null = null;
    if (options.listenbrainzUser) {
      try {
        userHistory = await this.getUserHistoryRecommendations(options.listenbrainzUser, 10, 0);
        notes.push(
          `ListenBrainz user-history CF for "${options.listenbrainzUser}" is returned separately and does not affect Deezer taste scores.`,
        );
      } catch (error) {
        notes.push(`ListenBrainz user-history CF unavailable: ${errorMessage(error)}`);
      }
    }

    if (!this.musicBrainz.isConfigured() || candidates.length === 0) {
      return { signals, userHistory, status: this.getStatus(), notes };
    }

    try {
      const seedArtists = await Promise.all(
        profile.artists.slice(0, this.maxAnnotatedSeeds).map(async (seed) => {
          try {
            return await this.resolveMusicBrainzArtist({ name: seed.artist.name, deezerId: seed.artist.id });
          } catch (error) {
            notes.push(`MusicBrainz lookup for "${seed.artist.name}" unavailable: ${errorMessage(error)}`);
            return null;
          }
        }),
      );
      const seedMbids = new Set(seedArtists.filter((a): a is NormalizedArtist => a !== null).map((a) => a.externalId));
      const seedTags = new Set<string>();
      for (const artist of seedArtists) {
        if (!artist) continue;
        for (const tag of normalizeTagNames([...artist.genres, ...artist.tags])) seedTags.add(tag);
      }
      const seedLabels = await this.collectBridgedDiscogsLabels(seedArtists, notes);

      const selectedCandidates = candidates.slice(0, this.maxAnnotatedCandidates);
      const candidateArtists = await Promise.all(
        selectedCandidates.map(async (candidate) => {
          try {
            return await this.resolveMusicBrainzArtist({
              name: candidate.artist.name,
              deezerId: candidate.artist.id,
            });
          } catch (error) {
            notes.push(`MusicBrainz lookup for "${candidate.artist.name}" unavailable: ${errorMessage(error)}`);
            return null;
          }
        }),
      );

      const radioMatches = new Map<string, ExternalArtistRecommendation>();
      const firstSeedMbid = [...seedMbids][0];
      if (firstSeedMbid && this.listenBrainz.isConfigured()) {
        try {
          const radio = await this.getSeedArtistRadio(firstSeedMbid, {
            mode: 'medium',
            maxSimilarArtists: 5,
            maxRecordingsPerArtist: 1,
          });
          for (const item of radio.recommendations) radioMatches.set(item.artist.externalId, item);
        } catch (error) {
          notes.push(`ListenBrainz LB radio unavailable: ${errorMessage(error)}`);
        }
      }

      const topCandidateLabels = this.discogs.isConfigured()
        ? await this.collectBridgedDiscogsLabels(candidateArtists.slice(0, 2), notes)
        : new Set<string>();

      selectedCandidates.forEach((candidate, index) => {
        const artist = candidateArtists[index];
        if (!artist) return;
        const sharedLabels = [...topCandidateLabels]
          .filter((label) => seedLabels.has(label))
          .sort();
        const signal = this.buildSignals(artist, { seedMbids, seedTags, radioMatches, sharedLabels });
        if (signal) signals.set(candidate.artist.id, signal);
      });
    } catch (error) {
      notes.push(`External signal enrichment skipped: ${errorMessage(error)}`);
    }

    return { signals, userHistory, status: this.getStatus(), notes };
  }

  private async resolveMusicBrainzArtist(input: {
    name?: string;
    mbid?: string;
    deezerId?: number;
  }): Promise<NormalizedArtist | null> {
    const artist = input.mbid
      ? await this.cache.get(`musicbrainz:artist:${input.mbid}`, () => this.musicBrainz.getArtistDetail(input.mbid!))
      : input.name?.trim()
        ? await this.resolveByExactName(input.name)
        : null;
    if (!artist) return null;
    if (input.deezerId !== undefined && artist.deezerArtistId !== null && artist.deezerArtistId !== input.deezerId) {
      return null;
    }
    return artist;
  }

  private async resolveByExactName(name: string): Promise<NormalizedArtist | null> {
    const found = await this.cache.get(`musicbrainz:search:${normalizeExactName(name)}`, () =>
      this.musicBrainz.searchArtist(name),
    );
    if (!found) return null;
    return this.cache.get(`musicbrainz:artist:${found.externalId}`, () =>
      this.musicBrainz.getArtistDetail(found.externalId),
    );
  }

  private async resolveDiscogsArtist(input: {
    name?: string;
    discogsId?: string | number;
  }): Promise<NormalizedArtist | null> {
    if (input.discogsId !== undefined) {
      return this.cache.get(`discogs:artist:${input.discogsId}`, () => this.discogs.getArtist(input.discogsId!));
    }
    if (!input.name?.trim()) return null;
    return this.cache.get(`discogs:search:${normalizeExactName(input.name)}`, () =>
      this.discogs.searchArtist(input.name!),
    );
  }

  private async collectBridgedDiscogsLabels(
    artists: Array<NormalizedArtist | null>,
    notes: string[],
  ): Promise<Set<string>> {
    const labels = new Set<string>();
    if (!this.discogs.isConfigured()) return labels;
    for (const artist of artists) {
      if (!artist) continue;
      try {
        const discogsArtist = await this.cache.get(`discogs:search:${normalizeExactName(artist.name)}`, () =>
          this.discogs.searchArtist(artist.name),
        );
        if (!discogsArtist) continue;
        const releases = await this.cache.get(`discogs:artist:${discogsArtist.externalId}:releases`, () =>
          this.discogs.getArtistReleases(discogsArtist.externalId, 25),
        );
        if (!bridgedMbids(releases).has(artist.externalId)) continue;
        for (const release of releases) {
          for (const label of release.labels) labels.add(normalizeExactName(label));
        }
      } catch (error) {
        notes.push(`Discogs label lookup for "${artist.name}" unavailable: ${errorMessage(error)}`);
      }
    }
    return labels;
  }

  private buildSignals(
    candidate: NormalizedArtist,
    context: {
      seedMbids: Set<string>;
      seedTags: Set<string>;
      radioMatches: Map<string, ExternalArtistRecommendation>;
      sharedLabels: string[];
    },
  ): ExternalCandidateSignals | null {
    const reasons: string[] = [];
    const sources: SourceAttribution[] = [candidate.source];
    const relationships = candidate.relationships.filter((relation) => context.seedMbids.has(relation.targetId));
    const tagNames = normalizeTagNames([...candidate.genres, ...candidate.tags]);
    const sharedTags = [...tagNames].filter((tag) => context.seedTags.has(tag)).sort();
    const tagOverlap = tagNames.size > 0 && context.seedTags.size > 0
      ? sharedTags.length / new Set([...tagNames, ...context.seedTags]).size
      : null;
    const radio = context.radioMatches.get(candidate.externalId) ?? null;
    const releaseEvidence: string[] = [];

    let bonus = 0;
    if (relationships.length > 0) {
      bonus += 0.05;
      for (const relation of relationships) {
        reasons.push(`MusicBrainz ${relation.kind} relationship to a profile artist (${relation.targetName})`);
        sources.push(relation.source);
      }
    }
    if (sharedTags.length > 0) {
      bonus += 0.04 * (tagOverlap ?? 0);
      reasons.push(`Shared MusicBrainz genre/tag: ${sharedTags.slice(0, 3).join(', ')}`);
      sources.push(...candidate.genres.map((tag) => tag.source), ...candidate.tags.map((tag) => tag.source));
    }
    if (context.sharedLabels.length > 0) {
      bonus += 0.03;
      reasons.push(`Shared Discogs label (identifier bridged): ${context.sharedLabels.slice(0, 3).join(', ')}`);
      sources.push({ provider: 'discogs', label: 'Data provided by Discogs (label)', license: 'CC0 catalogue data' });
    }
    if (radio) {
      bonus += 0.03;
      reasons.push(`ListenBrainz LB radio (medium) similarity for seed artist MBID ${radio.artist.externalId}`);
      sources.push(...radio.sources);
      if (radio.listenCount !== null) {
        releaseEvidence.push(`ListenBrainz community listen total: ${radio.listenCount} (activity, not obscurity)`);
      }
    }

    bonus = Math.min(0.15, Math.max(0, bonus));
    if (bonus === 0 && reasons.length === 0) return null;
    return {
      tagOverlap: tagOverlap === null ? null : Math.round(tagOverlap * 1000) / 1000,
      sharedTags,
      sharedLabels: context.sharedLabels,
      relationships,
      releaseEvidence,
      communityListenCount: radio?.listenCount ?? null,
      rankingBonus: Math.round(bonus * 1000) / 1000,
      reasons,
      sources: uniqueSources(sources),
    };
  }
}

export const externalDiscoveryService = new ExternalDiscoveryService();
