import { RequestCache, sharedRequestCache } from '../discovery/request-cache';
import {
  DEFAULT_RANKING_PARAMS,
  DEFAULT_RANKING_WEIGHTS,
  RankingConfig,
  scoreCandidate,
  scoreTrack,
} from '../discovery/ranking';
import {
  DeezerAlbum,
  DeezerArtist,
  DeezerCollection,
  DeezerGenre,
} from '../types/deezer.types';
import {
  DISCOVERY_LEVELS,
  DiscoveredArtist,
  DiscoveredTrack,
  DiscoveryLevel,
  DiscoveryRequest,
  DiscoveryResult,
  DiscoverySeed,
  GenreRef,
  RankingWeights,
} from '../types/discovery.types';
import { DeezerService, deezerService } from './deezer.service';

export type DiscoveryErrorCode = 'INVALID_INPUT' | 'NOT_FOUND' | 'INVALID_RESPONSE';

export class DiscoveryError extends Error {
  constructor(
    message: string,
    public readonly code: DiscoveryErrorCode,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = 'DiscoveryError';
  }
}

export interface DiscoveryConfig {
  defaultLevel: DiscoveryLevel;
  defaultLimit: number;
  maxLimit: number;
  weights: RankingWeights;
  fanLogMax: number;
  albumLogMax: number;
  trackRankLogMax: number;
  undergroundMax: number;
  mainstreamMin: number;
  relatedFetchLimit: number;
  albumFetchLimit: number;
  albumSearchLimit: number;
  artistSearchLimit: number;
  chartFetchLimit: number;
  genreEnrichmentLimit: number;
  genreChartVerificationLimit: number;
  genreArtistVerificationLimit: number;
  maxCandidates: number;
  topTrackArtists: number;
  tracksPerArtist: number;
  cacheTtlMs: number;
}

export const DEFAULT_DISCOVERY_CONFIG: DiscoveryConfig = {
  defaultLevel: 'balanced',
  defaultLimit: 10,
  maxLimit: 30,
  weights: DEFAULT_RANKING_WEIGHTS,
  ...DEFAULT_RANKING_PARAMS,
  relatedFetchLimit: 20,
  albumFetchLimit: 6,
  albumSearchLimit: 50,
  artistSearchLimit: 25,
  chartFetchLimit: 10,
  genreEnrichmentLimit: 8,
  genreChartVerificationLimit: 2,
  genreArtistVerificationLimit: 5,
  maxCandidates: 10,
  topTrackArtists: 3,
  tracksPerArtist: 3,
  cacheTtlMs: 60_000,
};

export const POPULARITY_FORMULA =
  '0.75 * min(1, log10(nb_fan + 1) / 7) + 0.25 * min(1, log10(nb_album + 1) / 3)';

export const DISCOVERY_LIMITATIONS = [
  'Deezer does not publish an explicit underground/mainstream label or an artist-level genre field. Genres are derived from album genre_id values, relatedness from /artist/:id/related ordering, and obscurity is approximated with log-scaled nb_fan and nb_album (plus track rank for tracks).',
  'Popularity metrics reflect Deezer visibility and catalog size, not cultural obscurity: region, language, playlist placement, label practices, defunct or missing fan counts, and catalog quirks can distort them. Treat scores as relative discovery hints rather than a definitive underground classification.',
  'Deezer\'s public /genre/:id/artists endpoint currently returns the same global artist chart for every genre ID. Chart artists are therefore only included after their albums confirm the selected genre_id; verified album search results are the primary genre source.',
];

interface ScoredCandidate {
  artist: DeezerArtist;
  score: number;
  genres: GenreRef[];
  popularityIndex: number | null;
  relatedness: number | null;
  inLevelBand: boolean;
  breakdown: ReturnType<typeof scoreCandidate>['breakdown'];
  reasons: string[];
}

export type DeezerDiscoveryClient = Pick<
  DeezerService,
  | 'getGenres'
  | 'getGenreArtists'
  | 'getArtist'
  | 'getArtistRelated'
  | 'getArtistDiscography'
  | 'getArtistTopTracks'
  | 'searchArtists'
  | 'searchAlbums'
