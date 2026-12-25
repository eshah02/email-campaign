import type { Metadata } from 'next';
import { Landing } from '../../components/marketing/landing';

// The public marketing site for everyone, signed in or not. `/` shows it only to visitors without a
// session (signed-in visitors get the application there), so the dashboard logo opens this page instead.
// Not indexed: `/` is the canonical public homepage.
export const metadata: Metadata = { robots: { index: false, follow: true } };

export default function MarketingHome() {
  return <Landing />;
}
