import type { Metadata } from 'next';
import { ContactLine, Fact, LegalPage, Operator } from '../../../components/legal/legal-layout';
import { LEGAL_FACTS } from '../../../lib/legal';

export const metadata: Metadata = { title: 'Privacy Policy — EmailGenZ' };

export default function Privacy() {
  return <LegalPage slug="privacy" title="Privacy Policy" summary="This policy explains what personal data EmailGenZ handles, why, who it is shared with and the choices you have.">
    <h2>1. Who is responsible</h2>
    <p>For account and billing data, the controller is <Operator />. For the contacts and campaign content you upload, you are the controller and we process that data on your behalf to provide the service. Privacy questions and requests can be sent to <ContactLine />.</p>

    <h2>2. Data we handle</h2>
    <ul>
      <li><strong>Account data:</strong> your name, email address, a one-way hash of your password, authenticator settings (stored encrypted), recovery codes (stored hashed), sign-in sessions with the browser description, and security events such as sign-ins and password changes.</li>
      <li><strong>Workspace data:</strong> contacts and their fields, tags, lists and segments, consent records, suppression and unsubscribe records, templates, campaigns, approvals and audit history.</li>
      <li><strong>Delivery data:</strong> message status from our email delivery provider (sent, delivered, bounced, complained, unsubscribed) and, only where a workspace turns engagement tracking on, opens and clicks.</li>
      <li><strong>Connected services:</strong> if you connect Google, we store the access needed for the permissions you grant (sending through Gmail and reading Google Postmaster Tools data for your domains). You can disconnect at any time.</li>
      <li><strong>Billing data:</strong> your plan, subscription status, invoices and payment events. Card and payment details are collected by our payment provider, not stored by us.</li>
      <li><strong>Technical data:</strong> request information such as IP address, used to protect sign-in and rate-limit abuse.</li>
    </ul>

    <h2>3. Why we use it</h2>
    <ul>
      <li>To provide the service you signed up for: accounts, workspaces, sending and reporting (performance of our contract with you).</li>
      <li>To keep the service and recipients safe: authentication, fraud and abuse prevention, bounce and complaint handling (our legitimate interests).</li>
      <li>To bill paid plans and keep financial records (contract and legal obligation).</li>
      <li>To send account emails such as verification, password recovery, security notices and invitations. We do not send you marketing email without your permission.</li>
    </ul>

    <h2>4. Who we share it with</h2>
    <p>We use service providers that process data for us under their own security and privacy terms:</p>
    <ul>
      <li>Railway — application hosting and database.</li>
      <li>Vercel — website hosting.</li>
      <li>Resend — email delivery for campaigns and account emails.</li>
      <li>Paddle — checkout, payment processing, tax and invoicing, as Merchant of Record for paid plans.</li>
      <li>Google — only when you connect Gmail or Postmaster Tools.</li>
    </ul>
    <p>We do not sell personal data. We may disclose data where the law requires it.</p>

    <h2>5. International transfers</h2>
    <p>Our providers may process data in countries other than yours. Where the law requires it, transfers rely on appropriate safeguards offered by those providers, such as standard contractual clauses.</p>

    <h2>6. How long we keep it</h2>
    <p>We keep account and workspace data while your account is active. Suppression and unsubscribe records are kept so that people who opted out are not emailed again. Billing records are kept as long as tax and accounting law requires. You can ask us to delete your account and data at <ContactLine />.</p>

    <h2>7. Security</h2>
    <p>Passwords are hashed, sensitive credentials are encrypted, sessions use secure cookies, and multi-factor authentication is available. Access to production systems is restricted.</p>

    <h2>8. Your rights</h2>
    <p>Depending on where you live, you may have the right to access, correct, delete or export your personal data, to object to or restrict some processing, and to complain to your data protection authority. Contacts of our customers should first contact the business that emailed them. Every campaign includes an unsubscribe link.</p>

    <h2>9. Cookies</h2>
    <p>We use only the cookies and browser storage needed to run the service. See the Cookie Policy.</p>

    <h2>10. Changes</h2>
    <p>We will publish any change to this policy with a new date and ask you to review material changes.</p>

    <h2>11. Contact</h2>
    <p>Contact: <ContactLine />. Postal address: <Fact value={LEGAL_FACTS.postalAddress} missing="not yet published" />.</p>
  </LegalPage>;
}
