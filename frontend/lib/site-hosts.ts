// Production domain split (marketing website vs customer workspace).
//
// Both values come from Vercel environment variables and are inlined at build time:
//   NEXT_PUBLIC_MARKETING_URL  e.g. https://emailgenz.chatrelayz.com
//   NEXT_PUBLIC_WORKSPACE_URL  e.g. https://workspace.emailgenz.chatrelayz.com
// While either is unset (or invalid) the split is OFF and every host behaves exactly as before: one app
// where `/` shows the website or the application depending on the session cookie. Set both only at the
// cutover, together with the backend's APP_ORIGIN, because the backend accepts browser writes from one
// origin only.
//
// /api/* is never routed here: every host keeps proxying the API, so webhooks, unsubscribe links and
// OAuth callbacks registered on any host keep working.

function origin(value: string | undefined): string {
  if (!value) return '';
  try {
    const u = new URL(value.trim());
    if (u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return '';
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    return u.origin;
  } catch { return ''; }
}

const marketing = origin(process.env.NEXT_PUBLIC_MARKETING_URL);
const workspace = origin(process.env.NEXT_PUBLIC_WORKSPACE_URL);

/** True when both domains are configured and distinct. */
export const DOMAIN_SPLIT = !!marketing && !!workspace && marketing !== workspace;
export const MARKETING_ORIGIN = DOMAIN_SPLIT ? marketing : '';
export const WORKSPACE_ORIGIN = DOMAIN_SPLIT ? workspace : '';

export type Site = 'marketing' | 'workspace' | 'legacy' | 'single';

/** Which site a request Host header belongs to. `single` means the split is off. */
export function siteForHost(host: string | null | undefined): Site {
  if (!DOMAIN_SPLIT) return 'single';
  const h = (host || '').toLowerCase();
  if (h === new URL(MARKETING_ORIGIN).host) return 'marketing';
  if (h === new URL(WORKSPACE_ORIGIN).host) return 'workspace';
  return 'legacy';
}

/** Link to a workspace page (login, signup, application). Relative while the split is off. */
export function workspaceHref(path: string): string { return WORKSPACE_ORIGIN + path; }

/** Link to the public website's home page. `/home` while the split is off (it always shows the website). */
export function marketingHomeHref(): string { return DOMAIN_SPLIT ? MARKETING_ORIGIN + '/' : '/home'; }
