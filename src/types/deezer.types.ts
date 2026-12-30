/** Response shapes returned by the public Deezer API (https://api.deezer.com). */

export interface DeezerArtistSummary {
  id: number;
  name: string;
  link: string;
  picture?: string;
  picture_small?: string;
  picture_medium?: string;
  picture_big?: string;
  picture_xl?: string;
  type: 'artist';
}

export interface DeezerAlbumSummary {
  id: number;
  title: string;
  link: string;
  cover?: string;
  cover_small?: string;
  cover_medium?: string;
  cover_big?: string;
  cover_xl?: string;
  md5_image?: string;
  type: 'album';
}

export interface DeezerArtist {
  id: number;
  name: string;
  link: string;
  share?: string;
  picture: string;
  picture_small: string;
  picture_medium: string;
  picture_big: string;
  picture_xl: string;
  nb_album: number;
  nb_fan: number;
  radio: boolean;
  tracklist: string;
  type: 'artist';
}

export interface DeezerGenre {
  id: number;
  name: string;
  picture: string;
  picture_small: string;
  picture_medium: string;
  picture_big: string;
  picture_xl: string;
  type: 'genre';
}

/** Summary returned by /genre/:id/artists; lacks link and popularity metadata. */
export interface DeezerChartArtist {
  id: number;
  name: string;
  picture: string;
  picture_small: string;
  picture_medium: string;
  picture_big: string;
  picture_xl: string;
  radio: boolean;
  tracklist: string;
  type: 'artist';
}

export interface DeezerAlbum {
  id: number;
  title: string;
  link: string;
  cover: string;
  cover_small: string;
  cover_medium: string;
  cover_big: string;
  cover_xl: string;
  md5_image?: string;
  genre_id?: number;
  genres?: { data: DeezerGenre[] };
  fans?: number;
  nb_tracks?: number;
  release_date?: string;
  record_type?: string;
  tracklist?: string;
  explicit_lyrics?: boolean;
  artist?: DeezerArtistSummary;
  type: 'album';
}

export interface DeezerAlbumDetail extends DeezerAlbum {
  upc?: string;
  share?: string;
  label?: string;
  nb_tracks?: number;
  duration?: number;
  available?: boolean;
  contributors?: Array<{ id: number; name: string; role?: string }>;
  artist: DeezerArtistSummary;
}

export interface DeezerTrack {
  id: number;
  readable: boolean;
  title: string;
  title_short: string;
  title_version: string;
  isrc?: string;
  link: string;
  duration: number;
  rank: number;
  explicit_lyrics: boolean;
  explicit_content_lyrics?: number;
  explicit_content_cover?: number;
  preview: string;
  md5_image?: string;
  position?: number;
  artist: DeezerArtistSummary;
  album: DeezerAlbumSummary;
  type: 'track';
}

/** Extra fields returned by /track/:id; bpm and gain are 0 when Deezer has no value. */
export interface DeezerTrackDetail extends DeezerTrack {
  share?: string;
  release_date?: string;
  bpm?: number;
  gain?: number;
  available_countries?: string[];
  contributors?: Array<{ id: number; name: string; role?: string }>;
}

export interface DeezerCollection<T> {
  data: T[];
  total: number;
  next?: string;
  prev?: string;
}

export interface DeezerSearchOptions {
  limit?: number;
  offset?: number;
}

/** Deezer sometimes returns HTTP 200 with an error object instead of data. */
export interface DeezerApiErrorResponse {
  error: {
    type: string;
    message: string;
    code: number;
  };
}
