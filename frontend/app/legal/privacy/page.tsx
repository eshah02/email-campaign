import type { Metadata } from 'next';
import { LegalPage } from '../../../components/legal/legal-layout';
import { PRIVACY_SUMMARY, PRIVACY_UPDATED, PrivacyPolicyContent } from '../../../components/legal/privacy-policy';

export const metadata: Metadata = { title: 'Privacy Policy — EmailGenZ' };

// Same policy as /privacy, kept at this address for existing links.
export default function Privacy() {
  return <LegalPage slug="privacy" title="Privacy Policy" summary={PRIVACY_SUMMARY} updated={PRIVACY_UPDATED}><PrivacyPolicyContent /></LegalPage>;
}
