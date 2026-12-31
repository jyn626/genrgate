import { isMbid } from '../discovery/external-identity';
import {
  ExternalArtistRecommendation,
  ExternalNameTag,
  ExternalRadioMode,
  ExternalRelationship,
  NormalizedArtist,
  NormalizedRecording,
  ProviderStatus,
  SourceAttribution,
  UserHistoryRecommendations,
} from '../types/external.types';
import { ExternalHttpClient, ExternalServiceError, asNonEmptyString, asRecord, parsePositiveIntEnv } from './external-http';

const LIMITATIONS = [
  'ListenBrainz public read endpoints need a descriptive User-Agent and at most 1 request per second. A LISTENBRAINZ_TOKEN is optional (it can give relaxed rate limits).',
  'User-history collaborative filtering (GET /1/cf/recommendation/user/:name/recording) uses that ListenBrainz account\'s listening history. It is a different source from seed-artist LB radio (/1/lb-radio/artist/:mbid) and is never mixed or presented as the same thing.',
  'LB radio responses expose similar artist MBIDs and community listen totals. Listen totals are community activity counts, never an obscurity or underground rating.',
  'Artist and recording genres/tags come from community-contributed MusicBrainz tags via the metadata endpoint. Missing tags or metadata stay missing and produce no ranking bonus.',
  'Public ListenBrainz listen data is CC0. The CF endpoint is marked experimental by ListenBrainz and may change or have no model for a given user.',
];

const DEFAULT_USER_AGENT = 'genrgate/1.0 ( https://github.com/jyn626 )';
const RADIO_MODES: readonly ExternalRadioMode[] = ['easy', 'medium', 'hard'];
const USERNAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;

export interface ListenBrainzServiceOptions {
  enabled?: boolean;
  token?: string;
  baseUrl?: string;
  userAgent?: string;
  timeoutMs?: number;
  minIntervalMs?: number;
  client?: ExternalHttpClient;
}

function sourceFor(label: string, url?: string): SourceAttribution {
  return {
    provider: 'listenbrainz',
    label,
    ...(url ? { url } : {}),
    license: 'CC0 public listen data and MusicBrainz metadata',
  };
}

function extractDeezerArtistId(rels: unknown): number | null {
  const record = asRecord(rels);
  if (!record) return null;
  for (const value of Object.values(record)) {
    if (typeof value !== 'string') continue;
    const match = /^https?:\/\/(?:www\.)?deezer\.com\/(?:[a-z]{2}\/)?artist\/(\d+)(?:\?|$)/i.exec(value.trim());
    if (match) return Number(match[1]);
  }
  return null;
}

function parseMetadataTags(value: unknown, source: SourceAttribution): {
  genres: ExternalNameTag[];
  tags: ExternalNameTag[];
} {
  const genres: ExternalNameTag[] = [];
  const tags: ExternalNameTag[] = [];
  if (!Array.isArray(value)) return { genres, tags };
  for (const entry of value) {
    const record = asRecord(entry);
    if (!record) continue;
    const name = asNonEmptyString(record.tag);
    const count = typeof record.count === 'number' ? record.count : 0;
    if (!name || count <= 0) continue;
    const tag = { name, count, source };
    if (isMbid(record.genre_mbid)) genres.push(tag);
    else tags.push(tag);
  }
  return { genres, tags };
}

function parseMetadataArtist(payload: unknown, mbid: string): NormalizedArtist | null {
  const record = asRecord(payload);
  const artistCredit = asRecord(record?.artist);
  const members = Array.isArray(artistCredit?.artists) ? artistCredit.artists : [];
  const entry = members.find((item) => asRecord(item)?.artist_mbid === mbid) ?? (members.length === 1 ? members[0] : undefined);
  const member = asRecord(entry);
  const name = asNonEmptyString(member?.name) ?? asNonEmptyString(artistCredit?.name);
  if (!name) return null;
  const rels = asRecord(member?.rels);
  const urls = rels
    ? Object.values(rels).filter((value): value is string => typeof value === 'string')
    : [];
  const source = sourceFor('ListenBrainz artist metadata (MusicBrainz)', `https://listenbrainz.org/artist/${mbid}`);
  const tagBlock = asRecord(asRecord(record?.tag)?.artist);
  const collectedGenres: ExternalNameTag[] = [];
  const collectedTags: ExternalNameTag[] = [];
  if (Array.isArray(tagBlock)) {
    for (const item of tagBlock) {
      const tagRecord = asRecord(item);
      if (!tagRecord || !isMbid(tagRecord.artist_mbid) || tagRecord.artist_mbid !== mbid) continue;
      const nameTag = asNonEmptyString(tagRecord.tag);
      const count = typeof tagRecord?.count === 'number' ? tagRecord.count : 0;
      if (!nameTag || count <= 0) continue;
      const tag = { name: nameTag, count, source };
      if (isMbid(tagRecord.genre_mbid)) collectedGenres.push(tag);
      else collectedTags.push(tag);
    }
  }
  return {
    provider: 'listenbrainz',
    externalId: mbid,
    name,
    disambiguation: null,
    country: asNonEmptyString(member?.area),
    beginYear: typeof member?.begin_year === 'number' ? member.begin_year : null,
    genres: collectedGenres,
    tags: collectedTags,
    relationships: [],
    urls,
    deezerArtistId: extractDeezerArtistId(rels),
    source,
  };
}

