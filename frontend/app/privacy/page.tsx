import type { Metadata } from 'next';
import { LegalPage } from '../../components/legal/legal-layout';
import { PRIVACY_SUMMARY, PRIVACY_UPDATED, PrivacyPolicyContent } from '../../components/legal/privacy-policy';

export const metadata: Metadata = {
  title: 'Privacy Policy — EmailGenZ',
  description: 'How EmailGenZ collects, uses, stores and shares information, including Google user data from the Gmail API.',
};

// Public privacy policy URL (website footer, Google OAuth consent screen). Served on the website and workspace hosts.
export default function PrivacyPage() {
  return <LegalPage slug="privacy" title="Privacy Policy" summary={PRIVACY_SUMMARY} updated={PRIVACY_UPDATED}><PrivacyPolicyContent /></LegalPage>;
}
