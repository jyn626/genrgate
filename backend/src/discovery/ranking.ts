import { DiscoveryLevel, RankingWeights, ScoreBreakdown } from '../types/discovery.types';

export interface RankingConfig {
  level: DiscoveryLevel;
  weights: RankingWeights;
  fanLogMax: number;
  albumLogMax: number;
  trackRankLogMax: number;
  /** Candidates with popularity index <= this value pass the underground band. */
  undergroundMax: number;
  /** Candidates with popularity index >= this value pass the mainstream band. */
  mainstreamMin: number;
}

export interface CandidateSignals {
  fanCount: number | null;
  albumCount: number | null;
  genreIds: number[];
  /** 1 for the closest related artist, decreasing towards 0; null when no relationship data exists. */
  relatedness: number | null;
}

export interface CandidateScore {
  score: number;
  breakdown: ScoreBreakdown;
  popularityIndex: number | null;
  inLevelBand: boolean;
}

export const DEFAULT_RANKING_WEIGHTS: RankingWeights = {
  genreSimilarity: 0.35,
  relatedness: 0.35,
  popularityFit: 0.3,
};

export const DEFAULT_RANKING_PARAMS = {
  fanLogMax: 7,
  albumLogMax: 3,
  trackRankLogMax: 6,
  undergroundMax: 0.55,
  mainstreamMin: 0.65,
};

export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function round(value: number, decimals = 4): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function computePopularityIndex(
  fanCount: number | null,
  albumCount: number | null,
  config: Pick<RankingConfig, 'fanLogMax' | 'albumLogMax'>,
): number | null {
  if (fanCount === null && albumCount === null) {
    return null;
  }

  const fanScore = fanCount === null ? null : clamp01(Math.log10(Math.max(0, fanCount) + 1) / config.fanLogMax);
  const albumScore = albumCount === null ? null : clamp01(Math.log10(Math.max(0, albumCount) + 1) / config.albumLogMax);

  if (fanScore === null) return round(albumScore as number);
  if (albumScore === null) return round(fanScore);
  return round(0.75 * fanScore + 0.25 * albumScore);
}

export function computePopularityFit(index: number, level: DiscoveryLevel): number {
  switch (level) {
    case 'mainstream':
      return index;
    case 'underground':
      return 1 - index;
    case 'balanced':
      return clamp01(1 - Math.abs(index - 0.5) * 2);
  }
}

/**
 * Overlap coefficient against the target genre set: 1 when all target genres are
 * present, 0 when none overlap. Returns null when the candidate has no genre data,
 * so its weight can be redistributed instead of guessing.
 */
export function computeGenreSimilarity(candidateGenreIds: number[], targetGenreIds: number[]): number | null {
  if (candidateGenreIds.length === 0 || targetGenreIds.length === 0) {
    return null;
  }
  const target = new Set(targetGenreIds);
  const overlap = new Set(candidateGenreIds.filter((id) => target.has(id))).size;
  return overlap / target.size;
}

export function isInLevelBand(popularityIndex: number | null, config: RankingConfig): boolean {
  if (popularityIndex === null) {
    return true;
  }
  if (config.level === 'underground') {
    return popularityIndex <= config.undergroundMax;
  }
  if (config.level === 'mainstream') {
    return popularityIndex >= config.mainstreamMin;
  }
  return true;
}

export function scoreCandidate(
  signals: CandidateSignals,
  targetGenreIds: number[],
  config: RankingConfig,
): CandidateScore {
  const popularityIndex = computePopularityIndex(signals.fanCount, signals.albumCount, config);
  const breakdown: ScoreBreakdown = {
    genreSimilarity: computeGenreSimilarity(signals.genreIds, targetGenreIds),
    relatedness: signals.relatedness,
    popularityFit: popularityIndex === null ? null : computePopularityFit(popularityIndex, config.level),
  };

  const components: Array<{ weight: number; value: number | null }> = [
    { weight: config.weights.genreSimilarity, value: breakdown.genreSimilarity },
    { weight: config.weights.relatedness, value: breakdown.relatedness },
    { weight: config.weights.popularityFit, value: breakdown.popularityFit },
  ];
  const available = components.filter((component) => component.value !== null);
  const totalWeight = available.reduce((sum, component) => sum + component.weight, 0);

  const score =
    totalWeight > 0
      ? round(available.reduce((sum, component) => sum + (component.value as number) * component.weight, 0) / totalWeight)
      : 0.5;

  return {
    score,
    breakdown,
    popularityIndex,
    inLevelBand: isInLevelBand(popularityIndex, config),
  };
}

export function scoreTrack(trackRank: number, artistScore: number, config: RankingConfig): number {
  const rankPopularity = clamp01(Math.log10(Math.max(0, trackRank) + 1) / config.trackRankLogMax);
  const popularityFit = computePopularityFit(rankPopularity, config.level);
  return round(0.6 * artistScore + 0.4 * popularityFit);
}