function parseMetadataRecording(mbid: string, payload: unknown): NormalizedRecording | null {
  const record = asRecord(payload);
  if (!record) return null;
  const recording = asRecord(record.recording);
  const title = asNonEmptyString(recording?.name);
  if (!title) return null;
  const source = sourceFor('ListenBrainz recording metadata (MusicBrainz)', `https://listenbrainz.org/recording/${mbid}`);
  const artistCredit = asRecord(record?.artist);
  const artists = Array.isArray(artistCredit?.artists) ? artistCredit.artists : [];
  const firstArtist = asRecord(artists[0]);
  const artistId = isMbid(firstArtist?.artist_mbid) ? firstArtist.artist_mbid : null;
  const release = asRecord(record?.release);
  const year = typeof release?.year === 'number' ? String(release.year) : null;
  const date = asNonEmptyString(recording?.first_release_date) ?? year;
  const tags = asRecord(record?.tag);
  const recordingTags = parseMetadataTags(tags?.recording, source);
  return {
    provider: 'listenbrainz',
    externalId: mbid,
    title,
    artistId,
    artistName: asNonEmptyString(firstArtist?.name) ?? asNonEmptyString(artistCredit?.name),
    isrcs: Array.isArray(recording?.isrcs)
      ? recording.isrcs.filter((value): value is string => typeof value === 'string')
      : [],
    date,
    genres: recordingTags.genres,
    listenCount: null,
    cfScore: null,
    source,
  };
}

function parseRadioResponse(
  payload: unknown,
  mode: ExternalRadioMode,
): ExternalArtistRecommendation[] {
  const root = asRecord(payload);
  if (!root) {
    throw new ExternalServiceError('Invalid ListenBrainz radio response', 'INVALID_RESPONSE', 502, 'listenbrainz');
  }
  const recommendations: ExternalArtistRecommendation[] = [];
  for (const [artistMbid, rawItems] of Object.entries(root)) {
    if (!isMbid(artistMbid) || !Array.isArray(rawItems)) continue;
    const source = sourceFor(
      `ListenBrainz LB radio (${mode}) similar artist`,
      `https://listenbrainz.org/artist/${artistMbid}`,
    );
    const recordings: NormalizedRecording[] = [];
    const listenCounts: number[] = [];
    for (const raw of rawItems) {
      const item = asRecord(raw);
      const recordingMbid = asNonEmptyString(item?.recording_mbid);
      if (!isMbid(recordingMbid)) continue;
      const listenCount = typeof item?.total_listen_count === 'number' ? item.total_listen_count : null;
      if (listenCount !== null) listenCounts.push(listenCount);
      recordings.push({
        provider: 'listenbrainz',
        externalId: recordingMbid,
        title: '',
        artistId: artistMbid,
        artistName: asNonEmptyString(item?.similar_artist_name),
        isrcs: [],
        date: null,
        genres: [],
        listenCount,
        cfScore: null,
        source: sourceFor('ListenBrainz LB radio recording', `https://listenbrainz.org/recording/${recordingMbid}`),
      });
    }
    const name = asNonEmptyString(asRecord(rawItems[0])?.similar_artist_name);
    if (!name) continue;
    const relationship: ExternalRelationship = {
      provider: 'listenbrainz',
      kind: 'lb-radio-similar-artist',
      targetId: artistMbid,
      targetName: name,
      strength: null,
      source,
    };
    const artist: NormalizedArtist = {
      provider: 'listenbrainz',
      externalId: artistMbid,
      name,
      disambiguation: null,
      country: null,
      beginYear: null,
      genres: [],
      tags: [],
      relationships: [relationship],
      urls: [],
      source,
    };
    recommendations.push({
      artist,
      listenCount: listenCounts.length > 0 ? listenCounts.reduce((a, b) => a + b, 0) : null,
      recordings,
      sources: [source],
    });
  }
  return recommendations;
}

