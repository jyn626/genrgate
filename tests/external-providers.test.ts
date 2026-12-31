import express from 'express';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { RequestCache } from '../src/discovery/request-cache';
import {
  extractMusicBrainzIds,
  findUniqueExactNameMatch,
  isExactReleaseMatch,
  isMbid,
  isSameRecordingByIsrc,
  normalizeExactName,
  yearOfDate,
} from '../src/discovery/external-identity';
import { errorHandler, notFoundHandler } from '../src/middleware/error.middleware';
import { createExternalRoutes } from '../src/routes/external.routes';
import { createTasteRoutes } from '../src/routes/taste.routes';
import { DiscogsService } from '../src/services/discogs.service';
import { ExternalDiscoveryService } from '../src/services/external-discovery.service';
import { ExternalHttpClient } from '../src/services/external-http';
import { ListenBrainzService } from '../src/services/listenbrainz.service';
import { MusicBrainzService } from '../src/services/musicbrainz.service';
import { TasteService } from '../src/services/taste.service';
import { FixtureDeezerClient } from './helpers/deezer-client';

const fixturePath = path.join(__dirname, 'fixtures', 'deezer-recordings.json');
const SEED_MBID = 'a74b1b7f-71a5-4011-9441-d0b5e4122711'; // Radiohead
const CANDIDATE_MBID = '084308bd-1654-436f-ba03-df6697104e19'; // Green Day
const RECORDING_MBID = '9e59e5a3-033e-4f83-bf0f-94a4edf6d8e9';

function deezerArtist(id: number, name: string) {
  return {
    id,
    name,
    link: '',
    picture: '',
    picture_small: '',
    picture_medium: '',
    picture_big: '',
    picture_xl: '',
    nb_album: 10,
    nb_fan: 1000,
    radio: true,
    tracklist: '',
    type: 'artist' as const,
  };
}

function fakeClient(handler: (path: string) => unknown) {
  return {
    getJson: jest.fn(async (requestPath: string, parse: (payload: unknown) => unknown) => parse(handler(requestPath))),
    getStatus: jest.fn(() => ({ lastError: null, lastSuccessAt: null, throttledUntilMs: 0 })),
  } as unknown as ExternalHttpClient;
}

function musicBrainzArtist(mbid: string, name: string, deezerArtistId: number | null, relations: unknown[] = []) {
  return {
    id: mbid,
    name,
    country: 'GB',
    'life-span': { begin: '1985' },
    genres: [{ name: 'art rock', count: 12 }],
    tags: [{ name: 'experimental', count: 4 }, { name: 'ignored zero votes', count: 0 }],
    relations,
  };
}

const MB_RELATIONS = [
  {
    type: 'influenced by',
    'target-type': 'artist',
    artist: { id: SEED_MBID, name: 'Radiohead' },
  },
  {
    type: 'free streaming',
    'target-type': 'url',
    url: { resource: 'https://www.deezer.com/artist/27' },
  },
];

describe('cross-provider identity rules', () => {
  it('requires exact normalized names and compatible country/disambiguation, rejecting homonyms', () => {
    expect(normalizeExactName('  The Velvet  Underground! ')).toBe('the velvet underground');
    expect(isMbid(SEED_MBID.toUpperCase())).toBe(true);
    expect(isMbid('not-a-uuid')).toBe(false);
    const candidates = [
      { name: 'The Beatles', country: 'GB' },
      { name: 'The Beatles', country: 'US' },
    ];
    expect(findUniqueExactNameMatch(candidates, { name: 'The beatles' })).toBeNull();
    expect(findUniqueExactNameMatch(candidates, { name: 'The Beatles', country: 'GB' })).toEqual(candidates[0]);
    expect(findUniqueExactNameMatch(candidates, { name: 'Beatles' })).toBeNull();
  });

  it('matches recordings by ISRC and Discogs releases by published MusicBrainz identifiers', () => {
    expect(isSameRecordingByIsrc(['USCM51100547'], ['uscm-51100547'])).toBe(true);
    expect(isSameRecordingByIsrc(['USCM51100547'], ['GBAYE1234567'])).toBe(false);
    expect(extractMusicBrainzIds([
      { type: 'MusicBrainz Release Group ID', value: SEED_MBID },
      { type: 'ISRC', value: 'USCM51100547' },
    ])).toEqual([SEED_MBID]);
    expect(isExactReleaseMatch(
      { title: 'Dummy', artistName: 'Portishead', year: 1994 },
      { title: 'dummy!', artistName: 'Portishead', year: 1994 },
    )).toBe(true);
    expect(yearOfDate('1994-08-22')).toBe(1994);
  });
});

