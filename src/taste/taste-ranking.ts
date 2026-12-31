import { clamp01, computePopularityIndex, round } from '../discovery/ranking';
import { DeezerArtist } from '../types/deezer.types';
import { ExternalCandidateSignals } from '../types/external.types';
import {
  Connection,
  GenreRef,
  TasteCandidate,
  TasteCandidateInput,
  TasteMode,
  TasteModeConfig,
  TasteProfileData,
  TasteRankingWeights,
  TasteScoreBreakdown,
} from '../types/taste.types';
import { attributeSimilarity, decadeSimilarity, weightedGenreOverlap } from './taste-utils';

export const DEFAULT_TASTE_WEIGHTS: TasteRankingWeights = {
  tasteSimilarity: 0.4,
  connectionStrength: 0.3,
  obscurityFit: 0.15,
  diversity: 0.15,
};

export const TASTE_MODE_CONFIGS: Record<TasteMode, TasteModeConfig> = {
  familiar: {
    weights: { tasteSimilarity: 0.5, connectionStrength: 0.32, obscurityFit: 0.1, diversity: 0.08 },
    minConnectionStrength: 0,
    maxPopularityIndex: 1,
    preferAdjacentGenres: false,
    popularityTarget: 'profile',
    directRelatedPenalty: 0,
  },
  adjacent: {
    weights: { tasteSimilarity: 0.38, connectionStrength: 0.24, obscurityFit: 0.14, diversity: 0.24 },
    minConnectionStrength: 0,
    maxPopularityIndex: 1,
    preferAdjacentGenres: true,
    popularityTarget: 'mid',
    directRelatedPenalty: 0.12,
  },
  'deep-cuts': {
    weights: { tasteSimilarity: 0.28, connectionStrength: 0.36, obscurityFit: 0.24, diversity: 0.12 },
    minConnectionStrength: 0.12,
    maxPopularityIndex: 0.58,
    preferAdjacentGenres: true,
    popularityTarget: 'low',
    directRelatedPenalty: 0.04,
  },
};

export const TASTE_FORMULA =
  'score = Σ(weight × component) / Σ(available weights) over tasteSimilarity, connectionStrength, obscurityFit, and diversity (1 − max similarity to already-selected artists).';

export const TASTE_LIMITATIONS = [
  'Deezer has no artist tag/similarity-vector endpoint and no explicit underground/mainstream label. "Genres" come from album genre_id and /album/:id genres.data; other characteristics are release decade, explicit_lyrics, record_type, label, track BPM/rank, and log-scaled nb_fan/nb_album.',
  'Connection strength is derived from /artist/:id/related ordering (hop 1), transitive related artists (hop 2, decayed), /artist/:id/radio track inclusion, and album-verified genre searches. These are Deezer graph/editorial signals, not measured audio similarity.',
  'Deezer\'s public /genre/:id/artists returns the same global chart for every genre ID, so genre-scene discovery uses album genre_id verification via search/album; adjacent genres come only from genres actually co-occurring on the same album.',
  'Popularity metrics measure Deezer visibility and catalog size, not cultural obscurity. Zero or missing nb_fan/nb_album, regional catalog gaps, and label practices distort them; deep-cuts scores are discovery hints, not an obscurity claim.',
  'Feedback and taste profiles are held in memory only (no auth/database) and expire with the server process; coverage of radio, album details, and BPM is partial and missing signals are redistributed across available components instead of guessed.',
  'Optional external providers (MusicBrainz, Discogs, ListenBrainz) are off by default. When enabled they contribute at most a 0.15 additive bonus from identifier-verified evidence with source attribution; sparse metadata, few releases, and community listen counts are never treated as obscurity.',
];

export interface ScoredTasteCandidate {
  artist: DeezerArtist;
  genres: GenreRef[];
  eraWeights: Record<number, number>;
  attributes: TasteProfileData['attributes'];
  popularityIndex: number | null;
  connections: Connection[];
  adjacentGenres: GenreRef[];
  sourceKinds: string[];
  baseScore: number;
  modeAdjustment: number;
  feedbackAdjustment: number;
  externalBonus: number;
  external: ExternalCandidateSignals | null;
  breakdown: TasteScoreBreakdown;
  reasons: string[];
}

