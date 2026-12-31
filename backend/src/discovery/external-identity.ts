/**
 * Conservative cross-provider identity rules.
 * Identifiers win over names. Names are only matched after exact normalization,
 * never by similarity, substring, or edit distance.
 */

export const MBID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface IdentityCandidate {
  name: string;
  country?: string | null;
  disambiguation?: string | null;
}

export function normalizeExactName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function isSameExactName(a: string, b: string): boolean {
  const left = normalizeExactName(a);
  const right = normalizeExactName(b);
  return left.length > 0 && left === right;
}

export function isCompatibleArtistIdentity(a: IdentityCandidate, b: IdentityCandidate): boolean {
  if (!isSameExactName(a.name, b.name)) return false;
  const countryA = a.country?.trim().toUpperCase();
  const countryB = b.country?.trim().toUpperCase();
  if (countryA && countryB && countryA !== countryB) return false;
  const disA = a.disambiguation?.trim().toLowerCase();
  const disB = b.disambiguation?.trim().toLowerCase();
  if (disA && disB && disA !== disB) return false;
  return true;
}

/**
 * Returns a match only when there is exactly one exact-name candidate with
 * compatible country/disambiguation. Ambiguous homonyms are rejected.
 */
export function findUniqueExactNameMatch<T extends IdentityCandidate>(
  items: T[],
  target: IdentityCandidate,
): T | null {
  const exact = items.filter((item) => isCompatibleArtistIdentity(item, target));
  return exact.length === 1 ? exact[0] : null;
}

export function isMbid(value: unknown): value is string {
  return typeof value === 'string' && MBID_RE.test(value.trim());
}

/** Reads MusicBrainz identifiers from Discogs release identifier lists. */
export function extractMusicBrainzIds(identifiers: unknown): string[] {
  if (!Array.isArray(identifiers)) return [];
  const ids: string[] = [];
  for (const entry of identifiers) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.type === 'string' && /musicbrainz/i.test(record.type) && isMbid(record.value)) {
      ids.push(String(record.value).trim().toLowerCase());
    }
  }
  return [...new Set(ids)];
}

export function normalizeIsrc(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.trim().toUpperCase().replace(/[-\s]/g, '');
  return /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(cleaned) ? cleaned : null;
}

export function isSameRecordingByIsrc(a: Iterable<string>, b: Iterable<string>): boolean {
  const left = new Set([...a].map(normalizeIsrc).filter((v): v is string => v !== null));
  if (left.size === 0) return false;
  for (const value of b) {
    const normalized = normalizeIsrc(value);
    if (normalized && left.has(normalized)) return true;
  }
  return false;
}

export function isExactReleaseMatch(
  a: { title: string; artistName: string | null; year: number | null },
  b: { title: string; artistName: string | null; year: number | null },
): boolean {
  if (!isSameExactName(a.title, b.title)) return false;
  if (a.artistName && b.artistName && !isSameExactName(a.artistName, b.artistName)) return false;
  if (a.year !== null && b.year !== null && a.year !== b.year) return false;
  return true;
}

export function yearOfDate(date: string | null | undefined): number | null {
  if (!date) return null;
  const match = /^(\d{4})/.exec(date.trim());
  if (!match) return null;
  const year = Number(match[1]);
  return year >= 1900 && year <= 2100 ? year : null;
}
