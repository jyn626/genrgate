import { isApiErrorResponse, type ApiErrorResponse } from '../types/common';

export interface ApiRequestOptions extends Omit<RequestInit, 'body'> {
  /** Query params. Undefined/null values are omitted. */
  query?: Record<string, string | number | boolean | undefined | null>;
  /** JSON request body (automatically stringified). */
  body?: unknown;
}

/** Normalized error for UI error/loading state handling. */
export class ApiError extends Error {
  readonly name = 'ApiError';

  constructor(
    message: string,
    public readonly status: number,
    /** Backend error.code when available (e.g. INVALID_INPUT, NOT_FOUND, RATE_LIMITED). */
    public readonly code: string,
    /** Raw parsed response body when available. */
    public readonly body?: unknown,
  ) {
    super(message);
  }

  get isNotFound(): boolean {
    return this.status === 404 || this.code === 'NOT_FOUND';
  }

  get isValidationError(): boolean {
    return this.status === 400 || this.code === 'INVALID_INPUT';
  }
}

const DEFAULT_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');

/** Builds a URL against the configured API base (or same-origin when empty). */
export function apiUrl(path: string, query?: ApiRequestOptions['query']): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const base = DEFAULT_BASE_URL || window.location.origin;
  const url = new URL(`${DEFAULT_BASE_URL}${normalizedPath}`, base);

  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null || value === '') continue;
      url.searchParams.set(key, String(value));
    }
  }

  // For relative base URLs, return a root-relative path so Vite proxy works in dev.
  if (!DEFAULT_BASE_URL) {
    return `${url.pathname}${url.search}${url.hash}`;
  }
  return url.toString();
}

async function parseResponseBody(response: Response): Promise<unknown> {
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    try {
      return await response.json();
    } catch {
      return undefined;
    }
  }

  const text = await response.text();
  return text.length > 0 ? text : undefined;
}

function toApiError(status: number, body: unknown, fallback: string): ApiError {
  if (isApiErrorResponse(body)) {
    return new ApiError(body.error.message, status, body.error.code, body);
  }

  if (typeof body === 'string' && body.trim()) {
    return new ApiError(body, status, 'HTTP_ERROR', body);
  }

  return new ApiError(fallback, status, 'HTTP_ERROR', body);
}

/**
 * Low-level JSON request helper used by all endpoint clients.
 * Throws ApiError for backend error responses and network/parse failures.
 */
export async function request<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const { query, body, headers, ...init } = options;
  const url = apiUrl(path, query);

  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Network request failed';
    throw new ApiError(message, 0, 'NETWORK_ERROR');
  }

  const parsed = await parseResponseBody(response);

  if (!response.ok) {
    throw toApiError(response.status, parsed, `Request failed (${response.status})`);
  }

  return parsed as T;
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return 'Something went wrong';
}
