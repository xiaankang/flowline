export function serverOrigin(input) {
  if (typeof input !== 'string' || input.length > 2048) return null;
  let url;
  try { url = new URL(input); } catch { return null; }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
  if (url.protocol === 'https:') return url.origin;
  if (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return url.origin;
  return null;
}

export function isSameSite(input, origin) {
  try {
    const url = new URL(input);
    return url.origin === origin && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
  } catch { return false; }
}
