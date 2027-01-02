import { BRAND } from '../brand';
import { ContactLine, Fact, Operator } from './legal-layout';
import { LEGAL_FACTS } from '../../lib/legal';

// Served at /privacy (the public URL given to Google and linked from the website footer) and /legal/privacy.
// Every statement here describes what the code actually does. Update this page when data handling changes.
export const PRIVACY_UPDATED = '2 January 2027';

const GOOGLE_POLICY = 'https://developers.google.com/terms/api-services-user-data-policy';
const GOOGLE_PERMISSIONS = 'https://myaccount.google.com/permissions';

export const PRIVACY_SUMMARY = `This policy explains what information ${BRAND.name} collects, how it is used, stored and shared, how Google user data is handled, and the choices you have.`;

/** The policy text. Rendered inside <LegalPage slug="privacy"> by app/privacy and app/legal/privacy. */
export function PrivacyPolicyContent() {
  const name = BRAND.name;
  return <>
    <h2>1. Who we are</h2>
    <p>{name} is an online email marketing service for managing contacts and creating, approving and sending email campaigns. It is operated by <Operator />.</p>
    <p>For your account and billing information, we decide how that information is used (we are the “controller”). For the contacts, recipient data and campaign content you upload or create, you decide how it is used and we process it on your behalf to provide the service. Privacy questions and requests: <ContactLine />.</p>

    <h2>2. Information we collect</h2>
    <h3>Account registration</h3>
    <ul>
      <li>Your email address and, if you provide it, your name.</li>
      <li>Your password, stored only as a one-way hash. We cannot see your password.</li>
      <li>A record of which version of our legal terms you accepted and when.</li>
      <li>Whether your email address is verified.</li>
      <li>If you turn on two-step sign-in: the authenticator secret (encrypted) and recovery codes (stored only as hashes).</li>
      <li>Your sign-in sessions, with the browser description your browser sends, and security events such as sign-ins, password changes and password resets.</li>
    </ul>
    <h3>Workspace and campaign data</h3>
    <p>Contacts and their fields, tags, lists and segments, consent and opt-in records, unsubscribe and suppression records, templates, campaigns, approvals, team members and roles, and an audit history of changes.</p>
    <h3>Delivery data</h3>
    <p>The status of each message reported by the sending method you use (for example accepted, delivered, bounced, complained or unsubscribed), the provider’s message ID, and, only where engagement tracking is turned on for the service, opens and clicks.</p>
    <h3>Connected services</h3>
    <p>If you connect a Google account or add a Resend API key, we store the information described in sections 3 and 5.</p>
    <h3>Billing</h3>
    <p>Your plan, subscription status, invoices and payment events. Card and other payment details are collected by our payment provider, Paddle, and are not stored by {name}.</p>
    <h3>Technical data</h3>
    <p>Request information such as IP address, used to protect sign-in and limit abuse (for example, rate limiting repeated attempts).</p>

    <h2>3. Google user data: OAuth and the Gmail API</h2>
    <h3>How Google sign-in is used</h3>
    <p>{name} accounts are created and signed in to with an email address and password. We do not offer “Sign in with Google”. Google OAuth is used only when a workspace Owner or Admin chooses <strong>Connect with Google</strong> to send campaigns from their own Gmail or Google Workspace account. Google shows its own consent screen, and you decide whether to grant access. We never ask for or see your Google password.</p>
    <h3>Permissions we request</h3>
    <ul>
      <li><strong>openid, email and profile</strong>: to identify the Google account you connected (Google account ID, email address, name and, for Google Workspace accounts, the organisation domain), so we can show which account is connected and keep connections separate.</li>
      <li><strong>https://www.googleapis.com/auth/gmail.send</strong>: to send email messages on your behalf, from your Gmail account, when you send a campaign or message that you created and approved in {name}.</li>
    </ul>
    <p>The gmail.send permission allows sending only. {name} does not request, and cannot use, access to read, search, label, modify or delete the messages in your mailbox, and does not access your Google contacts, calendar or files. Messages sent through the Gmail API appear in your Gmail Sent folder, as with any email you send.</p>
    <h3>What we store</h3>
    <ul>
      <li>Your Google account ID, email address, name and Google Workspace domain (if any).</li>
      <li>The permissions you granted.</li>
      <li>The OAuth access token and refresh token, encrypted with AES-256-GCM, and their expiry time.</li>
      <li>Connection status, sending limits you set, and the time of the last successful request.</li>
      <li>For each message sent through Gmail, the message ID Gmail returns and the send result.</li>
    </ul>
    <p>The content and recipients of messages sent through Gmail are the campaign content and contacts you created in {name} (section 4). We do not retrieve messages from Gmail.</p>
    <h3>How we use it</h3>
    <p>We use Google user data only to provide the sending feature you turned on: to send the messages you approve, to refresh access when it expires, to show the connection and its status in your workspace, and to detect when Google asks you to reconnect.</p>
    <h3>Google Postmaster Tools</h3>
    <p>Where this optional feature is available and a workspace Owner or Admin connects it, a separate Google authorization is requested with the scopes <strong>openid</strong>, <strong>email</strong>, <strong>https://www.googleapis.com/auth/postmaster.domain</strong> and <strong>https://www.googleapis.com/auth/postmaster.traffic.readonly</strong>. We use it only to read aggregated, domain-level statistics for sending domains you have verified in {name} (such as spam rate, SPF/DKIM/DMARC authentication success and delivery errors) and show them in your workspace. We store the connected account’s Google ID and email address, the encrypted tokens, and the statistics we retrieve. Gmail sending access is never reused for this feature.</p>
    <h3>Sharing of Google user data</h3>
    <p>We do not sell Google user data and do not share it with third parties, except:</p>
    <ul>
      <li>with our hosting provider (Railway), which stores the encrypted data on our behalf;</li>
      <li>when you send a message, its content and recipients are submitted to Google through the Gmail API;</li>
      <li>where required by law, or as part of a merger, acquisition or sale of assets, with notice to you.</li>
    </ul>
    <p>We do not use Google user data for advertising, do not use it to build user profiles, and do not use it to develop, improve or train generalised artificial intelligence or machine learning models. No person at {name} reads Google user data unless you give us permission for a specific message, it is needed for security purposes (such as investigating abuse), it is required by law, or the data is aggregated and anonymised for internal operations.</p>
    <h3>Limited Use</h3>
    <p className="legal-callout">{name}’s use and transfer to any other app of information received from Google APIs will adhere to the <a href={GOOGLE_POLICY} target="_blank" rel="noopener noreferrer">Google API Services User Data Policy</a>, including the Limited Use requirements.</p>
    <h3>Removing access</h3>
    <p>You can disconnect a Google account at any time in your workspace’s sending settings. Disconnecting deletes the stored access and refresh tokens and asks Google to revoke them. You can also remove {name}’s access at <a href={GOOGLE_PERMISSIONS} target="_blank" rel="noopener noreferrer">myaccount.google.com/permissions</a>. After disconnection we keep the connected email address, name and status as part of your workspace’s history until the workspace or account is deleted (section 9).</p>

    <h2>4. Campaign and recipient data</h2>
    <p>You decide which contacts you upload and email. You are responsible for having a lawful basis, such as consent, to email them, and {name} records consent and opt-in details you provide. Every campaign includes an unsubscribe link, and unsubscribes, bounces and complaints are added to your suppression list so those people are not emailed again.</p>
    <p>To check whether contact email addresses can receive mail, {name} looks up the domain’s DNS records (using Google Public DNS) and, where this check is enabled, contacts the recipient’s mail server without sending a message.</p>
    <p>We use recipient data only to provide the service to you: to store and organise your contacts, send your campaigns and report on delivery. We do not sell it, use it for our own marketing or combine it with other customers’ data. If you are a recipient of a campaign sent with {name}, please contact the business that emailed you first; you can also contact us.</p>

    <h2>5. Email sending and Resend</h2>
    <p>Depending on how a workspace sends email, campaign content and recipient addresses are handed to one of these services for delivery:</p>
    <ul>
      <li><strong>Gmail</strong>, through the Gmail API, as described in section 3.</li>
      <li><strong>Your own Resend account</strong>: you provide a Resend API key, which we store encrypted and use only to send your workspace’s campaigns and manage their delivery. Resend reports delivery events back to us (delivered, bounced, complained), which we record against the campaign.</li>
      <li><strong>Managed sending</strong>, where it is available: messages are sent through {name}’s own Resend account on an {name} sending domain, using the sender name and address you choose.</li>
    </ul>
    <p>Account emails (email verification, password recovery, security notices and invitations) are also delivered through Resend. We do not send you marketing email without your permission.</p>

    <h2>6. How and why we use information</h2>
    <ul>
      <li>To provide the service you signed up for: accounts, workspaces, contacts, sending and reporting (performance of our contract with you).</li>
      <li>To keep the service, our customers and recipients safe: authentication, fraud and abuse prevention, rate limiting, and bounce and complaint handling (our legitimate interests).</li>
      <li>To bill paid plans and keep financial records (contract and legal obligation).</li>
      <li>To send account emails you need, such as verification and password recovery.</li>
    </ul>

    <h2>7. Third-party service providers</h2>
    <p>We use these providers, which process data for us under their own security and privacy terms:</p>
    <ul>
      <li><strong>Railway</strong>: application hosting and database.</li>
      <li><strong>Vercel</strong>: website hosting.</li>
      <li><strong>Resend</strong>: delivery of account emails and, where used, campaign emails.</li>
      <li><strong>Paddle</strong>: checkout, payment processing, tax and invoicing, as Merchant of Record for paid plans.</li>
      <li><strong>Google</strong>: the Gmail API and Postmaster Tools, only when you connect them, and Google Public DNS for domain lookups.</li>
    </ul>
    <p>We do not sell personal data and do not use advertising or third-party analytics trackers. We may disclose information where the law requires it.</p>

    <h2>8. International transfers</h2>
    <p>Our providers may process data in countries other than yours. Where the law requires it, transfers rely on appropriate safeguards offered by those providers, such as standard contractual clauses.</p>

    <h2>9. Data retention and account deletion</h2>
    <ul>
      <li>Account and workspace data is kept while your account is active.</li>
      <li>Email verification links expire after 24 hours and password reset links after 30 minutes; each can be used once.</li>
      <li>Google access tokens are kept only while the Google connection is active; disconnecting deletes them (section 3).</li>
      <li>A Resend API key is kept, encrypted, while it is configured in your workspace. You can replace it in your sending settings at any time. To have a key removed, email <ContactLine /> from the email address on your account; we also delete it when the workspace is deleted.</li>
      <li>Unsubscribe and suppression records are kept while the workspace exists, so that people who opted out are not emailed again.</li>
      <li>Billing records are kept as long as tax and accounting law requires.</li>
      <li>Security events are kept to protect accounts and investigate incidents.</li>
    </ul>
    <p><strong>Deleting your account.</strong> {name} does not currently offer self-service account deletion. To delete your account, email <ContactLine /> from the email address on your account. We may ask you to confirm the request so that no one else can delete your account. We will then delete your account, the workspaces you own and their data, including any stored Google tokens, Google user data and Resend API keys, except records we must keep by law, such as billing records. We will confirm by email when deletion is complete.</p>

    <h2>10. Security</h2>
    <ul>
      <li>Passwords are stored as one-way hashes.</li>
      <li>OAuth tokens, API keys, sending credentials and authenticator secrets are encrypted with AES-256-GCM.</li>
      <li>All connections use HTTPS, and sign-in sessions use HttpOnly, Secure cookies.</li>
      <li>Two-step sign-in is available, and workspaces can require it.</li>
      <li>Sign-in and email links are single-use, time-limited, and stored only as hashes.</li>
      <li>Repeated attempts are rate limited, workspace access is role-based, and important changes are recorded in an audit history.</li>
      <li>Access to production systems is restricted.</li>
    </ul>
    <p>No system is perfectly secure. If a security breach affects your personal data, we will notify you and the relevant authorities where the law requires.</p>

    <h2>11. Cookies</h2>
    <p>We use only the cookies and browser storage needed to run the service, such as your sign-in session and a short-lived cookie that protects the Google connection step. We do not use advertising cookies. See the <a href="/legal/cookies">Cookie Policy</a>.</p>

    <h2>12. Your rights</h2>
    <p>Depending on where you live, you may have the right to access, correct, delete or export your personal data, to object to or restrict some processing, to withdraw consent, and to complain to your data protection authority. To exercise these rights, contact <ContactLine />.</p>

    <h2>13. Children</h2>
    <p>{name} is a business service and is not intended for children.</p>

    <h2>14. Changes to this policy</h2>
    <p>We will publish any change to this policy on this page with a new date, and ask you to review material changes.</p>

    <h2>15. Contact</h2>
    <p>Email: <ContactLine />. Postal address: <Fact value={LEGAL_FACTS.postalAddress} missing="not yet published" />.</p>
  </>;
}