/**
 * Probabilistic union of real connections to favorites, with a small bonus when
 * multiple distinct favorites point to the same candidate.
 */
export function computeConnectionStrength(
  connections: Connection[],
  discountedSources: ReadonlySet<number> = new Set(),
): number | null {
  if (connections.length === 0) return null;
  let complement = 1;
  const favorites = new Set<number>();
  for (const connection of connections) {
    favorites.add(connection.favoriteId);
    const effective = clamp01(connection.strength * (discountedSources.has(connection.favoriteId) ? 0.3 : 1));
    complement *= 1 - effective;
  }
  const multiFavoriteBonus = Math.min(0.12, 0.06 * Math.max(0, favorites.size - 1));
  return round(clamp01(1 - complement + multiFavoriteBonus));
}

export function computeObscurityFit(
  index: number | null,
  config: TasteModeConfig,
  profileMeanIndex: number | null,
): number | null {
  if (index === null) return null;
  if (config.popularityTarget === 'profile') {
    const target = profileMeanIndex ?? 0.7;
    return round(clamp01(1 - Math.abs(index - target) * 1.5));
  }
  if (config.popularityTarget === 'mid') {
    return round(clamp01(1 - Math.abs(index - 0.45) * 1.6));
  }
  return round(clamp01(1 - index));
}

export function computeTasteSimilarity(
  input: {
    genreIds: number[];
    eraWeights: Record<number, number>;
    attributes: TasteProfileData['attributes'];
  },
  profile: TasteProfileData,
  config: TasteModeConfig,
): number | null {
  const adjacentSet = new Set<number>();
  for (const entry of profile.adjacentGenres) {
    for (const co of entry.coOccurredWith) adjacentSet.add(co.id);
  }
  const parts: Array<{ weight: number; value: number | null }> = [
    { weight: 0.55, value: weightedGenreOverlap(input.genreIds, profile.genreWeights) },
    { weight: 0.2, value: decadeSimilarity(input.eraWeights, profile.eraWeights) },
    { weight: 0.15, value: attributeSimilarity(input.attributes, profile.attributes) },
  ];
  if (config.preferAdjacentGenres && input.genreIds.length > 0 && adjacentSet.size > 0) {
    const matched = new Set(input.genreIds.filter((id) => adjacentSet.has(id))).size;
    parts.push({ weight: 0.1, value: matched / input.genreIds.length });
  }
  const available = parts.filter((part) => part.value !== null);
  const total = available.reduce((sum, part) => sum + part.weight, 0);
  return total > 0
    ? round(available.reduce((sum, part) => sum + (part.value as number) * part.weight, 0) / total)
    : null;
}

function weightedScore(components: Array<{ weight: number; value: number | null }>): number {
  const available = components.filter((component) => component.value !== null);
  const total = available.reduce((sum, component) => sum + component.weight, 0);
  if (total <= 0) return 0.5;
  return round(available.reduce((sum, component) => sum + (component.value as number) * component.weight, 0) / total);
}