describe('optional provider services', () => {
  it('MusicBrainz parses genres, tags, relationships, and Deezer URL identifier links', async () => {
    const service = new MusicBrainzService({
      client: fakeClient((requestPath) =>
        requestPath.startsWith('artist/')
          ? musicBrainzArtist(CANDIDATE_MBID, 'Green Day', 27, MB_RELATIONS)
          : { artists: [musicBrainzArtist(CANDIDATE_MBID, 'Green Day', null)] },
      ),
    });
    const detail = await service.getArtistDetail(CANDIDATE_MBID);
    expect(detail?.deezerArtistId).toBe(27);
    expect(detail?.genres.map((g) => g.name)).toEqual(['art rock']);
    expect(detail?.relationships[0].targetId).toBe(SEED_MBID);
    expect(detail?.tags.map((t) => t.name)).toEqual(['experimental']);
    const found = await service.searchArtist('Green Day');
    expect(found?.externalId).toBe(CANDIDATE_MBID);
    expect(service.getStatus().authentication).toBe('none');
  });

  it('Discogs stays disabled without credentials and never calls the API', async () => {
    const service = new DiscogsService({ token: undefined, key: undefined, secret: undefined });
    expect(service.isConfigured()).toBe(false);
    expect(await service.searchArtist('Radiohead')).toBeNull();
    expect(service.getStatus().configured).toBe(false);
    expect(service.getStatus().attribution).toContain('Discogs');
  });

  it('Discogs parses CC0 catalogue fields and MusicBrainz identifier bridges', async () => {
    const service = new DiscogsService({
      token: 'test-token',
      client: fakeClient((requestPath) =>
        requestPath.startsWith('artists/123/releases')
          ? {
              releases: [
                {
                  id: 555,
                  title: 'OK Computer',
                  released: '1997',
                  genres: ['Alternative Rock'],
                  styles: ['Art Rock'],
                  label: 'Parlophone',
                  format: 'Vinyl',
                  identifiers: [{ type: 'MusicBrainz Release Group ID', value: SEED_MBID }],
                },
              ],
            }
          : { results: [{ id: 123, title: 'Radiohead', type: 'artist' }] },
      ),
    });
    const artist = await service.searchArtist('Radiohead');
    expect(artist?.externalId).toBe('123');
    expect(artist?.source.label).toContain('Data provided by Discogs');
    const releases = await service.getArtistReleases('123');
    expect(releases[0].labels).toEqual(['Parlophone']);
    expect(releases[0].musicBrainzIds).toEqual([SEED_MBID]);
    expect(releases[0].genres.map((g) => g.name)).toEqual(['Alternative Rock', 'Art Rock']);
  });

  it('ListenBrainz separates user-history CF from seed-artist LB radio', async () => {
    const service = new ListenBrainzService({
      client: fakeClient((requestPath) => {
        if (requestPath.startsWith('1/lb-radio/artist/')) {
          return {
            [CANDIDATE_MBID]: [
              {
                recording_mbid: RECORDING_MBID,
                similar_artist_mbid: CANDIDATE_MBID,
                similar_artist_name: 'Green Day',
                total_listen_count: 7,
              },
            ],
          };
        }
        if (requestPath.startsWith('1/cf/recommendation/user/')) {
          return {
            payload: { mbids: [{ recording_mbid: RECORDING_MBID, score: 0.081 }], model_id: 'model-1', last_updated: 1751180726 },
          };
        }
        return {
          [RECORDING_MBID]: {
            artist: {
              artists: [{ artist_mbid: CANDIDATE_MBID, name: 'Green Day', area: 'United States', rels: { 'free streaming': 'https://www.deezer.com/artist/27' } }],
            },
            recording: { name: 'Basket Case', first_release_date: '1994-01-01', isrcs: ['USIR29400123'] },
            release: { name: 'Dookie', year: 1994 },
            tag: { recording: [{ tag: 'punk rock', count: 9, genre_mbid: SEED_MBID }] },
          },
        };
      }),
    });
    const radio = await service.getSeedArtistRadio(SEED_MBID);
    expect(radio[0].artist.externalId).toBe(CANDIDATE_MBID);
    expect(radio[0].listenCount).toBe(7);
    const userHistory = await service.getUserHistoryRecommendations('iliekcomputers');
    expect(userHistory.kind).toBe('listenbrainz-user-history-cf');
    expect(userHistory.modelId).toBe('model-1');
    expect(userHistory.recordings[0]).toMatchObject({
      title: 'Basket Case',
      cfScore: 0.081,
      isrcs: ['USIR29400123'],
      artistId: CANDIDATE_MBID,
    });
    expect(userHistory.recordings[0].source.provider).toBe('listenbrainz');
    await expect(service.getUserHistoryRecommendations('../bad')).rejects.toThrow('Invalid ListenBrainz username');
  });
});

