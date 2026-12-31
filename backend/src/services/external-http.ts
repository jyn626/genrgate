import { ExternalProvider } from '../types/external.types';

export type ExternalErrorCode =
  | 'DISABLED'
  | 'AUTH_REQUIRED'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'NOT_FOUND'
  | 'UPSTREAM_ERROR'
  | 'INVALID_RESPONSE';

export class ExternalServiceError extends Error {
  constructor(
    message: string,
    public readonly code: ExternalErrorCode,
    public readonly statusCode: number,
    public readonly provider: ExternalProvider,
    public readonly upstreamStatus?: number,
  ) {
    super(message);
    this.name = 'ExternalServiceError';
  }
}

export interface ExternalHttpClientOptions {
  provider: ExternalProvider;
  baseUrl: string;
  userAgent: string;
  timeoutMs: number;
  minIntervalMs: number;
  headers?: Record<string, string>;
}

interface RequestOutcome {
  lastError: string | null;
  lastSuccessAt: string | null;
  throttledUntilMs: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function retryDelayMs(headers: Headers): number {
  const raw = headers.get('retry-after') ?? headers.get('x-ratelimit-reset-in');
  if (!raw) return 0;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) return 0;
  return Math.min(60_000, Math.ceil(seconds * 1000));
}

/** Per-provider throttled HTTP client shared by the optional external services. */
export class ExternalHttpClient {
  private readonly baseUrl: string;
  private readonly userAgent: string;
  private readonly timeoutMs: number;
  private readonly minIntervalMs: number;
  private readonly extraHeaders: Record<string, string>;
  private readonly provider: ExternalProvider;
  private queue: Promise<void> = Promise.resolve();
  private lastRequestStart = 0;
  private outcome: RequestOutcome = { lastError: null, lastSuccessAt: null, throttledUntilMs: 0 };

  constructor(options: ExternalHttpClientOptions) {
    this.provider = options.provider;
    this.baseUrl = options.baseUrl.endsWith('/') ? options.baseUrl : `${options.baseUrl}/`;
    this.userAgent = options.userAgent;
    this.timeoutMs = options.timeoutMs;
    this.minIntervalMs = options.minIntervalMs;
    this.extraHeaders = options.headers ?? {};
  }

  getStatus(): RequestOutcome {
    return { ...this.outcome };
  }

  async getJson<T>(path: string, parse: (payload: unknown) => T): Promise<T> {
    const now = Date.now();
    if (this.outcome.throttledUntilMs > now) {
      const waitSec = Math.ceil((this.outcome.throttledUntilMs - now) / 1000);
      const rateLimited = this.outcome.lastError?.includes('rate limited') ?? true;
      throw new ExternalServiceError(
        rateLimited
          ? `${this.provider} is rate limited; retry after ${waitSec}s`
          : `${this.provider} is temporarily unavailable; backing off for ${waitSec}s`,
        rateLimited ? 'RATE_LIMITED' : 'UPSTREAM_ERROR',
        rateLimited ? 429 : 503,
        this.provider,
      );
    }

    const url = new URL(path.replace(/^\//, ''), this.baseUrl);
    const acquire = this.queue.then(async () => {
      if (this.outcome.throttledUntilMs > Date.now()) {
        throw new ExternalServiceError(
          `${this.provider} is backing off after an upstream failure`,
          'UPSTREAM_ERROR',
          503,
          this.provider,
        );
      }
      const waitMs = this.lastRequestStart + this.minIntervalMs - Date.now();
      if (waitMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
      }
      this.lastRequestStart = Date.now();
    });
    this.queue = acquire.catch(() => undefined);
    await acquire;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(url.toString(), {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': this.userAgent,
          ...this.extraHeaders,
        },
        signal: controller.signal,
      });

      if (response.status === 401 || response.status === 403) {
        throw new ExternalServiceError(
          `${this.provider} rejected the request; valid credentials are required`,
          'AUTH_REQUIRED',
          401,
          this.provider,
          response.status,
        );
      }
      if (response.status === 404) {
        throw new ExternalServiceError(`${this.provider} record not found`, 'NOT_FOUND', 404, this.provider, 404);
      }
      if (response.status === 429 || response.status === 503) {
        const delay = retryDelayMs(response.headers);
        this.outcome = {
          ...this.outcome,
          throttledUntilMs: Date.now() + (delay || Math.max(this.minIntervalMs, 10_000)),
          lastError: `${this.provider} rate limited (HTTP ${response.status})`,
        };
        throw new ExternalServiceError(
          `${this.provider} is rate limited or globally overloaded (HTTP ${response.status})`,
          'RATE_LIMITED',
          503,
          this.provider,
          response.status,
        );
      }
      if (!response.ok) {
        throw new ExternalServiceError(
          `${this.provider} returned HTTP ${response.status}`,
          'UPSTREAM_ERROR',
          502,
          this.provider,
          response.status,
        );
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new ExternalServiceError(`${this.provider} returned invalid JSON`, 'INVALID_RESPONSE', 502, this.provider);
      }
      const value = parse(payload);
      this.outcome = { ...this.outcome, lastError: null, lastSuccessAt: new Date().toISOString() };
      return value;
    } catch (error) {
      if (error instanceof ExternalServiceError) {
        if (error.code !== 'RATE_LIMITED') {
          this.outcome = { ...this.outcome, lastError: error.message };
        }
        throw error;
      }
      const message = controller.signal.aborted
        ? `${this.provider} request timed out after ${this.timeoutMs}ms`
        : `Unable to reach ${this.provider}`;
      this.outcome = {
        ...this.outcome,
        lastError: message,
        throttledUntilMs: Date.now() + 10_000,
      };
      throw new ExternalServiceError(
        message,
        controller.signal.aborted ? 'TIMEOUT' : 'UPSTREAM_ERROR',
        controller.signal.aborted ? 504 : 502,
        this.provider,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}

export function parsePositiveIntEnv(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

export function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

export function asIdentifier(value: unknown): string | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  return asNonEmptyString(value);
}