>;

export interface DiscoveryServiceOptions {
  deezer?: DeezerDiscoveryClient;
  config?: Partial<DiscoveryConfig>;
  cache?: RequestCache;
}

export class DiscoveryService {
  private readonly deezer: DeezerDiscoveryClient;
  private readonly config: DiscoveryConfig;
  /** Shared across discovery requests so repeated upstream lookups are avoided. */
  private readonly cache: RequestCache;

  constructor(options: DiscoveryServiceOptions = {}) {
    this.deezer = options.deezer ?? deezerService;
    this.config = { ...DEFAULT_DISCOVERY_CONFIG, ...options.config };
    this.cache = options.cache ?? new RequestCache(this.config.cacheTtlMs);
  }

  getConfig(): DiscoveryConfig {
    return { ...this.config, weights: { ...this.config.weights } };
  }

  async getGenres(): Promise<DeezerCollection<DeezerGenre>> {
    return this.deezer.getGenres();
  }

  async discoverByArtist(request: DiscoveryRequest): Promise<DiscoveryResult> {
    const options = this.normalizeRequest(request);
    const cache = this.cache;
    const seedArtist = await this.resolveArtistSeed(cache, request);
    const rankConfig = this.buildRankingConfig(options.level, options.weights);

    const [genres, related, seedAlbums] = await Promise.all([
      cache.get('genres', () => this.deezer.getGenres()),
      cache.get(`artist:${seedArtist.id}:related`, () =>
        this.deezer.getArtistRelated(seedArtist.id, { limit: this.config.relatedFetchLimit }),
      ),
      cache.get(`artist:${seedArtist.id}:albums`, () =>
        this.deezer.getArtistDiscography(seedArtist.id, { limit: this.config.albumFetchLimit }),
      ),
    ]);
    const genreMap = this.buildGenreMap(genres.data);
    const seedGenres = this.genreRefsFromAlbums(seedAlbums.data, genreMap);
    const seedGenreIds = seedGenres.map((genre) => genre.id);

    // Deduplicate and always exclude the seed artist.
    const candidates = new Map<number, { artist: DeezerArtist; relatedness: number }>();
    related.data.forEach((artist, index) => {
      if (artist.id === seedArtist.id || candidates.has(artist.id)) return;
      const relatedness = 1 - index / Math.max(1, related.data.length - 1);
      candidates.set(artist.id, { artist, relatedness });
    });

    const artistGenreMap = new Map<number, GenreRef[]>();
    const enrichmentTargets = [...candidates.values()].slice(0, this.config.genreEnrichmentLimit);
    await Promise.all(
      enrichmentTargets.map(async ({ artist }) => {
        const albums = await cache.get(`artist:${artist.id}:albums`, () =>
          this.deezer.getArtistDiscography(artist.id, { limit: this.config.albumFetchLimit }),
        );
        artistGenreMap.set(artist.id, this.genreRefsFromAlbums(albums.data, genreMap));
      }),
    );

    const scored: ScoredCandidate[] = await Promise.all(
      [...candidates.values()].map(async ({ artist, relatedness }) => {
        let fullArtist = artist;
        if (typeof artist.nb_fan !== 'number' || typeof artist.nb_album !== 'number') {
          fullArtist = await cache.get(`artist:${artist.id}`, () => this.deezer.getArtist(artist.id));
        }
        const artistGenres = artistGenreMap.get(artist.id) ?? [];
        const result = scoreCandidate(
          {
            fanCount: typeof fullArtist.nb_fan === 'number' ? fullArtist.nb_fan : null,
            albumCount: typeof fullArtist.nb_album === 'number' ? fullArtist.nb_album : null,
            genreIds: artistGenres.map((genre) => genre.id),
            relatedness,
          },
          seedGenreIds,
          rankConfig,
        );
        return {
          artist: fullArtist,
          score: result.score,
          genres: artistGenres,
          popularityIndex: result.popularityIndex,
          relatedness,
          inLevelBand: result.inLevelBand,
          breakdown: result.breakdown,
          reasons: this.buildReasons(artistGenres, seedGenreIds, relatedness, fullArtist),
        };
      }),
    );

    const { selected, fallbackUsed } = this.selectByLevel(
      this.sortCandidates(scored),
      options.limit,
      rankConfig,
    );
    const artists = this.toDiscoveredArtists(selected);

    const tracks = options.includeTracks
      ? await this.collectTracks(cache, selected, rankConfig, options.limit, seedArtist.id)
      : [];

    return this.buildResult({
      seed: { type: 'artist', id: seedArtist.id, name: seedArtist.name },
      level: options.level,
      weights: options.weights,
      targetGenres: seedGenres,
      artists,
      tracks,
      cache,
      rankConfig,
      fallbackUsed,
    });
  }

