import {
  ExternalNameTag,
  ExternalRelationship,
  NormalizedArtist,
  NormalizedRecording,
  NormalizedRelease,
  ProviderStatus,
  SourceAttribution,
} from '../types/external.types';
import { findUniqueExactNameMatch, isMbid, yearOfDate } from '../discovery/external-identity';
import { ExternalHttpClient, ExternalServiceError, asNonEmptyString, asRecord, parsePositiveIntEnv } from './external-http';

const LIMITATIONS = [
  'MusicBrainz read endpoints are free for non-commercial use with a descriptive User-Agent and at most 1 request per second per client. Global 503 rate limiting can make data temporarily unavailable.',
  'Community genres and tags are user-contributed votes, not measured audio features. Only tags and genres with a positive vote count are used.',
  'Artist relationships are editorial links (influence, membership, collaboration), not a popularity or obscurity score.',
  'MusicBrainz core metadata is CC0; supplementary data and the Live Data Feed carry separate MetaBrainz terms.',
];

const DEFAULT_USER_AGENT = 'genrgate/1.0 ( https://github.com/jyn626 )';
const DEEZER_ARTIST_URL_RE = /^https?:\/\/(?:www\.)?deezer\.com\/(?:[a-z]{2}\/)?artist\/(\d+)(?:\?|$)/i;
const RELATIONSHIP_KINDS: Record<string, number> = {
  'influenced by': 0.55,
  influenced: 0.45,
  collaboration: 0.4,
  'member of band': 0.45,
  'band member': 0.45,
  'founded by': 0.35,
  'original band': 0.35,
};

export interface MusicBrainzServiceOptions {
  enabled?: boolean;
  baseUrl?: string;
  userAgent?: string;
  timeoutMs?: number;
  minIntervalMs?: number;
  client?: ExternalHttpClient;
}

function sourceFor(label: string, url?: string): SourceAttribution {
  return {
    provider: 'musicbrainz',
    label,
    ...(url ? { url } : {}),
    license: 'CC0 core data (non-commercial API use)',
  };
}

function luceneEscape(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function parseNamedTags(value: unknown, source: SourceAttribution): ExternalNameTag[] {
  if (!Array.isArray(value)) return [];
  const tags: ExternalNameTag[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    const name = asNonEmptyString(record?.name);
    const count = typeof record?.count === 'number' ? record.count : 0;
    if (name && count > 0) {
      tags.push({ name, count, source });
    }
  }
  return tags;
}

function parseArtistCredit(value: unknown): { id: string | null; name: string } | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  for (const entry of value) {
    const record = asRecord(entry);
    const artist = asRecord(record?.artist);
    const name = asNonEmptyString(artist?.name ?? record?.name);
    if (name) return { id: asNonEmptyString(artist?.id), name };
  }
  return null;
}

function parseRelations(value: unknown, source: SourceAttribution): ExternalRelationship[] {
  if (!Array.isArray(value)) return [];
  const relationships: ExternalRelationship[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    if (record?.['target-type'] !== 'artist') continue;
    const kind = asNonEmptyString(record.type);
    const target = asRecord(record.artist);
    const targetId = asNonEmptyString(target?.id);
    const targetName = asNonEmptyString(target?.name);
    if (!kind || !(kind in RELATIONSHIP_KINDS) || !targetId || !targetName) continue;
    relationships.push({
      provider: 'musicbrainz',
      kind,
      targetId,
      targetName,
      strength: RELATIONSHIP_KINDS[kind],
      source,
    });
  }
  return relationships;
}

function parseArtistUrls(value: unknown): { urls: string[]; deezerArtistId: number | null } {
  if (!Array.isArray(value)) return { urls: [], deezerArtistId: null };
  const urls: string[] = [];
  let deezerArtistId: number | null = null;
  for (const entry of value) {
    const record = asRecord(entry);
    if (record?.['target-type'] !== 'url') continue;
    const url = asNonEmptyString(asRecord(record.url)?.resource);
    if (!url) continue;
    urls.push(url);
    const match = DEEZER_ARTIST_URL_RE.exec(url);
    if (match) deezerArtistId = Number(match[1]);
  }
  return { urls: [...new Set(urls)], deezerArtistId };
}

