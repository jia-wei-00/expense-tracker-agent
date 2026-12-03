/** TTLs (in seconds) for KV cache entries. */
export const CACHE_TTL = {
  CATEGORIES: 300,
  /** Remote on / off switches; the shortest TTL KV allows. */
  FEATURE_FLAGS: 60,
} as const;

/**
 * Version segment of each KV key. Bump it when what a key may hold changes, so
 * entries written under the old rule are never read again (they expire by TTL).
 * Categories are at v2 since lists cached before the owner-only filter could
 * hold other users' categories.
 */
export const CACHE_KEY_VERSION = {
  CATEGORIES: "v2",
} as const;