/** Optional ListenBrainz integration. Never mandatory; CF and seed-artist radio are kept separate. */
export class ListenBrainzService {
  readonly provider = 'listenbrainz' as const;
  private readonly enabled: boolean;
  private readonly client: ExternalHttpClient;

  constructor(options: ListenBrainzServiceOptions = {}) {
    this.enabled = options.enabled ?? process.env.LISTENBRAINZ_ENABLED !== 'false';
    this.client =
      options.client ??
      new ExternalHttpClient({
        provider: 'listenbrainz',
        baseUrl: options.baseUrl ?? process.env.LISTENBRAINZ_BASE_URL ?? 'https://api.listenbrainz.org',
        userAgent: options.userAgent ?? process.env.LISTENBRAINZ_USER_AGENT ?? DEFAULT_USER_AGENT,
        timeoutMs: options.timeoutMs ?? parsePositiveIntEnv(process.env.LISTENBRAINZ_TIMEOUT_MS, 5000),
        minIntervalMs: options.minIntervalMs ?? parsePositiveIntEnv(process.env.LISTENBRAINZ_MIN_INTERVAL_MS, 1100),
        headers: options.token || process.env.LISTENBRAINZ_TOKEN
          ? { Authorization: `Token ${(options.token ?? process.env.LISTENBRAINZ_TOKEN ?? '').trim()}` }
          : undefined,
      });
  }

  isConfigured(): boolean {
    return this.enabled;
  }

  getStatus(): ProviderStatus {
    const state = this.client.getStatus();
    return {
      provider: this.provider,
      enabled: this.enabled,
      configured: this.enabled,
      available: this.enabled && state.lastError === null && Date.now() >= state.throttledUntilMs,
      authentication: 'none',
      rateLimit: '1 request per second per client; descriptive User-Agent required; optional LISTENBRAINZ_TOKEN can relax limits',
      license: 'CC0 public listen data and MusicBrainz metadata',
      attribution: 'ListenBrainz (MetaBrainz Foundation)',
      limitations: LIMITATIONS,
      lastError: state.lastError,
      lastSuccessAt: state.lastSuccessAt,
    };
  }

  /** Seed-artist LB radio: similar artists for a MusicBrainz artist ID, NOT a user's listening history. */
  async getSeedArtistRadio(
    mbid: string,
    options: { mode?: ExternalRadioMode; maxSimilarArtists?: number; maxRecordingsPerArtist?: number } = {},
  ): Promise<ExternalArtistRecommendation[]> {
    if (!this.enabled) return [];
    if (!isMbid(mbid)) throw new Error('A valid MusicBrainz artist MBID is required');
    const mode = options.mode ?? 'medium';
    if (!RADIO_MODES.includes(mode)) throw new Error('mode must be easy, medium, or hard');
    const maxSimilarArtists = Math.min(10, Math.max(1, options.maxSimilarArtists ?? 3));
    const maxRecordingsPerArtist = Math.min(5, Math.max(1, options.maxRecordingsPerArtist ?? 2));
    const params = new URLSearchParams({
      mode,
      max_similar_artists: String(maxSimilarArtists),
      max_recordings_per_artist: String(maxRecordingsPerArtist),
      pop_begin: '0',
      pop_end: '100',
    });
    return this.client.getJson(`1/lb-radio/artist/${mbid}?${params.toString()}`, (payload) =>
      parseRadioResponse(payload, mode),
    );
  }

