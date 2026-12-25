import { cookies } from 'next/headers';
import CampaignDashboard from '../components/campaign-dashboard';
import { Landing } from '../components/marketing/landing';
import { PublicHome } from '../components/marketing/public-home';

// Query parameters that only the application uses (OAuth returns). They always open the application.
const APP_PARAMS = ['google_result', 'google_workspace', 'postmaster_workspace'];

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [jar, params] = await Promise.all([cookies(), searchParams]);
  // Signed-in visitors (session cookie present) get the application, unchanged. If that session has
  // expired, the application shows its existing sign-in screen, exactly as before.
  if (jar.has('saas_session') || APP_PARAMS.some(key => params[key] !== undefined)) return <CampaignDashboard />;
  return <PublicHome><Landing /></PublicHome>;
}
