interface CacheEntry {
  value: Promise<unknown>;
  expiresAt: number;
}

/**
 * Per-discovery deduplication and short-lived in-memory cache for Deezer requests.
 * Failed requests are never cached so transient errors can be retried.
 */
export class RequestCache {
  private readonly entries = new Map<string, CacheEntry>();
  private hits = 0;
  private misses = 0;

  constructor(private readonly ttlMs: number) {}

  async get<T>(key: string, loader: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const existing = this.entries.get(key);

    if (existing && existing.expiresAt > now) {
      this.hits += 1;
      return existing.value as Promise<T>;
    }

    this.misses += 1;
    const promise = loader().catch((error) => {
      this.entries.delete(key);
      throw error;
    });
    this.entries.set(key, { value: promise, expiresAt: now + this.ttlMs });
    return promise;
  }

  getStats(): { hits: number; misses: number } {
    return { hits: this.hits, misses: this.misses };
  }
}

/** Shared across discovery and taste engines to deduplicate overlapping Deezer lookups. */
export const sharedRequestCache = new RequestCache(60_000);
