/**
 * Single-use URL credentials (magic-link ?token=) must not linger in the
 * address bar, history, or Referer headers. Read the value into memory, then
 * strip it from the URL immediately — retries use the in-memory copy.
 */
export function consumeSingleUseToken(param = 'token'): string | null {
  const params = new URLSearchParams(window.location.search);
  const token = params.get(param);
  if (token !== null) {
    params.delete(param);
    const query = params.toString();
    const cleanUrl =
      window.location.pathname + (query ? `?${query}` : '') + window.location.hash;
    window.history.replaceState(null, '', cleanUrl);
  }
  return token;
}
