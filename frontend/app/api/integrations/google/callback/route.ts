// Keep authorization query strings out of the generic rewrite proxy's error log.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  });
  try {
    const target = new URL('http://127.0.0.1:4000/api/integrations/google/callback');
    target.search = new URL(request.url).search;
    const response = await fetch(target, {
      headers: { Cookie: request.headers.get('cookie') || '' },
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(60000),
    });
    const location = response.headers.get('location');
    if (response.status === 303 && location) {
      headers.set('Location', location);
      for (const cookie of response.headers.getSetCookie()) headers.append('Set-Cookie', cookie);
      return new Response(null, { status: 303, headers });
    }
    await response.body?.cancel();
  } catch {
    // Never log request.url, OAuth codes, cookies or remote response bodies.
  }
  headers.set('Content-Type', 'text/html; charset=utf-8');
  return new Response(
    '<!doctype html><title>Google connection unavailable</title><p>Google authorization could not be completed. Return to CampaignOS and start Connect with Google again when the service is available.</p><a href="/#onboarding">Return to CampaignOS</a>',
    { status: 503, headers },
  );
}
