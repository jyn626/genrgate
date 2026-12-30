import { computePopularityIndex } from '../discovery/ranking';
import { DEFAULT_RANKING_PARAMS } from '../discovery/ranking';
import { DeezerAlbum, DeezerAlbumDetail, DeezerArtist, DeezerGenre } from '../types/deezer.types';
import { GenreRef, TasteProfileData, TasteProfileSummary } from '../types/taste.types';

export function round(value: number, decimals = 4): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function releaseYear(value?: string | null): number | null {
  if (!value) return null;
  const match = /^(\d{4})-\d{2}-\d{2}$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  return year >= 1900 && year <= 2100 ? year : null;
}

export function decadeOf(year: number): number {
  return Math.floor(year / 10) * 10;
}

export function buildGenreMap(genres: DeezerGenre[]): Map<number, string> {
  return new Map(genres.map((genre) => [genre.id, genre.name]));
}

export function genreRefs(ids: Iterable<number>, genreMap: Map<number, string>): GenreRef[] {
  return [...new Set(ids)]
    .filter((id) => genreMap.has(id))
    .map((id) => ({ id, name: genreMap.get(id) as string }));
}

/** Genre IDs confirmed by real album metadata (genre_id and album.genres.data). */
export function albumGenreIds(albums: Array<DeezerAlbum | DeezerAlbumDetail>): number[] {
  const ids = new Set<number>();
  for (const album of albums) {
    if (typeof album.genre_id === 'number' && album.genre_id > 0) ids.add(album.genre_id);
    for (const genre of album.genres?.data ?? []) {
      if (genre.id > 0) ids.add(genre.id);
    }
  }
  return [...ids];
}

export function eraWeightsFromAlbums(albums: Array<DeezerAlbum | DeezerAlbumDetail>): Record<number, number> {
  const weights: Record<number, number> = {};
  const years = albums.map((album) => releaseYear(album.release_date)).filter((y): y is number => y !== null);
  for (const year of years) {
    const decade = decadeOf(year);
    weights[decade] = (weights[decade] ?? 0) + 1;
  }
  const total = Object.values(weights).reduce((sum, value) => sum + value, 0);
  if (total > 0) {
    for (const decade of Object.keys(weights)) {
      weights[Number(decade)] = round(weights[Number(decade)] / total);
    }
  }
  return weights;
}

export function attributesFromAlbums(albums: Array<DeezerAlbum | DeezerAlbumDetail>): {
  explicitRatio: number | null;
  recordTypes: Record<string, number>;
  labels: string[];
} {
  const explicitValues = albums
    .map((album) => album.explicit_lyrics)
    .filter((value): value is boolean => typeof value === 'boolean');
  const recordTypes: Record<string, number> = {};
  for (const album of albums) {
    if (album.record_type) {
      recordTypes[album.record_type] = (recordTypes[album.record_type] ?? 0) + 1;
    }
  }
  const labels = [...new Set(albums.map((album) => ('label' in album ? album.label : undefined)).filter(
    (label): label is string => typeof label === 'string' && label.trim().length > 0,
  ))];
  return {
    explicitRatio: explicitValues.length > 0
      ? round(explicitValues.filter(Boolean).length / explicitValues.length)
      : null,
    recordTypes,
    labels,
  };
}

export function artistPopularityIndex(artist: DeezerArtist): number | null {
  return computePopularityIndex(
    typeof artist.nb_fan === 'number' ? artist.nb_fan : null,
    typeof artist.nb_album === 'number' ? artist.nb_album : null,
    { fanLogMax: DEFAULT_RANKING_PARAMS.fanLogMax, albumLogMax: DEFAULT_RANKING_PARAMS.albumLogMax },
  );
}

export function decadeSimilarity(a: Record<number, number>, b: Record<number, number>): number | null {
  const keys = new Set([...Object.keys(a).map(Number), ...Object.keys(b).map(Number)]);
  if (keys.size === 0) return null;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const key of keys) {
    const va = a[key] ?? 0;
    const vb = b[key] ?? 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA === 0 || normB === 0) return null;
  return round(dot / (Math.sqrt(normA) * Math.sqrt(normB)));
}

function jaccard<T>(a: Set<T>, b: Set<T>): number | null {
  if (a.size === 0 && b.size === 0) return null;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union > 0 ? intersection / union : null;
}

export function attributeSimilarity(
  a: { explicitRatio: number | null; recordTypes: Record<string, number>; labels: string[] },
  b: { explicitRatio: number | null; recordTypes: Record<string, number>; labels: string[] },
): number | null {
  const parts: Array<{ weight: number; value: number | null }> = [
    {
      weight: 0.4,
      value: a.explicitRatio !== null && b.explicitRatio !== null ? 1 - Math.abs(a.explicitRatio - b.explicitRatio) : null,
    },
    { weight: 0.4, value: jaccard(new Set(Object.keys(a.recordTypes)), new Set(Object.keys(b.recordTypes))) },
    { weight: 0.2, value: jaccard(new Set(a.labels), new Set(b.labels)) },
  ];
  const available = parts.filter((part) => part.value !== null);
  const total = available.reduce((sum, part) => sum + part.weight, 0);
  return total > 0 ? round(available.reduce((sum, part) => sum + (part.value as number) * part.weight, 0) / total) : null;
}

export function weightedGenreOverlap(
  candidateGenreIds: number[],
  genreWeights: Record<number, number>,
): number | null {
  if (candidateGenreIds.length === 0 || Object.keys(genreWeights).length === 0) return null;
  const total = Object.values(genreWeights).reduce((sum, value) => sum + value, 0);
  if (total <= 0) return null;
  const shared = new Set(candidateGenreIds);
  const matched = Object.entries(genreWeights)
    .filter(([id]) => shared.has(Number(id)))
    .reduce((sum, [, weight]) => sum + weight, 0);
  return round(matched / total);
}

export function summarizeProfile(profile: TasteProfileData): TasteProfileSummary {
  const weightsAsStrings: Record<number, string> = {};
  for (const [id, weight] of Object.entries(profile.genreWeights)) {
    weightsAsStrings[Number(id)] = round(weight, 3).toString();
  }
  return {
    favoriteArtists: profile.artists.map((seed) => ({
      id: seed.artist.id,
      name: seed.artist.name,
      genres: seed.genres,
      eraWeights: seed.eraWeights,
    })),
    favoriteTracks: profile.tracks.map((seed) => ({
      id: seed.track.id,
      title: seed.track.title,
      artist: seed.track.artist.name,
      genres: seed.genres,
      releaseYear: seed.releaseYear,
      bpm: seed.bpm,
    })),
    favoriteGenres: profile.genres,
    genreWeights: weightsAsStrings,
    adjacentGenres: profile.adjacentGenres,
    eraWeights: profile.eraWeights,
    attributes: profile.attributes,
    feedback: profile.feedback,
    limitations: profile.limitations,
  };
}
