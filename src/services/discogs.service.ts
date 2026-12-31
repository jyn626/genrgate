import { findUniqueExactNameMatch, extractMusicBrainzIds, yearOfDate } from '../discovery/external-identity';
import { NormalizedArtist, NormalizedRelease, ProviderStatus, SourceAttribution } from '../types/external.types';
import { ExternalHttpClient, ExternalServiceError, asIdentifier, asNonEmptyString, asRecord, parsePositiveIntEnv } from './external-http';

const LIMITATIONS = [
  'Discogs requires an authenticated user token or consumer credentials since December 2026. Without DISCOGS_TOKEN or DISCOGS_KEY/DISCOGS_SECRET, the provider stays disabled.',
  'Rate limit is 60 requests per minute per credential with a unique User-Agent. Cached responses are short lived to respect the six hour freshness rule.',
  'Only CC0 catalogue fields (artist names and notes, release titles, dates, formats, labels, genres and styles, identifiers) are used. Images, marketplace data, user data and pricing are excluded.',
  'All Discogs data must carry "Data provided by Discogs" with a link back to the Discogs page, plus the Discogs non-affiliation notice.',
  'Genres and styles are user contributed classifications, not a measure of underground status or audio similarity.',
];

const DEFAULT_USER_AGENT = 'genrgate/1.0 ( https://github.com/jyn626 )';
const DISCOGS_DISCLAIMER =
  'This application uses Discogs’ API but is not affiliated with, sponsored or endorsed by Discogs. ‘Discogs’ is a trademark of Zink Media, LLC.';

export interface DiscogsServiceOptions {
  token?: string;
  key?: string;
  secret?: string;
  enabled?: boolean;
  baseUrl?: string;
  userAgent?: string;
  timeoutMs?: number;
  minIntervalMs?: number;
  client?: ExternalHttpClient;
}

export interface NormalizedDiscogsLabel {
  id: number;
  name: string;
  uri: string | null;
  source: SourceAttribution;
}

function sourceFor(label: string, discogsUri?: string | null): SourceAttribution {
  return {
    provider: 'discogs',
    label,
    ...(discogsUri ? { url: `https://www.discogs.com${discogsUri}` } : {}),
    license: 'CC0 catalogue data; "Data provided by Discogs"',
  };
}

function splitList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return [...new Set(value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((item) => item.trim()))];
  }
  if (typeof value === 'string') {
    return [...new Set(value.split(/,\s*/).map((item) => item.trim()).filter(Boolean))];
  }
  return [];
}

function formatDate(released: unknown): string | null {
  if (typeof released === 'string' && /^\d{4}(-\d{2}(-\d{2})?)?$/.test(released.trim())) {
    return released.trim();
  }
  if (typeof released === 'number' && Number.isInteger(released) && released >= 1900 && released <= 2100) {
    return String(released);
  }
  return null;
}

function parseArtist(payload: unknown): NormalizedArtist | null {
  const record = asRecord(payload);
  const id = asIdentifier(record?.id);
  const name = asNonEmptyString(record?.name);
  if (!id || !name) return null;
  const uri = asNonEmptyString(record?.uri);
  return {
    provider: 'discogs',
    externalId: id,
    name,
    disambiguation: null,
    country: null,
    beginYear: null,
    genres: [],
    tags: [],
    relationships: [],
    urls: Array.isArray(record?.urls) ? record.urls.filter((u): u is string => typeof u === 'string') : [],
    profileText: asNonEmptyString(record?.profile) ?? undefined,
    source: sourceFor('Data provided by Discogs (artist)', uri),
  };
}

function parseArtistSearchResult(payload: unknown): NormalizedArtist | null {
  const record = asRecord(payload);
  const id = asIdentifier(record?.id);
  const name = asNonEmptyString(record?.title);
  if (!id || !name) return null;
  const uri = asNonEmptyString(record?.uri);
  return {
    provider: 'discogs',
    externalId: id,
    name,
    disambiguation: null,
    country: null,
    beginYear: null,
    genres: [],
    tags: [],
    relationships: [],
    urls: [],
    source: sourceFor('Data provided by Discogs (artist search)', uri),
  };
}

