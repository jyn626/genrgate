import { request } from './http';
import type {
  CreateTasteProfileResponse,
  GetTasteProfileResponse,
  TasteFeedback,
  TasteFeedbackResponse,
  TasteModesResponse,
  TasteRecommendationResult,
  TasteRequest,
} from '../types/taste';

/** GET /api/taste/modes */
export function getTasteModes(): Promise<TasteModesResponse> {
  return request<TasteModesResponse>('/api/taste/modes');
}

/** POST /api/taste/profile */
export function createTasteProfile(body: TasteRequest): Promise<CreateTasteProfileResponse> {
  return request<CreateTasteProfileResponse>('/api/taste/profile', {
    method: 'POST',
    body,
  });
}

/** GET /api/taste/profile/:profileId */
export function getTasteProfile(profileId: string): Promise<GetTasteProfileResponse> {
  return request<GetTasteProfileResponse>(`/api/taste/profile/${encodeURIComponent(profileId)}`);
}

/** POST /api/taste/profile/:profileId/feedback */
export function submitTasteFeedback(
  profileId: string,
  feedback: TasteFeedback,
): Promise<TasteFeedbackResponse> {
  return request<TasteFeedbackResponse>(`/api/taste/profile/${encodeURIComponent(profileId)}/feedback`, {
    method: 'POST',
    body: feedback,
  });
}

/** POST /api/taste/recommendations */
export function getTasteRecommendations(body: TasteRequest): Promise<TasteRecommendationResult> {
  return request<TasteRecommendationResult>('/api/taste/recommendations', {
    method: 'POST',
    body,
  });
}

/**
 * GET /api/taste/recommendations?profileId=...&artists=A,B&mode=...
 * Convenience form for simple links/debugging; POST is preferred for full payloads.
 */
export function getTasteRecommendationsByQuery(params: {
  profileId?: string;
  artists?: string[];
  mode?: TasteRequest['mode'];
  limit?: number;
  includeTracks?: boolean;
}): Promise<TasteRecommendationResult> {
  return request<TasteRecommendationResult>('/api/taste/recommendations', {
    query: {
      profileId: params.profileId,
      artists: params.artists?.length ? params.artists.join(',') : undefined,
      mode: params.mode,
      limit: params.limit,
      includeTracks: params.includeTracks,
    },
  });
}
