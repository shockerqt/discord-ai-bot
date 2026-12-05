// Relative URL helpers for HTTP and WebSocket endpoints.
// Always resolve relative to import.meta.url (or document.baseURI) so the Activity works
// identically under Discord's URL mapping root (/), /activities/, and /activities/pool/.

/** Resolves a relative HTTP path against `base` (defaults to current document URL). */
export function httpUrl(rel, base = globalThis.location?.href) {
  return new URL(rel, base).href;
}

/** Resolves a relative path against `base` and converts http(s) -> ws(s). */
export function wsUrl(rel, base = globalThis.location?.href) {
  const url = new URL(rel, base);
  if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol === 'http:') url.protocol = 'ws:';
  return url.href;
}
