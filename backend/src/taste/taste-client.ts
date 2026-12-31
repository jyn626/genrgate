import { DeezerService } from '../services/deezer.service';

/** Deezer methods used by the taste-based recommendation engine. */
export type TasteDeezerClient = Pick<
  DeezerService,
  | 'getGenres'
  | 'getArtist'
  | 'getArtistRelated'
  | 'getArtistDiscography'
  | 'getAlbum'
  | 'getTrack'
  | 'getArtistRadio'
  | 'getArtistTopTracks'
  | 'searchArtists'
  | 'searchTracks'
  | 'searchAlbums'
>;