export function scoreTasteCandidate(
  input: TasteCandidateInput,
  profile: TasteProfileData,
  config: TasteModeConfig,
  weights: TasteRankingWeights,
  profileMeanIndex: number | null,
  external: ExternalCandidateSignals | null = null,
): ScoredTasteCandidate {
  const discountedSources = new Set(profile.feedback.discountedSources);
  const connectionStrength = computeConnectionStrength(input.connections, discountedSources);
  const tasteSimilarity = computeTasteSimilarity(
    {
      genreIds: input.genres.map((genre) => genre.id),
      eraWeights: input.eraWeights,
      attributes: input.attributes,
    },
    profile,
    config,
  );
  const obscurityFit = computeObscurityFit(input.popularityIndex, config, profileMeanIndex);

  const baseScore = weightedScore([
    { weight: weights.tasteSimilarity, value: tasteSimilarity },
    { weight: weights.connectionStrength, value: connectionStrength },
    { weight: weights.obscurityFit, value: obscurityFit },
  ]);

  // Adjacent mode gently discounts artists reached only by the most obvious hop.
  const onlyDirectRelated =
    input.sourceKinds.length > 0 && input.sourceKinds.every((kind) => kind === 'related-hop-1');
  const modeAdjustment = onlyDirectRelated ? -config.directRelatedPenalty : 0;
  const feedbackAdjustment = profile.feedback.boost.includes(input.artist.id) ? 0.05 : 0;
  const externalBonus = clamp01(external?.rankingBonus ?? 0);

  return {
    artist: input.artist,
    genres: input.genres,
    eraWeights: input.eraWeights,
    attributes: input.attributes,
    popularityIndex: input.popularityIndex,
    connections: input.connections,
    adjacentGenres: input.adjacentGenres,
    sourceKinds: input.sourceKinds,
    baseScore: round(clamp01(baseScore + modeAdjustment + feedbackAdjustment + externalBonus)),
    modeAdjustment,
    feedbackAdjustment,
    externalBonus,
    external,
    breakdown: {
      tasteSimilarity,
      connectionStrength,
      obscurityFit,
      diversityPenalty: null,
    },
    reasons: [...buildReasons(input, profile, connectionStrength), ...(external?.reasons ?? [])],
  };
}

function buildReasons(
  input: TasteCandidateInput,
  profile: TasteProfileData,
  connectionStrength: number | null,
): string[] {
  const reasons: string[] = [];
  const shared = input.genres.filter((genre) => genre.id in profile.genreWeights);
  if (shared.length > 0) {
    reasons.push(`Shares profile genre(s): ${shared.map((g) => g.name).join(', ')}`);
  }
  if (input.adjacentGenres.length > 0) {
    reasons.push(`Adjacent album genre(s): ${input.adjacentGenres.map((g) => g.name).join(', ')}`);
  }
  const direct = input.connections.filter((c) => c.hop === 1 && !c.via);
  if (direct.length > 0) {
    reasons.push(`Deezer related to ${direct.length} favorite(s): ${direct.map((c) => c.favoriteName).join(', ')}`);
  }
  const indirect = input.connections.filter((c) => c.hop === 2);
  if (indirect.length > 0) {
    reasons.push(`Second-degree connection via ${indirect.map((c) => c.via ?? 'related artist').join(', ')}`);
  }
  if (input.sourceKinds.includes('radio')) {
    reasons.push('Appears in Deezer artist radio for a favorite');
  }
  const genreLinks = input.connections.filter((c) => c.via?.startsWith('album genre'));
  if (genreLinks.length > 0) {
    reasons.push('Shares verified album genre with a favorite');
  }
  if (input.sourceKinds.some((kind) => kind.startsWith('genre:'))) {
    reasons.push('Album genre matches a favorite genre');
  }
  if (connectionStrength !== null && connectionStrength >= 0.45) {
    reasons.push(`Multi-favorite connection strength ${connectionStrength}`);
  }
  const decades = Object.entries(input.eraWeights)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([decade]) => `${decade}s`);
  if (decades.length > 0) {
    reasons.push(`Release decades: ${decades.join(', ')}`);
  }
  reasons.push(
    `Popularity signals: ${input.artist.nb_fan ?? 'unknown'} fans, ${input.artist.nb_album ?? 'unknown'} albums`,
  );
  return reasons;
}

function candidateSimilarity(a: ScoredTasteCandidate, b: ScoredTasteCandidate): number {
  const genresA = new Set(a.genres.map((g) => g.id));
  const genresB = new Set(b.genres.map((g) => g.id));
  let genreSim = 0;
  if (genresA.size > 0 || genresB.size > 0) {
    const intersection = [...genresA].filter((id) => genresB.has(id)).length;
    const union = genresA.size + genresB.size - intersection;
    genreSim = union > 0 ? intersection / union : 0;
  }
  const eraSim = decadeSimilarity(a.eraWeights, b.eraWeights) ?? 0;
  return clamp01(0.7 * genreSim + 0.3 * eraSim);
}

