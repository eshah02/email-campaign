import type { Metadata } from 'next';
import { ContactLine, Fact, LegalPage, Operator } from '../../../components/legal/legal-layout';
import { LEGAL_FACTS } from '../../../lib/legal';

export const metadata: Metadata = { title: 'Terms of Service — EmailGenZ' };

export default function Terms() {
  return <LegalPage slug="terms" title="Terms of Service" summary="These terms govern your use of EmailGenZ, an online service for managing contacts and creating, sending and measuring email campaigns. By creating an account you agree to them, together with the Privacy Policy, the Acceptable Use Policy, the Refund & Cancellation Policy and the Cookie Policy.">
    <h2>1. Who we are</h2>
    <p>EmailGenZ is provided by <Operator />. In these terms “we”, “us” and “our” mean that operator, and “you” means the person or organisation that uses the service. Questions about these terms can be sent to <ContactLine />.</p>

    <h2>2. Your account</h2>
    <ul>
      <li>You must give accurate registration details, verify your email address and keep your password and any authenticator or recovery codes private.</li>
      <li>You are responsible for everything done through your account and the workspaces you own, including the actions of people you invite.</li>
      <li>If you use the service for an organisation, you confirm you are authorised to accept these terms for it.</li>
      <li>Tell us promptly if you believe your account has been accessed without permission.</li>
    </ul>

    <h2>3. Workspaces, companies and team members</h2>
    <p>A workspace holds your contacts, lists, templates and campaigns. Company & Team plans let an owner invite members with defined roles (Owner, Admin, Campaign Manager, Editor and Analyst). The owner controls who has access and what each role may do, and is responsible for the members it invites.</p>

    <h2>4. Your content and contacts</h2>
    <ul>
      <li>You keep ownership of the contacts, messages and other material you upload or create (“your content”). You give us the permission needed to host, process and deliver it to provide the service.</li>
      <li>For personal data about your contacts, you act as the controller and we process it on your instructions to provide the service, as described in the Privacy Policy.</li>
      <li>You confirm that you have a lawful basis, including any consent required by law, to email every contact you upload or send to.</li>
    </ul>

    <h2>5. Sending email</h2>
    <p>Email is sent only from domains you have verified, to contacts who are recorded as subscribed with a consent date and source, and every campaign must include a working unsubscribe link. We may hold, delay or refuse a send, and may suspend sending for a workspace, where needed to protect recipients, deliverability or the service. This includes doing so automatically when bounce or complaint rates exceed our limits. Your use of sending is also governed by the Acceptable Use Policy.</p>

    <h2>6. Plans, payment and renewal</h2>
    <ul>
      <li>Paid plans are billed in advance, monthly, and renew automatically at the end of each billing period until cancelled. The price, currency and included limits are shown before you pay.</li>
      <li>Our order process is conducted by our online reseller Paddle.com. Paddle.com is the Merchant of Record for all our orders. Paddle provides all customer service inquiries and handles returns.</li>
      <li>Taxes are calculated and charged at checkout where applicable.</li>
      <li>If a renewal payment fails, access to paid features may be limited until payment succeeds. Plan limits (for example sending volume, contacts, team members or domains) are enforced by the service.</li>
      <li>Cancellation and refunds are covered by the Refund & Cancellation Policy.</li>
    </ul>

    <h2>7. Acceptable use and suspension</h2>
    <p>You must follow the Acceptable Use Policy. We may suspend or restrict an account, workspace or sending ability if we reasonably believe it breaches these terms, puts recipients or the service at risk, or if the law requires it. Where it is reasonable to do so, we will tell you why and how the restriction can be lifted.</p>

    <h2>8. Third-party services</h2>
    <p>Some features connect to services run by others, for example Google (Gmail sending and Postmaster Tools) when you choose to connect them, and email delivery providers. Your use of those services is also subject to their own terms.</p>

    <h2>9. Availability and changes</h2>
    <p>We work to keep the service available and secure but do not promise that it will be uninterrupted or error-free. We may change or improve features. If we make a material change to these terms, we will publish the new version with a new date and ask you to accept it before you continue using the service.</p>

    <h2>10. Ending the service</h2>
    <p>You may stop using the service and cancel paid plans at any time. We may end these terms if you materially breach them. You can ask us to delete your account and content by writing to the contact address below. We will do so, except for records we must keep by law.</p>

    <h2>11. Liability</h2>
    <p>To the extent permitted by law, the service is provided “as is” and we are not liable for indirect or consequential losses, lost profits or lost data. Nothing in these terms limits liability that cannot be limited by law, or your statutory rights as a consumer.</p>

    <h2>12. Governing law</h2>
    <p>These terms are governed by <Fact value={LEGAL_FACTS.governingLaw} missing="the law of the operator's place of registration, which will be stated here once published" />. If you are a consumer, you also keep the protection of the mandatory laws of the country where you live.</p>

    <h2>13. Contact</h2>
    <p>Contact: <ContactLine />. Postal address: <Fact value={LEGAL_FACTS.postalAddress} missing="not yet published" />.</p>
  </LegalPage>;
}
