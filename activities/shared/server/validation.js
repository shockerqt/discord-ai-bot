// Server-side input sanitization, safe JSON parsing, and token-bucket rate limiting.

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Validates a room / instance ID. Returns the sanitized string or null. */
export function sanitizeRoomId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return ID_RE.test(trimmed) ? trimmed : null;
}

/** Validates a player ID. Returns the sanitized string or null. */
export function sanitizePlayerId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return ID_RE.test(trimmed) ? trimmed : null;
}

/** Strips control characters, collapses whitespace, and caps length to 20 chars. */
export function sanitizeName(value, fallback = 'Player') {
  if (typeof value !== 'string') return fallback;
  const cleaned = value
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 20);
  return cleaned || fallback;
}

/**
 * Safely parses a JSON payload (string or Buffer) enforcing a maximum byte size.
 * @returns {{ ok: true, data: any } | { ok: false, error: string }}
 */
export function safeParseJson(raw, maxBytes = 4096) {
  let str;
  if (typeof raw === 'string') {
    if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
      return { ok: false, error: 'PAYLOAD_TOO_LARGE' };
    }
    str = raw;
  } else if (Buffer.isBuffer(raw) || raw instanceof Uint8Array) {
    if (raw.byteLength > maxBytes) {
      return { ok: false, error: 'PAYLOAD_TOO_LARGE' };
    }
    str = Buffer.from(raw).toString('utf8');
  } else {
    return { ok: false, error: 'INVALID_PAYLOAD' };
  }

  try {
    const data = JSON.parse(str);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, error: 'EXPECTED_OBJECT' };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, error: 'INVALID_JSON' };
  }
}

/**
 * Token-bucket rate limiter with sustained-abuse tracking.
 */
export function makeRateLimiter({
  capacity = 40,
  refillPerSec = 40,
  abuseThreshold = 20,
  now = () => Date.now(),
} = {}) {
  let tokens = capacity;
  let lastRefill = now();
  let violations = 0;

  return {
    take(cost = 1) {
      const t = now();
      const elapsedSec = Math.max(0, (t - lastRefill) / 1000);
      if (elapsedSec > 0) {
        tokens = Math.min(capacity, tokens + elapsedSec * refillPerSec);
        lastRefill = t;
      }
      if (tokens >= cost) {
        tokens -= cost;
        if (violations > 0) violations = Math.max(0, violations - 1);
        return { allowed: true, abusive: false };
      }
      violations++;
      return { allowed: false, abusive: violations >= abuseThreshold };
    },
    get violations() {
      return violations;
    },
  };
}
