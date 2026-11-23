import { apiOrigin } from './api-origin.cjs';

export async function oauthCallback(request: Request, provider: 'google' | 'postmaster') {
  const headers = new Headers({
    'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
  });
  try {
    const incoming = new URL(request.url);
    const target = new URL(`/api/integrations/${provider}/callback`, apiOrigin());
    target.search = incoming.search;
    const response = await fetch(target, {
      headers: { Cookie: request.headers.get('cookie') || '' }, redirect: 'manual',
      cache: 'no-store', signal: AbortSignal.timeout(60000),
    });
    const location = response.headers.get('location');
    if (response.status === 303 && location) {
      const redirect = new URL(location, incoming);
      if (redirect.origin === incoming.origin && !redirect.username && !redirect.password &&
          ['http:', 'https:'].includes(redirect.protocol)) {
        headers.set('Location', redirect.href);
        for (const cookie of response.headers.getSetCookie()) headers.append('Set-Cookie', cookie);
        await response.body?.cancel();
        return new Response(null, { status: 303, headers });
      }
    }
    await response.body?.cancel();
  } catch {
    // Never log OAuth query strings, codes, cookies, configuration values or response bodies.
  }
  headers.set('Content-Type', 'text/html; charset=utf-8');
  const section = provider === 'google' ? 'onboarding' : 'reputation';
  return new Response(
    `<!doctype html><title>Connection unavailable</title><p>Authorization could not be completed. Return to Campaign Genz and try again when the service is available.</p><a href="/#${section}">Return to Campaign Genz</a>`,
    { status: 503, headers },
  );
}
