// In-memory token buckets (R-23 / R-15c). No dependencies. Keys never leave this process:
// they are not logged and not sent to analytics.
export function createLimiter({ capacity, refillPerMin, maxKeys = 10000, now = () => Date.now() }) {
  const buckets = new Map();
  const rate = refillPerMin / 60000;
  function bucket(key) {
    let b = buckets.get(key);
    const t = now();
    if (!b) {
      if (buckets.size >= maxKeys) buckets.delete(buckets.keys().next().value); // drop the oldest key
      b = { tokens: capacity, at: t };
      buckets.set(key, b);
    } else {
      b.tokens = Math.min(capacity, b.tokens + (t - b.at) * rate);
      b.at = t;
      // keep recently used keys at the end so the oldest-first eviction above stays fair
      buckets.delete(key);
      buckets.set(key, b);
    }
    return b;
  }
  return {
    // true when the key still has budget for this cost (and spends it)
    take(key, cost = 1) {
      if (!key) return true;
      const b = bucket(key);
      if (b.tokens < cost) return false;
      b.tokens -= cost;
      return true;
    },
    // true when the key has at least `cost` left, without spending
    peek(key, cost = 1) {
      return !key || bucket(key).tokens >= cost;
    },
    // forget keys that have been full again for a while
    sweep() {
      const t = now();
      for (const [k, b] of buckets) if (b.tokens + (t - b.at) * rate >= capacity) buckets.delete(k);
    },
    get size() {
      return buckets.size;
    },
  };
}

// The client address behind Render's proxy. The left side of X-Forwarded-For is whatever the client
// sent, so it is never trusted: we take the entry added by the last trusted hop (TRUST_PROXY_HOPS,
// default 1 = rightmost). IPv6 addresses are grouped by /64 so one device can't rotate through a prefix.
export function clientKey(req, hops = Number(process.env.TRUST_PROXY_HOPS ?? 1)) {
  const xff = String(req?.headers?.['x-forwarded-for'] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const raw = (hops > 0 && xff.length ? xff[Math.max(0, xff.length - hops)] : req?.socket?.remoteAddress) || '';
  const ip = raw.replace(/^::ffff:/, '');
  if (ip.includes(':')) return ip.split(':').slice(0, 4).join(':') + '::/64';
  return ip;
}

// How many X-Forwarded-For hops a request carried (for a one-time, IP-free check of the proxy chain).
export const forwardedHops = (req) => String(req?.headers?.['x-forwarded-for'] ?? '').split(',').filter((s) => s.trim()).length;
