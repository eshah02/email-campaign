import { cookies, headers } from 'next/headers';
import CampaignDashboard from '../components/campaign-dashboard';
import { Landing } from '../components/marketing/landing';
import { MarketingRoot } from '../components/marketing/marketing-root';
import { PublicHome } from '../components/marketing/public-home';
import { siteForHost } from '../lib/site-hosts';

// Query parameters that only the application uses (OAuth returns). They always open the application.
const APP_PARAMS = ['google_result', 'google_workspace', 'postmaster_workspace'];

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [jar, params, head] = await Promise.all([cookies(), searchParams, headers()]);
  // Domain split (lib/site-hosts.ts): the marketing domain is always the website, the workspace domain is
  // always the application (which shows its own sign-in screen to signed-out visitors).
  const site = siteForHost(head.get('host'));
  if (site === 'marketing') return <MarketingRoot><Landing /></MarketingRoot>;
  if (site === 'workspace') return <CampaignDashboard />;
  // Split off (single host): signed-in visitors (session cookie present) get the application, unchanged.
  // If that session has expired, the application shows its existing sign-in screen, exactly as before.
  if (jar.has('saas_session') || APP_PARAMS.some(key => params[key] !== undefined)) return <CampaignDashboard />;
  return <PublicHome><Landing /></PublicHome>;
}