function parseArtist(
  payload: unknown,
  includeDetail: boolean,
  source: SourceAttribution,
): NormalizedArtist | null {
  const record = asRecord(payload);
  if (!record) return null;
  const id = asNonEmptyString(record.id);
  const name = asNonEmptyString(record.name);
  if (!id || !name || !isMbid(id)) return null;
  const detailSource = sourceFor(
    'MusicBrainz artist genres, tags, relationships, and URL links',
    `https://musicbrainz.org/artist/${id}`,
  );
  const area = asRecord(record.area);
  const parsedUrls = includeDetail ? parseArtistUrls(record.relations) : { urls: [], deezerArtistId: null };
  return {
    provider: 'musicbrainz',
    externalId: id,
    name,
    disambiguation: asNonEmptyString(record.disambiguation),
    country: asNonEmptyString(record.country) ?? asNonEmptyString(area?.name),
    beginYear: yearOfDate(asNonEmptyString(asRecord(record['life-span'])?.begin)),
    genres: includeDetail ? parseNamedTags(record.genres, detailSource) : [],
    tags: includeDetail ? parseNamedTags(record.tags, detailSource) : [],
    relationships: includeDetail ? parseRelations(record.relations, detailSource) : [],
    urls: parsedUrls.urls,
    deezerArtistId: parsedUrls.deezerArtistId,
    source: sourceFor('MusicBrainz artist', `https://musicbrainz.org/artist/${id}`),
  };
}

function parseReleaseGroup(payload: unknown, source: SourceAttribution): NormalizedRelease | null {
  const record = asRecord(payload);
  if (!record) return null;
  const id = asNonEmptyString(record.id);
  const title = asNonEmptyString(record.title);
  if (!id || !title || !isMbid(id)) return null;
  const secondary = Array.isArray(record['secondary-types'])
    ? record['secondary-types'].filter((item): item is string => typeof item === 'string')
    : [];
  return {
    provider: 'musicbrainz',
    externalId: id,
    title,
    artistId: null,
    artistName: null,
    date: asNonEmptyString(record['first-release-date']),
    primaryType: asNonEmptyString(record['primary-type']),
    secondaryTypes: secondary,
    status: null,
    labels: [],
    genres: parseNamedTags(record.genres, source),
    formats: [],
    country: null,
    source: sourceFor('MusicBrainz release group', `https://musicbrainz.org/release-group/${id}`),
  };
}

function parseRelease(payload: unknown): NormalizedRelease | null {
  const record = asRecord(payload);
  if (!record) return null;
  const id = asNonEmptyString(record.id);
  const title = asNonEmptyString(record.title);
  if (!id || !title || !isMbid(id)) return null;
  const labels: string[] = [];
  if (Array.isArray(record['label-info'])) {
    for (const entry of record['label-info']) {
      const label = asNonEmptyString(asRecord(asRecord(entry)?.label)?.name);
      if (label) labels.push(label);
    }
  }
  const formats: string[] = [];
  if (Array.isArray(record.media)) {
    for (const entry of record.media) {
      const format = asNonEmptyString(asRecord(entry)?.format);
      if (format) formats.push(format);
    }
  }
  return {
    provider: 'musicbrainz',
    externalId: id,
    title,
    artistId: null,
    artistName: null,
    date: asNonEmptyString(record.date),
    primaryType: null,
    secondaryTypes: [],
    status: asNonEmptyString(record.status),
    labels: [...new Set(labels)],
    genres: [],
    formats: [...new Set(formats)],
    country: asNonEmptyString(record.country),
    source: sourceFor('MusicBrainz release labels', `https://musicbrainz.org/release/${id}`),
  };
}

function parseRecording(payload: unknown): NormalizedRecording | null {
  const record = asRecord(payload);
  if (!record) return null;
  const id = asNonEmptyString(record.id);
  const title = asNonEmptyString(record.title);
  if (!id || !title || !isMbid(id)) return null;
  const credit = parseArtistCredit(record['artist-credit']);
  const source = sourceFor('MusicBrainz recording', `https://musicbrainz.org/recording/${id}`);
  return {
    provider: 'musicbrainz',
    externalId: id,
    title,
    artistId: credit?.id ?? null,
    artistName: credit?.name ?? null,
    isrcs: Array.isArray(record.isrcs)
      ? record.isrcs.filter((value): value is string => typeof value === 'string')
      : [],
    date: asNonEmptyString(record['first-release-date']),
    genres: parseNamedTags(record.genres, source),
    listenCount: null,
    cfScore: null,
    source,
  };
}

/** Optional MusicBrainz Web Service v2 integration (read only, no API key). */
export class MusicBrainzService {
  readonly provider = 'musicbrainz' as const;
  private readonly enabled: boolean;
  private readonly client: ExternalHttpClient;

