import { request } from './http';
import type {
  DeezerAlbum,
  DeezerArtist,
  DeezerCollection,
  DeezerGenre,
  DeezerSearchOptions,
  DeezerTrack,
} from '../types/deezer';

export type SearchArtistsResult = DeezerCollection<DeezerArtist>;
export type SearchTracksResult = DeezerCollection<DeezerTrack>;
export type SearchAlbumsResult = DeezerCollection<DeezerAlbum>;
export type ArtistDiscographyResult = DeezerCollection<DeezerAlbum>;

function searchQuery(query: string, options?: DeezerSearchOptions) {
  return {
    q: query,
    limit: options?.limit,
    offset: options?.offset,
  };
}

/** GET /api/deezer/search/artists?q=... */
export function searchArtists(query: string, options?: DeezerSearchOptions): Promise<SearchArtistsResult> {
  return request<SearchArtistsResult>('/api/deezer/search/artists', {
    query: searchQuery(query, options),
  });
}

/** GET /api/deezer/search/tracks?q=... */
export function searchTracks(query: string, options?: DeezerSearchOptions): Promise<SearchTracksResult> {
  return request<SearchTracksResult>('/api/deezer/search/tracks', {
    query: searchQuery(query, options),
  });
}

/** GET /api/deezer/search/albums?q=... */
export function searchAlbums(query: string, options?: DeezerSearchOptions): Promise<SearchAlbumsResult> {
  return request<SearchAlbumsResult>('/api/deezer/search/albums', {
    query: searchQuery(query, options),
  });
}

/** GET /api/deezer/artists/:id */
export function getArtist(id: number | string): Promise<DeezerArtist> {
  return request<DeezerArtist>(`/api/deezer/artists/${encodeURIComponent(String(id))}`);
}

/** GET /api/deezer/artists/:id/albums */
export function getArtistDiscography(
  id: number | string,
  options?: DeezerSearchOptions,
): Promise<ArtistDiscographyResult> {
  return request<ArtistDiscographyResult>(`/api/deezer/artists/${encodeURIComponent(String(id))}/albums`, {
    query: {
      limit: options?.limit,
      offset: options?.offset,
    },
  });
}

/**
 * GET /api/discovery/genres
 * Convenience re-exported for search/picker UIs (Deezer genre list endpoint is exposed via discovery routes).
 */
export function listGenres(): Promise<DeezerCollection<DeezerGenre>> {
  return request<DeezerCollection<DeezerGenre>>('/api/discovery/genres');
}
