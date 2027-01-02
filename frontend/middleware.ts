import { NextResponse, type NextRequest } from 'next/server';
import { MARKETING_ORIGIN, WORKSPACE_ORIGIN, siteForHost } from './lib/site-hosts';

// Host-based routing for the marketing / workspace domain split (see lib/site-hosts.ts).
// Does nothing while the split is off. Never touches /api/*, Next assets or static files.
// Redirects are temporary (307) so a rollback is not stuck in browser caches.

// Query parameters only the application uses (OAuth returns). They always open the workspace.
const APP_PARAMS = ['google_result', 'google_workspace', 'postmaster_workspace'];

function to(base: string, request: NextRequest, pathname = request.nextUrl.pathname) {
  return NextResponse.redirect(new URL(pathname + request.nextUrl.search, base), 307);
}

export function middleware(request: NextRequest) {
  const site = siteForHost(request.headers.get('host'));
  if (site === 'single') return NextResponse.next();
  const path = request.nextUrl.pathname, params = request.nextUrl.searchParams;
  const appParams = APP_PARAMS.some(key => params.has(key));
  const legal = path === '/legal' || path.startsWith('/legal/') || path === '/privacy'; // public on the website

  if (site === 'marketing') {
    if (path === '/') return appParams ? to(WORKSPACE_ORIGIN, request) : NextResponse.next();
    if (path === '/home') return to(MARKETING_ORIGIN, request, '/');
    if (legal) return NextResponse.next();
    return to(WORKSPACE_ORIGIN, request); // /auth/*, /billing/*, /account/* ... live on the workspace
  }

  if (site === 'workspace') {
    if (path === '/home') return to(MARKETING_ORIGIN, request, '/');
    const response = NextResponse.next();
    response.headers.set('X-Robots-Tag', 'noindex'); // the public website is the indexed one
    return response;
  }

  // Legacy host (the old *.vercel.app address). Pages move; /api/* stays so links in sent emails,
  // registered webhooks and in-flight OAuth returns keep working. Reset/verify tokens live in the URL
  // fragment, which browsers carry across redirects.
  if (path === '/') return appParams || request.cookies.has('saas_session') ? to(WORKSPACE_ORIGIN, request) : to(MARKETING_ORIGIN, request);
  if (path === '/home') return to(MARKETING_ORIGIN, request, '/');
  if (legal) return to(MARKETING_ORIGIN, request);
  return to(WORKSPACE_ORIGIN, request);
}

export const config = {
  // Everything except the API proxy, Next internals and files with an extension (favicon, brand assets,
  // the Google Search Console verification file, the web manifest).
  matcher: ['/((?!api/|_next/|.*\\.[a-zA-Z0-9]+$).*)'],
};