describe('ExternalDiscoveryService with contrasting taste profiles', () => {
  function buildService(handlers: {
    mbSearch?: (name: string) => unknown;
    mbDetail?: (mbid: string) => unknown;
    discogs?: (path: string) => unknown;
    radio?: (path: string) => unknown;
  }) {
    const mb = new MusicBrainzService({
      client: fakeClient((requestPath) =>
        requestPath.includes('query=')
          ? { artists: [handlers.mbSearch?.(requestPath) ?? null] }
          : handlers.mbDetail?.(requestPath.split('/')[1].split('?')[0]) ?? null,
      ),
    });
    const discogs = new DiscogsService({
      token: 'test-token',
      client: fakeClient((requestPath) => handlers.discogs?.(requestPath) ?? { results: [], releases: [] }),
    });
    const lb = new ListenBrainzService({
      client: fakeClient((requestPath) => handlers.radio?.(requestPath) ?? {}),
    });
    return new ExternalDiscoveryService({
      musicBrainz: mb,
      discogs,
      listenBrainz: lb,
      cache: new RequestCache(60_000),
      maxAnnotatedSeeds: 2,
      maxAnnotatedCandidates: 3,
    });
  }

  function profile(seedNames: string[], seedIds: number[]) {
    return {
      artists: seedNames.map((name, index) => ({
        artist: deezerArtist(seedIds[index], name),
        genres: [],
        eraWeights: {},
        explicitRatio: null,
        recordTypes: {},
        labels: [],
        related: [],
      })),
      tracks: [],
      genres: [],
      genreWeights: {},
      genreNames: {},
      adjacentGenres: [],
      eraWeights: {},
      attributes: { explicitRatio: null, recordTypes: {}, labels: [] },
      feedback: { liked: [], disliked: [], known: [], boost: [], discountedSources: [] },
      limitations: [],
    };
  }

  function scoredCandidate(id: number, name: string, baseScore = 0.7) {
    return {
      artist: deezerArtist(id, name),
      genres: [],
      eraWeights: {},
      attributes: { explicitRatio: null, recordTypes: {}, labels: [] },
      popularityIndex: 0.4,
      connections: [],
      adjacentGenres: [],
      sourceKinds: ['related-hop-1'],
      baseScore,
      modeAdjustment: 0,
      feedbackAdjustment: 0,
      externalBonus: 0,
      external: null,
      breakdown: { tasteSimilarity: 0.6, connectionStrength: 0.5, obscurityFit: 0.5, diversityPenalty: null },
      reasons: [],
    };
  }

  it('adds identifier-backed relationships and tags for indie roots, never for similarly named homonyms', async () => {
    const service = buildService({
      mbSearch: (requestPath) => {
        const query = decodeURIComponent(requestPath.replace(/\+/g, ' ')).toLowerCase();
        if (query.includes('guided by voices')) return musicBrainzArtist(SEED_MBID, 'Guided by Voices', 1001);
        if (query.includes('lou reed')) return musicBrainzArtist(CANDIDATE_MBID, 'Lou Reed', 27, MB_RELATIONS);
        return null;
      },
      mbDetail: (mbid) => mbid === SEED_MBID
        ? musicBrainzArtist(SEED_MBID, 'Guided by Voices', 1001)
        : musicBrainzArtist(CANDIDATE_MBID, 'Lou Reed', 27, MB_RELATIONS),
      radio: () => ({ [CANDIDATE_MBID]: [{ recording_mbid: RECORDING_MBID, similar_artist_mbid: CANDIDATE_MBID, similar_artist_name: 'Lou Reed', total_listen_count: 2 }] }),
    });
    const indieProfile = profile(['Guided by Voices', 'Pavement'], [1001, 1002]);
    const result = await service.annotateCandidateSignals(indieProfile, [
      scoredCandidate(27, 'Lou Reed'),
      scoredCandidate(999, 'Lou Reedtribute'),
    ]);
    const signal = result.signals.get(27);
    expect(signal?.relationships[0].targetId).toBe(SEED_MBID);
    expect(signal?.sharedTags).toContain('art rock');
    expect(signal?.rankingBonus).toBeGreaterThan(0);
    expect(signal?.rankingBonus).toBeLessThanOrEqual(0.15);
    expect(signal?.sources.some((s) => s.provider === 'musicbrainz')).toBe(true);
    expect(signal?.communityListenCount).toBe(2);
    expect(signal?.releaseEvidence.join(' ')).not.toMatch(/obscure|underground/i);
    expect(result.signals.has(999)).toBe(false);
  });

  it('rejects a Deezer-to-MusicBrainz identity when the published Deezer link disagrees', async () => {
    const service = buildService({
      mbSearch: () => musicBrainzArtist(CANDIDATE_MBID, 'PinkPantheress', 27), // links to Deezer 27, not 555
      mbDetail: (mbid) => musicBrainzArtist(mbid, 'PinkPantheress', 27),
    });
    const popProfile = profile(['NewJeans', 'FKA twigs'], [2001, 2002]);
    const result = await service.annotateCandidateSignals(popProfile, [scoredCandidate(555, 'PinkPantheress')]);
    expect(result.signals.size).toBe(0);
  });

  it('degrades gracefully when every external API is unavailable, without affecting Deezer scoring', async () => {
    const unavailable = {
      getJson: jest.fn(async () => {
        throw new Error('upstream down');
      }),
      getStatus: jest.fn(() => ({ lastError: 'upstream down', lastSuccessAt: null, throttledUntilMs: 0 })),
    } as unknown as ExternalHttpClient;
    const service = new ExternalDiscoveryService({
      musicBrainz: new MusicBrainzService({ client: unavailable }),
      discogs: new DiscogsService({ enabled: false }),
      listenBrainz: new ListenBrainzService({ enabled: false }),
      cache: new RequestCache(60_000),
    });
    const result = await service.annotateCandidateSignals(
      profile(['My Bloody Valentine', 'Slowdive'], [3001, 3002]),
      [scoredCandidate(3003, 'Cranes')],
    );
    expect(result.signals.size).toBe(0);
    expect(result.notes.length).toBeGreaterThan(0);
    expect(result.status.limitations.join(' ')).toContain('identifiers');
  });
});

