/** TTLs (in seconds) for KV cache entries. */
export const CACHE_TTL = {
  CATEGORIES: 300,
  /** Remote on / off switches; the shortest TTL KV allows. */
  FEATURE_FLAGS: 60,
} as const;