function parseRelease(payload: unknown, discogsUri?: string | null): NormalizedRelease | null {
  const record = asRecord(payload);
  const id = asIdentifier(record?.id);
  const title = asNonEmptyString(record?.title);
  if (!id || !title) return null;
  const uri = asNonEmptyString(record?.uri) ?? discogsUri ?? null;
  const artistName = asNonEmptyString(
    asRecord(Array.isArray(record?.artists) ? record.artists[0] : record?.artist)?.name,
  );
  const labels = Array.isArray(record?.labels)
    ? record.labels
        .map((entry) => asNonEmptyString(asRecord(entry)?.name))
        .filter((entry): entry is string => entry !== null)
    : splitList(record?.label);
  const source = sourceFor('Data provided by Discogs (release genres, styles, labels)', uri);
  const genres = splitList(record?.genres).map((name) => ({ name, count: null, source }));
  const styles = splitList(record?.styles).map((name) => ({ name, count: null, source }));
  const formats = Array.isArray(record?.formats)
    ? record.formats
        .map((entry) => asNonEmptyString(asRecord(entry)?.name))
        .filter((entry): entry is string => entry !== null)
    : splitList(record?.format);
  const date = formatDate(record?.released ?? record?.year);
  return {
    provider: 'discogs',
    externalId: id,
    title,
    artistId: null,
    artistName,
    date,
    primaryType: asNonEmptyString(record?.type),
    secondaryTypes: [],
    status: asNonEmptyString(record?.status),
    labels: [...new Set(labels)],
    genres: [...genres, ...styles.filter((style) => !genres.some((genre) => genre.name === style.name))],
    formats,
    country: asNonEmptyString(record?.country),
    musicBrainzIds: extractMusicBrainzIds(record?.identifiers),
    source,
  };
}

/** Optional Discogs API integration. Disabled until credentials are supplied. */
export class DiscogsService {
  readonly provider = 'discogs' as const;
  private readonly enabled: boolean;
  private readonly configured: boolean;
  private readonly client: ExternalHttpClient | null;

  constructor(options: DiscogsServiceOptions = {}) {
    const token = options.token ?? process.env.DISCOGS_TOKEN;
    const key = options.key ?? process.env.DISCOGS_KEY;
    const secret = options.secret ?? process.env.DISCOGS_SECRET;
    this.configured = Boolean(token?.trim() || (key?.trim() && secret?.trim()));
    this.enabled = (options.enabled ?? process.env.DISCOGS_ENABLED !== 'false') && this.configured;
    if (!this.enabled) {
      this.client = null;
    } else {
      const auth = token?.trim()
        ? `Discogs token=${token.trim()}`
        : `Discogs key=${key?.trim()}, secret=${secret?.trim()}`;
      this.client =
        options.client ??
        new ExternalHttpClient({
          provider: 'discogs',
          baseUrl: options.baseUrl ?? process.env.DISCOGS_BASE_URL ?? 'https://api.discogs.com',
          userAgent: options.userAgent ?? process.env.DISCOGS_USER_AGENT ?? DEFAULT_USER_AGENT,
          timeoutMs: options.timeoutMs ?? parsePositiveIntEnv(process.env.DISCOGS_TIMEOUT_MS, 5000),
          minIntervalMs: options.minIntervalMs ?? parsePositiveIntEnv(process.env.DISCOGS_MIN_INTERVAL_MS, 1050),
          headers: { Authorization: auth },
        });
    }
  }

  isConfigured(): boolean {
    return this.enabled;
  }

  getDisclaimer(): string {
    return DISCOGS_DISCLAIMER;
  }

