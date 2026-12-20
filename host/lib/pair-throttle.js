/** In-memory failure window for the unauthenticated pairing endpoint. */
export function createPairThrottle({ now = Date.now, maxFailures = 8, windowMs = 60_000 } = {}) {
  const failures = new Map();

  function active(key) {
    const cutoff = now() - windowMs;
    const list = (failures.get(key) || []).filter((stamp) => stamp > cutoff);
    if (list.length) failures.set(key, list);
    else failures.delete(key);
    return list;
  }

  return {
    check(key) {
      const list = active(key);
      if (list.length < maxFailures) return { allowed: true };
      const retryMs = list[0] + windowMs - now();
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(retryMs / 1000)) };
    },
    fail(key) {
      const list = active(key);
      list.push(now());
      failures.set(key, list);
    },
    clear(key) {
      failures.delete(key);
    },
  };
}