/** Greedy Maximal Marginal Relevance (MMR) selection with mode-specific gates. */
export function selectDiverseCandidates(
  scored: ScoredTasteCandidate[],
  limit: number,
  config: TasteModeConfig,
  weights: TasteRankingWeights,
  profile: TasteProfileData,
): { selected: TasteCandidate[]; fallbackUsed: boolean } {
  const strict = scored.filter((candidate) => passesModeGate(candidate, config, false));
  let pool = strict;
  let fallbackUsed = false;
  if (pool.length < limit) {
    const relaxed = scored.filter((candidate) => passesModeGate(candidate, config, true));
    const strictIds = new Set(strict.map((c) => c.artist.id));
    pool = [...strict, ...relaxed.filter((c) => !strictIds.has(c.artist.id))];
    fallbackUsed = strict.length < limit && pool.length > strict.length;
  }

  const remaining = [...pool].sort((a, b) => b.baseScore - a.baseScore);
  const chosen: ScoredTasteCandidate[] = [];
  const withFinalScore: Array<{ item: ScoredTasteCandidate; finalScore: number; penalty: number }> = [];

  while (chosen.length < limit && remaining.length > 0) {
    let bestIndex = 0;
    let bestScore = -Infinity;
    let bestPenalty = 0;
    for (let i = 0; i < remaining.length; i += 1) {
      const item = remaining[i];
      const maxSim = chosen.reduce((max, picked) => Math.max(max, candidateSimilarity(item, picked)), 0);
      const components = [
        { weight: weights.tasteSimilarity, value: item.breakdown.tasteSimilarity },
        { weight: weights.connectionStrength, value: item.breakdown.connectionStrength },
        { weight: weights.obscurityFit, value: item.breakdown.obscurityFit },
        { weight: weights.diversity, value: 1 - maxSim },
      ];
      const finalScore = round(clamp01(weightedScore(components) + item.modeAdjustment + item.feedbackAdjustment + item.externalBonus));
      if (finalScore > bestScore) {
        bestScore = finalScore;
        bestIndex = i;
        bestPenalty = round(weights.diversity * maxSim);
      }
    }
    const [best] = remaining.splice(bestIndex, 1);
    chosen.push(best);
    withFinalScore.push({ item: best, finalScore: bestScore, penalty: bestPenalty });
  }

  return {
    selected: withFinalScore.map(({ item, finalScore, penalty }) => ({
      artist: item.artist,
      score: finalScore,
      genres: item.genres,
      eraWeights: item.eraWeights,
      explicitRatio: item.attributes.explicitRatio,
      recordTypes: item.attributes.recordTypes,
      labels: item.attributes.labels,
      popularityIndex: item.popularityIndex,
      connections: item.connections,
      sharedGenres: item.genres.filter((g) => g.id in profile.genreWeights),
      adjacentGenres: item.adjacentGenres,
      breakdown: { ...item.breakdown, diversityPenalty: penalty },
      sourceKinds: item.sourceKinds,
      reasons: item.reasons,
      ...(item.external ? { external: item.external } : {}),
    })),
    fallbackUsed,
  };
}

function passesModeGate(candidate: ScoredTasteCandidate, config: TasteModeConfig, relaxed: boolean): boolean {
  if (config.minConnectionStrength <= 0 && config.maxPopularityIndex >= 1) return true;
  const connectionOk =
    config.minConnectionStrength <= 0 ||
    (candidate.breakdown.connectionStrength !== null &&
      candidate.breakdown.connectionStrength >= (relaxed ? config.minConnectionStrength * 0.5 : config.minConnectionStrength));
  const popularityOk =
    candidate.popularityIndex === null ||
    candidate.popularityIndex <= (relaxed ? Math.min(0.66, config.maxPopularityIndex + 0.08) : config.maxPopularityIndex);
  return connectionOk && popularityOk;
}

export function profileMeanPopularity(profile: TasteProfileData): number | null {
  const indices = profile.artists.map((seed) => seed.artist)
    .map((artist) =>
      computePopularityIndex(
        typeof artist.nb_fan === 'number' ? artist.nb_fan : null,
        typeof artist.nb_album === 'number' ? artist.nb_album : null,
        { fanLogMax: 7, albumLogMax: 3 },
      ),
    )
    .filter((value): value is number => value !== null);
  if (indices.length === 0) return null;
  return round(indices.reduce((sum, value) => sum + value, 0) / indices.length);
}