  getStatus(): ProviderStatus {
    const state = this.client?.getStatus();
    return {
      provider: this.provider,
      enabled: this.enabled,
      configured: this.configured,
      available: this.enabled && state?.lastError === null && Date.now() >= (state?.throttledUntilMs ?? 0),
      authentication: 'user-token',
      rateLimit: '60 requests per minute per credential; unique User-Agent required',
      license: 'CC0 catalogue data; Restricted Data (images, marketplace, user data) excluded',
      attribution: DISCOGS_DISCLAIMER,
      limitations: LIMITATIONS,
      lastError: state?.lastError ?? (this.configured ? null : 'Set DISCOGS_TOKEN or DISCOGS_KEY and DISCOGS_SECRET'),
      lastSuccessAt: state?.lastSuccessAt ?? null,
    };
  }

  private async get<T>(path: string, parse: (payload: unknown) => T): Promise<T> {
    if (!this.client) {
      throw new ExternalServiceError('Discogs is disabled; credentials are required', 'DISABLED', 503, 'discogs');
    }
    return this.client.getJson(path, parse);
  }

  async searchArtist(name: string): Promise<NormalizedArtist | null> {
    if (!this.enabled) return null;
    const params = new URLSearchParams({ q: name.trim(), type: 'artist', per_page: '10' });
    const results = await this.get(`database/search?${params.toString()}`, (payload) => {
      const record = asRecord(payload);
      if (!record || !Array.isArray(record.results)) {
        throw new ExternalServiceError('Invalid Discogs search response', 'INVALID_RESPONSE', 502, 'discogs');
      }
      return record.results
        .map(parseArtistSearchResult)
        .filter((item): item is NormalizedArtist => item !== null);
    });
    return findUniqueExactNameMatch(results, { name });
  }

  async getArtist(id: string | number): Promise<NormalizedArtist | null> {
    if (!this.enabled) return null;
    return this.get(`artists/${encodeURIComponent(String(id))}`, parseArtist);
  }

  async getArtistReleases(id: string | number, perPage = 25, page = 1): Promise<NormalizedRelease[]> {
    if (!this.enabled) return [];
    const params = new URLSearchParams({ per_page: String(Math.min(100, Math.max(1, perPage))), page: String(Math.max(1, page)) });
    return this.get(`artists/${encodeURIComponent(String(id))}/releases?${params.toString()}`, (payload) => {
      const record = asRecord(payload);
      if (!record || !Array.isArray(record.releases)) {
        throw new ExternalServiceError('Invalid Discogs artist releases response', 'INVALID_RESPONSE', 502, 'discogs');
      }
      return record.releases
        .map((item) => parseRelease(item))
        .filter((item): item is NormalizedRelease => item !== null);
    });
  }

  async getRelease(id: string | number): Promise<NormalizedRelease | null> {
    if (!this.enabled) return null;
    return this.get(`releases/${encodeURIComponent(String(id))}`, (payload) => parseRelease(payload));
  }

  async searchLabels(query: string, limit = 5): Promise<NormalizedDiscogsLabel[]> {
    if (!this.enabled) return [];
    const params = new URLSearchParams({ q: query.trim(), type: 'label', per_page: String(Math.min(20, Math.max(1, limit))) });
    return this.get(`database/search?${params.toString()}`, (payload) => {
      const record = asRecord(payload);
      if (!record || !Array.isArray(record.results)) return [];
      return record.results
        .map((item) => {
          const entry = asRecord(item);
          const id = typeof entry?.id === 'number' ? entry.id : null;
          const name = asNonEmptyString(entry?.title);
          const uri = asNonEmptyString(entry?.uri);
          return id !== null && name
            ? { id, name, uri, source: sourceFor('Data provided by Discogs (label)', uri) }
            : null;
        })
        .filter((entry): entry is NormalizedDiscogsLabel => entry !== null);
    });
  }

  /** Used for exact identifier matching when the release publishes a MusicBrainz ID. */
  extractMusicBrainzReleaseIds(payload: unknown): string[] {
    return extractMusicBrainzIds(asRecord(payload)?.identifiers);
  }
}

export const discogsService = new DiscogsService();