  async discoverByGenre(request: DiscoveryRequest): Promise<DiscoveryResult> {
    const options = this.normalizeRequest(request);
    const cache = this.cache;
    const rankConfig = this.buildRankingConfig(options.level, options.weights);

    const genreList = await cache.get('genres', () => this.deezer.getGenres());
    const genre = this.resolveGenre(genreList.data, request.genreId, request.genreName);
    const genreMap = this.buildGenreMap(genreList.data);

    // /genre/:id/artists returns a global chart on Deezer's public API, so album
    // genre_id is the authoritative evidence; artist search supplies full popularity metadata.
    const [albums, artistSearch, chart] = await Promise.all([
      cache.get(`search:albums:${genre.name.toLowerCase()}`, () =>
        this.deezer.searchAlbums(genre.name, { limit: this.config.albumSearchLimit }),
      ),
      cache.get(`search:artists:${genre.name.toLowerCase()}`, () =>
        this.deezer.searchArtists(genre.name, { limit: this.config.artistSearchLimit }),
      ),
      cache.get(`genre:${genre.id}:artists`, () =>
        this.deezer.getGenreArtists(genre.id, { limit: this.config.chartFetchLimit }),
      ),
    ]);

    const verified = new Map<number, DeezerAlbum[]>();
    for (const album of albums.data) {
      if (album.genre_id !== genre.id || !album.artist) continue;
      const list = verified.get(album.artist.id) ?? [];
      list.push(album);
      verified.set(album.artist.id, list);
    }

    const fullArtists = new Map<number, DeezerArtist>();
    for (const artist of artistSearch.data) {
      fullArtists.set(artist.id, artist);
    }

    const chartExtras = chart.data
      .filter((artist) => !verified.has(artist.id))
      .slice(0, this.config.genreChartVerificationLimit);
    const artistSearchExtras = artistSearch.data
      .filter((artist) => !verified.has(artist.id))
      .slice(0, this.config.genreArtistVerificationLimit);
    await Promise.all([
      ...chartExtras.map((artist) => this.verifyArtistGenre(cache, artist.id, genre.id, verified)),
      ...artistSearchExtras.map((artist) => this.verifyArtistGenre(cache, artist.id, genre.id, verified)),
    ]);

    // Prefer candidates with the strongest album-level evidence, then cap enrichment work.
    const candidateIds = [...verified.keys()]
      .sort((a, b) => (verified.get(b)?.length ?? 0) - (verified.get(a)?.length ?? 0))
      .slice(0, this.config.maxCandidates);
    const enriched = await Promise.all(
      candidateIds.map(async (id) => {
        const known = fullArtists.get(id);
        const artist =
          known && typeof known.nb_fan === 'number' && typeof known.nb_album === 'number'
            ? known
            : await cache.get(`artist:${id}`, () => this.deezer.getArtist(id));
        return { artist, albums: verified.get(id) ?? [] };
      }),
    );

    const targetGenres: GenreRef[] = [{ id: genre.id, name: genre.name }];
    const scored: ScoredCandidate[] = enriched.map(({ artist, albums: artistAlbums }) => {
      const artistGenres = this.genreRefsFromAlbums(artistAlbums, genreMap);
      const result = scoreCandidate(
        {
          fanCount: typeof artist.nb_fan === 'number' ? artist.nb_fan : null,
          albumCount: typeof artist.nb_album === 'number' ? artist.nb_album : null,
          genreIds: artistGenres.map((item) => item.id),
          relatedness: null,
        },
        [genre.id],
        rankConfig,
      );
      return {
        artist,
        score: result.score,
        genres: artistGenres,
        popularityIndex: result.popularityIndex,
        relatedness: null,
        inLevelBand: result.inLevelBand,
        breakdown: result.breakdown,
        reasons: this.buildReasons(artistGenres, [genre.id], null, artist),
      };
    });

    const { selected, fallbackUsed } = this.selectByLevel(
      this.sortCandidates(scored),
      options.limit,
      rankConfig,
    );
    const artists = this.toDiscoveredArtists(selected);
    const tracks = options.includeTracks
      ? await this.collectTracks(cache, selected, rankConfig, options.limit)
      : [];

    return this.buildResult({
      seed: { type: 'genre', id: genre.id, name: genre.name },
      level: options.level,
      weights: options.weights,
      targetGenres,
      artists,
      tracks,
      cache,
      rankConfig,
      fallbackUsed,
    });
  }