  /** Fetches MusicBrainz-backed metadata (artist, release, tags, ISRCs) for recording MBIDs. */
  async getRecordingMetadata(mbids: string[]): Promise<{
    recordings: NormalizedRecording[];
    artists: NormalizedArtist[];
  }> {
    const valid = [...new Set(mbids.map((mbid) => mbid.trim().toLowerCase()).filter(isMbid))].slice(0, 25);
    if (!this.enabled || valid.length === 0) return { recordings: [], artists: [] };
    const params = new URLSearchParams({
      recording_mbids: valid.join(','),
      inc: 'artist tag release',
    });
    return this.client.getJson(`1/metadata/recording/?${params.toString()}`, (payload) => {
      const root = asRecord(payload);
      if (!root) {
        throw new ExternalServiceError('Invalid ListenBrainz metadata response', 'INVALID_RESPONSE', 502, 'listenbrainz');
      }
      const recordings: NormalizedRecording[] = [];
      const artists: NormalizedArtist[] = [];
      const seenArtists = new Set<string>();
      for (const [mbid, raw] of Object.entries(root)) {
        if (!isMbid(mbid)) continue;
        const recording = parseMetadataRecording(mbid, raw);
        if (recording) recordings.push(recording);
        const artistId = recording?.artistId;
        if (artistId && !seenArtists.has(artistId)) {
          const artist = parseMetadataArtist(raw, artistId);
          if (artist) {
            seenArtists.add(artist.externalId);
            artists.push(artist);
          }
        }
      }
      return { recordings, artists };
    });
  }

  /** User-history collaborative filtering. Requires a real ListenBrainz username; never uses seed artists. */
  async getUserHistoryRecommendations(
    userName: string,
    count = 10,
    offset = 0,
  ): Promise<UserHistoryRecommendations> {
    if (!this.enabled) {
      return {
        kind: 'listenbrainz-user-history-cf',
        userName,
        modelId: null,
        lastUpdated: null,
        recordings: [],
        sources: [],
        limitations: ['ListenBrainz is disabled; no user-history recommendations are available.'],
      };
    }
    const cleanUser = userName.trim();
    if (!USERNAME_RE.test(cleanUser) || cleanUser.includes('..')) {
      throw new Error('Invalid ListenBrainz username');
    }
    const limit = Math.min(25, Math.max(1, Math.floor(count)));
    const start = Math.max(0, Math.floor(offset));
    const params = new URLSearchParams({ count: String(limit), offset: String(start) });
    const payload = await this.client.getJson(`1/cf/recommendation/user/${encodeURIComponent(cleanUser)}/recording?${params.toString()}`, (raw) => {
      const root = asRecord(raw);
      const body = asRecord(root?.payload);
      if (!body || !Array.isArray(body.mbids)) {
        throw new ExternalServiceError('Invalid ListenBrainz CF response', 'INVALID_RESPONSE', 502, 'listenbrainz');
      }
      return {
        mbids: body.mbids,
        modelId: asNonEmptyString(body.model_id),
        lastUpdated: typeof body.last_updated === 'number'
          ? new Date(body.last_updated * 1000).toISOString()
          : null,
      };
    });

    const cfItems = payload.mbids
      .map((entry) => {
        const record = asRecord(entry);
        const mbid = asNonEmptyString(record?.recording_mbid);
        const score = typeof record?.score === 'number' ? record.score : null;
        return mbid && isMbid(mbid) && score !== null ? { mbid, score } : null;
      })
      .filter((item): item is { mbid: string; score: number } => item !== null);

    const metadata = await this.getRecordingMetadata(cfItems.map((item) => item.mbid));
    const byMbid = new Map(metadata.recordings.map((recording) => [recording.externalId, recording]));
    const source = sourceFor(
      'ListenBrainz user-history collaborative filtering',
      `https://listenbrainz.org/user/${encodeURIComponent(cleanUser)}/recommendations`,
    );
    const limitations = [...LIMITATIONS];
    if (cfItems.length === 0) {
      limitations.push(`ListenBrainz has no collaborative-filtering recordings for "${cleanUser}" right now.`);
    }
    if (metadata.recordings.length < cfItems.length) {
      limitations.push('MusicBrainz metadata was not available for every recommended recording MBID; those entries were omitted rather than guessed.');
    }
    return {
      kind: 'listenbrainz-user-history-cf',
      userName: cleanUser,
      modelId: payload.modelId,
      lastUpdated: payload.lastUpdated,
      recordings: cfItems
        .map((item) => {
          const base = byMbid.get(item.mbid);
          return base ? { ...base, cfScore: item.score, source } : null;
        })
        .filter((item): item is NormalizedRecording & { cfScore: number } => item !== null),
      sources: [source],
      limitations,
    };
  }
}

export const listenBrainzService = new ListenBrainzService();