  constructor(options: MusicBrainzServiceOptions = {}) {
    this.enabled = options.enabled ?? process.env.MUSICBRAINZ_ENABLED !== 'false';
    this.client =
      options.client ??
      new ExternalHttpClient({
        provider: 'musicbrainz',
        baseUrl: options.baseUrl ?? process.env.MUSICBRAINZ_BASE_URL ?? 'https://musicbrainz.org/ws/2',
        userAgent: options.userAgent ?? process.env.MUSICBRAINZ_USER_AGENT ?? DEFAULT_USER_AGENT,
        timeoutMs: options.timeoutMs ?? parsePositiveIntEnv(process.env.MUSICBRAINZ_TIMEOUT_MS, 4000),
        minIntervalMs: options.minIntervalMs ?? parsePositiveIntEnv(process.env.MUSICBRAINZ_MIN_INTERVAL_MS, 1100),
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
      rateLimit: '1 request per second per client/IP, descriptive User-Agent required, 503 on global overload',
      license: 'CC0 core data (non-commercial API use)',
      attribution: 'MusicBrainz',
      limitations: LIMITATIONS,
      lastError: state.lastError,
      lastSuccessAt: state.lastSuccessAt,
    };
  }

  async searchArtist(name: string, country?: string | null): Promise<NormalizedArtist | null> {
    if (!this.enabled) return null;
    const query = `artist:"${luceneEscape(name.trim())}"`;
    const params = new URLSearchParams({ query, fmt: 'json', limit: '10' });
    const artists = await this.client.getJson(`artist?${params.toString()}`, (payload) => {
      const record = asRecord(payload);
      if (!record || !Array.isArray(record.artists)) {
        throw new ExternalServiceError('Invalid MusicBrainz artist search response', 'INVALID_RESPONSE', 502, 'musicbrainz');
      }
      return record.artists
        .map((item) => parseArtist(item, false, sourceFor('MusicBrainz artist search')))
        .filter((item): item is NormalizedArtist => item !== null);
    });
    return findUniqueExactNameMatch(artists, { name, country: country ?? null });
  }

  async getArtistDetail(mbid: string): Promise<NormalizedArtist | null> {
    if (!this.enabled || !isMbid(mbid)) return null;
    const params = new URLSearchParams({ inc: 'genres+tags+artist-rels+url-rels', fmt: 'json' });
    return this.client.getJson(`artist/${mbid}?${params.toString()}`, (payload) =>
      parseArtist(payload, true, sourceFor('MusicBrainz artist')),
    );
  }

  async getReleaseGroups(artistMbid: string, limit = 25): Promise<NormalizedRelease[]> {
    if (!this.enabled || !isMbid(artistMbid)) return [];
    const params = new URLSearchParams({
      artist: artistMbid,
      type: 'album|ep|single|broadcast|other',
      limit: String(Math.min(100, Math.max(1, limit))),
      inc: 'genres+tags',
      fmt: 'json',
    });
    return this.client.getJson(`release-group?${params.toString()}`, (payload) => {
      const record = asRecord(payload);
      if (!record || !Array.isArray(record['release-groups'])) {
        throw new ExternalServiceError('Invalid MusicBrainz release group response', 'INVALID_RESPONSE', 502, 'musicbrainz');
      }
      return record['release-groups']
        .map((item) => parseReleaseGroup(item, sourceFor('MusicBrainz release group genres')))
        .filter((item): item is NormalizedRelease => item !== null);
    });
  }

  async getReleases(artistMbid: string, limit = 25): Promise<NormalizedRelease[]> {
    if (!this.enabled || !isMbid(artistMbid)) return [];
    const params = new URLSearchParams({
      artist: artistMbid,
      limit: String(Math.min(100, Math.max(1, limit))),
      inc: 'labels',
      fmt: 'json',
    });
    return this.client.getJson(`release?${params.toString()}`, (payload) => {
      const record = asRecord(payload);
      if (!record || !Array.isArray(record.releases)) {
        throw new ExternalServiceError('Invalid MusicBrainz release response', 'INVALID_RESPONSE', 502, 'musicbrainz');
      }
      return record.releases
        .map(parseRelease)
        .filter((item): item is NormalizedRelease => item !== null);
    });
  }

  async getRecording(mbid: string): Promise<NormalizedRecording | null> {
    if (!this.enabled || !isMbid(mbid)) return null;
    const params = new URLSearchParams({ inc: 'artist-credits+isrcs+genres+tags', fmt: 'json' });
    return this.client.getJson(`recording/${mbid}?${params.toString()}`, parseRecording);
  }

  async searchRecordingByIsrc(isrc: string): Promise<NormalizedRecording | null> {
    if (!this.enabled || !isrc.trim()) return null;
    const params = new URLSearchParams({
      query: `isrc:${isrc.trim()}`,
      inc: 'artist-credits+isrcs',
      fmt: 'json',
      limit: '1',
    });
    return this.client.getJson(`recording?${params.toString()}`, (payload) => {
      const record = asRecord(payload);
      if (!record || !Array.isArray(record.recordings) || record.recordings.length === 0) return null;
      return parseRecording(record.recordings[0]);
    });
  }
}

export const musicBrainzService = new MusicBrainzService();
