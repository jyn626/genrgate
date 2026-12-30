import { request } from './http';
import type { DeezerCollection, DeezerGenre } from '../types/deezer';
import type {
  DiscoveryLevelsResponse,
  DiscoveryResult,
  DiscoverySearchParams,
} from '../types/discovery';

function discoveryQuery(params: DiscoverySearchParams = {}) {
  return {
    q: params.q,
    level: params.level,
    limit: params.limit,
    includeTracks: params.includeTracks,
    genreWeight: params.genreWeight,
    relatednessWeight: params.relatednessWeight,
    popularityWeight: params.popularityWeight,
  };
}

/** GET /api/discovery/levels */
export function getDiscoveryLevels(): Promise<DiscoveryLevelsResponse> {
  return request<DiscoveryLevelsResponse>('/api/discovery/levels');
}

/** GET /api/discovery/genres */
export function getDiscoveryGenres(): Promise<DeezerCollection<DeezerGenre>> {
  return request<DeezerCollection<DeezerGenre>>('/api/discovery/genres');
}

/** GET /api/discovery/artist/:id */
export function discoverByArtistId(
  id: number | string,
  params: Omit<DiscoverySearchParams, 'q'> = {},
): Promise<DiscoveryResult> {
  return request<DiscoveryResult>(`/api/discovery/artist/${encodeURIComponent(String(id))}`, {
    query: discoveryQuery(params),
  });
}

/** GET /api/discovery/artist?q=... */
export function discoverByArtistName(
  name: string,
  params: Omit<DiscoverySearchParams, 'q'> = {},
): Promise<DiscoveryResult> {
  return request<DiscoveryResult>('/api/discovery/artist', {
    query: discoveryQuery({ ...params, q: name }),
  });
}

/** GET /api/discovery/genre/:id */
export function discoverByGenreId(
  id: number | string,
  params: Omit<DiscoverySearchParams, 'q'> = {},
): Promise<DiscoveryResult> {
  return request<DiscoveryResult>(`/api/discovery/genre/${encodeURIComponent(String(id))}`, {
    query: discoveryQuery(params),
  });
}

/** GET /api/discovery/genre?q=... */
export function discoverByGenreName(
  name: string,
  params: Omit<DiscoverySearchParams, 'q'> = {},
): Promise<DiscoveryResult> {
  return request<DiscoveryResult>('/api/discovery/genre', {
    query: discoveryQuery({ ...params, q: name }),
  });
}