describe('external API routes and opt-in taste enrichment', () => {
  function createServer() {
    const mb = new MusicBrainzService({
      client: fakeClient((requestPath) =>
        requestPath.startsWith('artist/')
          ? musicBrainzArtist(CANDIDATE_MBID, 'Green Day', 27, MB_RELATIONS)
          : { artists: [musicBrainzArtist(CANDIDATE_MBID, 'Green Day', 27)] },
      ),
    });
    const discogs = new DiscogsService({ enabled: false });
    const lb = new ListenBrainzService({
      client: fakeClient((requestPath) =>
        requestPath.startsWith('1/lb-radio/artist/')
          ? { [CANDIDATE_MBID]: [{ recording_mbid: RECORDING_MBID, similar_artist_mbid: CANDIDATE_MBID, similar_artist_name: 'Green Day', total_listen_count: 5 }] }
          : { payload: { mbids: [] } },
      ),
    });
    const external = new ExternalDiscoveryService({
      musicBrainz: mb,
      discogs,
      listenBrainz: lb,
      cache: new RequestCache(60_000),
    });
    const taste = new TasteService({
      deezer: new FixtureDeezerClient(fixturePath),
      cache: new RequestCache(60_000),
      external,
    });
    const app = express();
    app.use(express.json());
    app.use('/api/external', createExternalRoutes(external));
    app.use('/api/taste', createTasteRoutes(taste));
    app.use(notFoundHandler);
    app.use(errorHandler);
    const server = app.listen(0);
    return { server, port: (server.address() as AddressInfo).port };
  }

  let server: ReturnType<typeof createServer>['server'];
  let base: string;

  beforeAll(() => {
    const created = createServer();
    server = created.server;
    base = `http://127.0.0.1:${created.port}`;
  });

  afterAll(() => server.close());

  async function get(requestPath: string) {
    const response = await fetch(`${base}${requestPath}`);
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  }

  it('reports provider status, attribution, rate limits, and limitations', async () => {
    const { status, body } = await get('/api/external/status');
    expect(status).toBe(200);
    expect(body.providers.map((p: any) => p.provider)).toEqual(['musicbrainz', 'discogs', 'listenbrainz']);
    expect(body.limitations.join(' ')).toContain('identifiers');
    expect(body.providers[1].configured).toBe(false);
  });

  it('returns normalized external artist context with source attribution', async () => {
    const { status, body } = await get(`/api/external/artist?deezerId=27&mbid=${SEED_MBID}`);
    expect(status).toBe(200);
    expect(body.artist.externalId).toBe(CANDIDATE_MBID);
    expect(body.sources.some((s: any) => s.provider === 'musicbrainz')).toBe(true);
  });

  it('rejects invalid MBIDs and usernames with the standard error shape', async () => {
    const badMbid = await get('/api/external/radio/artist/not-a-uuid');
    expect(badMbid.status).toBe(400);
    expect(badMbid.body.error.code).toBe('INVALID_INPUT');
    const badUser = await get('/api/external/recommendations/user/bad..user');
    expect(badUser.status).toBe(400);
    expect(badUser.body.error.code).toBe('INVALID_INPUT');
  });

  it('keeps seed-artist radio and user-history CF endpoints distinct', async () => {
    const radio = await get(`/api/external/radio/artist/${SEED_MBID}?mode=medium`);
    expect(radio.status).toBe(200);
    expect(radio.body.kind).toBe('listenbrainz-seed-artist-radio');
    expect(radio.body.recommendations[0].artist.externalId).toBe(CANDIDATE_MBID);
    const user = await get('/api/external/recommendations/user/iliekcomputers');
    expect(user.status).toBe(200);
    expect(user.body.kind).toBe('listenbrainz-user-history-cf');
    expect(user.body.recordings).toEqual([]);
  });

  it('preserves Deezer taste recommendations when external enrichment is off or on', async () => {
    const baseline = await fetch(`${base}/api/taste/recommendations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ artists: ['Guided by Voices', 'Pavement'], mode: 'familiar', limit: 4, includeTracks: false }),
    });
    const plain = (await baseline.json()) as Record<string, any>;
    expect(baseline.status).toBe(200);
    expect(plain.artists.length).toBeGreaterThan(0);
    expect(plain.meta.external).toBeUndefined();

    const enriched = await fetch(`${base}/api/taste/recommendations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        artists: ['Guided by Voices', 'Pavement'],
        mode: 'familiar',
        limit: 4,
        includeTracks: false,
        external: { enabled: true, listenbrainzUser: 'iliekcomputers' },
      }),
    });
    const result = (await enriched.json()) as Record<string, any>;
    expect(enriched.status).toBe(200);
    expect(result.artists.length).toBeGreaterThan(0);
    expect(result.meta.external.enabled).toBe(true);
    expect(result.meta.external.providers).toHaveLength(3);
    expect(result.externalUserHistory.kind).toBe('listenbrainz-user-history-cf');
    expect(result.meta.limitations.join(' ')).toContain('identifiers');
  });
});
