import type { Metadata } from 'next';
import { ContactLine, LegalPage } from '../../../components/legal/legal-layout';

export const metadata: Metadata = { title: 'Cookie Policy — EmailGenZ' };

const COOKIES = [
  { name: 'saas_session', kind: 'Cookie (HTTP-only, secure)', purpose: 'Keeps you signed in. It holds a random session identifier, not your password.', lifetime: 'Up to 8 hours, or until you sign out' },
  { name: 'campaignos_google_…', kind: 'Cookie (HTTP-only)', purpose: 'Protects the Google connection flow against forgery. Set only when you connect Google.', lifetime: '10 minutes' },
  { name: 'campaignos-theme', kind: 'Browser storage', purpose: 'Remembers your light or dark theme choice.', lifetime: 'Until you clear it' },
  { name: 'campaignos-sidebar', kind: 'Browser storage', purpose: 'Remembers whether the navigation sidebar is collapsed.', lifetime: 'Until you clear it' },
];

export default function Cookies() {
  return <LegalPage slug="cookies" title="Cookie Policy" summary="EmailGenZ uses only the cookies and browser storage needed to run the service. We do not use advertising or third-party analytics cookies.">
    <h2>1. What we use</h2>
    <div className="legal-table-wrap">
      <table className="legal-table">
        <thead><tr><th scope="col">Name</th><th scope="col">Type</th><th scope="col">Purpose</th><th scope="col">Lifetime</th></tr></thead>
        <tbody>{COOKIES.map(c => <tr key={c.name}><td><code>{c.name}</code></td><td>{c.kind}</td><td>{c.purpose}</td><td>{c.lifetime}</td></tr>)}</tbody>
      </table>
    </div>
    <p>All of these are strictly necessary for the service or remember a choice you made, so they do not require a consent banner. If we ever add optional cookies, we will ask for your consent first and update this page.</p>

    <h2>2. Payment pages</h2>
    <p>When you pay for a plan, the checkout is provided by Paddle, which may set its own cookies needed for secure payment and fraud prevention. These are covered by Paddle’s own policies.</p>

    <h2>3. Email tracking</h2>
    <p>Campaign emails do not set cookies. If a workspace turns on engagement tracking, its emails may contain a tracking image and tracked links to count opens and clicks. This is described in the Privacy Policy.</p>

    <h2>4. Managing cookies</h2>
    <p>You can delete cookies and browser storage in your browser settings. Blocking the session cookie will stop you from signing in.</p>

    <h2>5. Contact</h2>
    <p>Questions: <ContactLine />.</p>
  </LegalPage>;
}