  private normalizeRequest(request: DiscoveryRequest): {
    level: DiscoveryLevel;
    limit: number;
    includeTracks: boolean;
    weights: RankingWeights;
  } {
    const level = request.level ?? this.config.defaultLevel;
    if (!DISCOVERY_LEVELS.includes(level)) {
      throw new DiscoveryError(
        `level must be one of: ${DISCOVERY_LEVELS.join(', ')}`,
        'INVALID_INPUT',
        400,
      );
    }

    const limit = request.limit ?? this.config.defaultLimit;
    if (!Number.isInteger(limit) || limit < 1 || limit > this.config.maxLimit) {
      throw new DiscoveryError(`limit must be an integer between 1 and ${this.config.maxLimit}`, 'INVALID_INPUT', 400);
    }

    const weights: RankingWeights = { ...this.config.weights, ...request.weights };
    const values = [weights.genreSimilarity, weights.relatedness, weights.popularityFit];
    if (values.some((v) => !Number.isFinite(v) || v < 0 || v > 1) || values.reduce((a, b) => a + b, 0) <= 0) {
      throw new DiscoveryError('Ranking weights must be between 0 and 1 with a positive sum', 'INVALID_INPUT', 400);
    }

    return {
      level,
      limit,
      includeTracks: request.includeTracks ?? true,
      weights,
    };
  }

  private buildRankingConfig(level: DiscoveryLevel, weights: RankingWeights): RankingConfig {
    return {
      level,
      weights,
      fanLogMax: this.config.fanLogMax,
      albumLogMax: this.config.albumLogMax,
      trackRankLogMax: this.config.trackRankLogMax,
      undergroundMax: this.config.undergroundMax,
      mainstreamMin: this.config.mainstreamMin,
    };
  }

  private async resolveArtistSeed(cache: RequestCache, request: DiscoveryRequest): Promise<DeezerArtist> {
    if (request.artistId !== undefined) {
      const id = this.parsePositiveId(request.artistId, 'artistId');
      return cache.get(`artist:${id}`, () => this.deezer.getArtist(id));
    }
    if (request.artistName !== undefined) {
      const query = request.artistName.trim();
      if (!query) {
        throw new DiscoveryError('Artist name must not be empty', 'INVALID_INPUT', 400);
      }
      const search = await cache.get(`search:artists:${query.toLowerCase()}`, () =>
        this.deezer.searchArtists(query, { limit: 5 }),
      );
      const best =
        search.data.find((artist) => artist.name.toLowerCase() === query.toLowerCase()) ?? search.data[0];
      if (!best) {
        throw new DiscoveryError(`No Deezer artist found for "${query}"`, 'NOT_FOUND', 404);
      }
      return cache.get(`artist:${best.id}`, () => this.deezer.getArtist(best.id));
    }
    throw new DiscoveryError('Provide either artistId or artistName', 'INVALID_INPUT', 400);
  }

