// Server-only configuration. Never include credentials or an /api suffix here.
function apiOrigin(env = process.env) {
  const configured = env.API_PROXY_ORIGIN;
  if (!configured && env.VERCEL) throw new Error('API_PROXY_ORIGIN is required on Vercel');
  let url;
  try { url = new URL(configured || 'http://127.0.0.1:4000'); }
  catch { throw new Error('API_PROXY_ORIGIN must be an absolute origin'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      !(url.protocol === 'https:' || url.protocol === 'http:' && loopback && !env.VERCEL) ||
      env.VERCEL && loopback) {
    throw new Error('API_PROXY_ORIGIN must be an HTTPS origin without credentials, path, query or fragment');
  }
  return url.origin;
}
module.exports = { apiOrigin };