  private resolveGenre(
    genres: DeezerGenre[],
    genreId?: string | number,
    genreName?: string,
  ): GenreRef {
    if (genreId !== undefined) {
      const id = this.parseNonNegativeId(genreId, 'genreId');
      const found = genres.find((genre) => genre.id === id);
      if (!found) {
        throw new DiscoveryError(`Genre id ${id} was not found in Deezer's genre list`, 'NOT_FOUND', 404);
      }
      return { id: found.id, name: found.name };
    }
    if (genreName !== undefined) {
      const query = genreName.trim().toLowerCase();
      if (!query) {
        throw new DiscoveryError('Genre name must not be empty', 'INVALID_INPUT', 400);
      }
      const found = genres.find((genre) => genre.name.toLowerCase() === query);
      if (!found) {
        throw new DiscoveryError(`Genre "${genreName}" was not found in Deezer's genre list`, 'NOT_FOUND', 404);
      }
      return { id: found.id, name: found.name };
    }
    throw new DiscoveryError('Provide either genreId or genreName', 'INVALID_INPUT', 400);
  }

  private parsePositiveId(value: string | number, field: string): number {
    const parsed = typeof value === 'number' ? value : /^\d+$/.test(value.trim()) ? Number(value.trim()) : NaN;
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw new DiscoveryError(`${field} must be a positive integer`, 'INVALID_INPUT', 400);
    }
    return parsed;
  }

  private parseNonNegativeId(value: string | number, field: string): number {
    const parsed = typeof value === 'number' ? value : /^\d+$/.test(value.trim()) ? Number(value.trim()) : NaN;
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      throw new DiscoveryError(`${field} must be a non-negative integer`, 'INVALID_INPUT', 400);
    }
    return parsed;
  }

  private async verifyArtistGenre(
    cache: RequestCache,
    artistId: number,
    genreId: number,
    verified: Map<number, DeezerAlbum[]>,
  ): Promise<void> {
    const discography = await cache.get(`artist:${artistId}:albums`, () =>
      this.deezer.getArtistDiscography(artistId, { limit: this.config.albumFetchLimit }),
    );
    const matching = discography.data.filter((album) => album.genre_id === genreId);
    if (matching.length > 0) {
      verified.set(artistId, [...(verified.get(artistId) ?? []), ...matching]);
    }
  }

  private buildGenreMap(genres: DeezerGenre[]): Map<number, string> {
    return new Map(genres.map((genre) => [genre.id, genre.name]));
  }

  private genreRefsFromAlbums(albums: DeezerAlbum[], genreMap: Map<number, string>): GenreRef[] {
    const ids = new Set<number>();
    for (const album of albums) {
      if (typeof album.genre_id === 'number' && album.genre_id > 0) {
        ids.add(album.genre_id);
      }
      for (const genre of album.genres?.data ?? []) {
        if (genre.id > 0) ids.add(genre.id);
      }
    }
    // Only include IDs that can be named from Deezer's genre list; never invent genre names.
    return [...ids]
      .filter((id) => genreMap.has(id))
      .map((id) => ({ id, name: genreMap.get(id) as string }));
  }

  private buildReasons(
    artistGenres: GenreRef[],
    targetGenreIds: number[],
    relatedness: number | null,
    artist: DeezerArtist,
  ): string[] {
    const reasons: string[] = [];
    const overlap = artistGenres.filter((genre) => targetGenreIds.includes(genre.id));
    if (overlap.length > 0) {
      reasons.push(`Shares Deezer genre(s): ${overlap.map((genre) => genre.name).join(', ')}`);
    }
    if (relatedness !== null) {
      reasons.push(`Listed in Deezer related artists (relationship strength ${round2(relatedness)})`);
    }
    reasons.push(
      `Popularity signals: ${artist.nb_fan ?? 'unknown'} fans, ${artist.nb_album ?? 'unknown'} albums`,
    );
    return reasons;
  }

  private sortCandidates(candidates: ScoredCandidate[]): ScoredCandidate[] {
    return [...candidates].sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if ((b.relatedness ?? -1) !== (a.relatedness ?? -1)) return (b.relatedness ?? -1) - (a.relatedness ?? -1);
      return (b.artist.nb_fan ?? 0) - (a.artist.nb_fan ?? 0);
    });
  }

  private selectByLevel(
    sorted: ScoredCandidate[],
    limit: number,
    rankConfig: RankingConfig,
  ): { selected: ScoredCandidate[]; fallbackUsed: boolean } {
    const inBand = sorted.filter((candidate) => candidate.inLevelBand);
    const outOfBand = sorted.filter((candidate) => !candidate.inLevelBand);
    const fallbackUsed = inBand.length < limit && outOfBand.length > 0;
    return { selected: [...inBand, ...outOfBand].slice(0, limit), fallbackUsed };
  }

  private toDiscoveredArtists(candidates: ScoredCandidate[]): DiscoveredArtist[] {
    return candidates.map((candidate) => ({
      artist: candidate.artist,
      score: candidate.score,
      genres: candidate.genres,
      popularity: {
        fanCount: typeof candidate.artist.nb_fan === 'number' ? candidate.artist.nb_fan : null,
        albumCount: typeof candidate.artist.nb_album === 'number' ? candidate.artist.nb_album : null,
        index: candidate.popularityIndex,
      },
      relatedness: candidate.relatedness,
      breakdown: candidate.breakdown,
      reasons: candidate.reasons,
    }));
  }

  private async collectTracks(
    cache: RequestCache,
    recommendedArtists: ScoredCandidate[],
    rankConfig: RankingConfig,
    limit: number,
    excludeArtistId?: number,
  ): Promise<DiscoveredTrack[]> {
    const sources = recommendedArtists.slice(0, this.config.topTrackArtists);
    const lists = await Promise.all(
      sources.map(({ artist }) =>
        cache.get(`artist:${artist.id}:top`, () =>
          this.deezer.getArtistTopTracks(artist.id, { limit: this.config.tracksPerArtist }),
        ),
      ),
    );

    const artistScoreById = new Map(sources.map((item) => [item.artist.id, item.score]));
    const artistGenresById = new Map(sources.map((item) => [item.artist.id, item.genres]));
    const tracks = new Map<number, DiscoveredTrack>();

    for (const list of lists) {
      for (const track of list.data) {
        if (excludeArtistId !== undefined && track.artist.id === excludeArtistId) continue;
        if (tracks.has(track.id)) continue;
        tracks.set(track.id, {
          track,
          score: scoreTrack(track.rank, artistScoreById.get(track.artist.id) ?? 0.5, rankConfig),
          popularityRank: track.rank,
          genres: artistGenresById.get(track.artist.id) ?? [],
        });
      }
    }

    return [...tracks.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  private buildResult(params: {
    seed: DiscoverySeed;
    level: DiscoveryLevel;
    weights: RankingWeights;
    targetGenres: GenreRef[];
    artists: DiscoveredArtist[];
    tracks: DiscoveredTrack[];
    cache: RequestCache;
    rankConfig: RankingConfig;
    fallbackUsed: boolean;
  }): DiscoveryResult {
    const { level, rankConfig } = params;
    return {
      seed: params.seed,
      discoveryLevel: level,
      artists: params.artists,
      tracks: params.tracks,
      meta: {
        targetGenres: params.targetGenres,
        rankingWeights: params.weights,
        popularityFormula: POPULARITY_FORMULA,
        levelFilter: {
          applied:
            level === 'underground'
              ? 'underground-max'
              : level === 'mainstream'
                ? 'mainstream-min'
                : 'none',
          threshold:
            level === 'underground'
              ? rankConfig.undergroundMax
              : level === 'mainstream'
                ? rankConfig.mainstreamMin
                : null,
          fallbackUsed: params.fallbackUsed,
        },
        limitations: DISCOVERY_LIMITATIONS,
        cache: params.cache.getStats(),
      },
    };
  }
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export const discoveryService = new DiscoveryService({ cache: sharedRequestCache });
