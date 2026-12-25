// Content of the public landing page. Every claim here describes behaviour that exists in the product.
// Keep it in step with the code it describes:
//   - plan names and monthly prices: backend/src/billing/catalog.ts (PLANS[...].name / expectedMonthlyCents);
//     test/landing.spec.ts fails if a price here drifts from the catalog.
//   - availability: Google Sending is built but its live sending is switched off in production, and Managed
//     Sending is paused by the owner (MANAGED_SENDING_ENABLED=false). Both stay "Coming soon" until they are
//     switched on; change `available` here at the same time.

export const LOGIN_HREF = '/auth/login';
export const SIGNUP_HREF = '/auth/signup';
/** localStorage key of the public site's theme. Separate from the application's `campaignos-theme`. */
export const SITE_THEME_KEY = 'emailgenz-site-theme';

export const NAV_LINKS = [
  { href: '#top', label: 'Home' },
  { href: '#features', label: 'Features' },
  { href: '#how-it-works', label: 'How It Works' },
  { href: '#solutions', label: 'Sending Solutions' },
  { href: '#pricing', label: 'Pricing' },
  { href: '#faq', label: 'FAQ' },
] as const;

export type IconName = 'campaign' | 'send' | 'team' | 'shield' | 'chart' | 'audience' | 'google' | 'globe' | 'sparkle' | 'building' | 'check' | 'clock' | 'lock' | 'user' | 'rocket';

export const FEATURES: { icon: IconName; tone: string; title: string; text: string; points: string[] }[] = [
  {
    icon: 'campaign', tone: 'blue', title: 'Campaign Management',
    text: 'Plan, build and send campaigns with a review step before anything goes out.',
    points: ['Drafts built from ready-made, editable templates', 'Approval and scheduling before every send', 'Pause, resume or cancel a send in progress', 'A/B experiments and automated email workflows'],
  },
  {
    icon: 'audience', tone: 'cyan', title: 'Contacts & Audiences',
    text: 'Keep a clean, consented audience and send only to the people you mean to reach.',
    points: ['Contact import with history', 'Segments and tags', 'Built-in email address verification', 'Consent date and source kept for every contact'],
  },
  {
    icon: 'send', tone: 'violet', title: 'Email Sending Infrastructure',
    text: 'Choose how your email is sent. Each option is set up from inside EmailGenZ.',
    points: ['Domain Sending from your own verified domain', 'Sender identities you manage per workspace', 'Google Sending from your own Gmail (coming soon)', 'Managed Sending with your business name (coming soon)'],
  },
  {
    icon: 'team', tone: 'indigo', title: 'Company & Team Management',
    text: 'Bring your team into one place and decide who can do what.',
    points: ['Company workspaces for your organisation', 'Invite members and manage their access', 'Roles: Owner, Admin, Campaign manager, Editor, Analyst', 'Shared company sending addresses, managed centrally'],
  },
  {
    icon: 'shield', tone: 'emerald', title: 'Security & Compliance',
    text: 'Protections are part of every send, not optional extras.',
    points: ['Secure sign-in with optional two-factor authentication', 'Sending credentials encrypted at rest', 'Every workspace’s data kept separate', 'Unsubscribe links, suppression list and consent checks on every send'],
  },
  {
    icon: 'chart', tone: 'pink', title: 'Campaign Analytics',
    text: 'See what happened to every campaign and every recipient.',
    points: ['Campaign activity and per-recipient sending status', 'Delivery, bounce and complaint updates where your sending method reports them', 'Deliverability centre and health alerts', 'Unsubscribes and suppressions tracked over time'],
  },
];

export const STEPS = [
  { icon: 'user' as IconName, title: 'Create your account', text: 'Register for free and set up your workspace. It takes a couple of minutes.' },
  { icon: 'send' as IconName, title: 'Choose your sending solution', text: 'Verify your sending domain, or pick the option that fits once it is available, depending on your plan.' },
  { icon: 'rocket' as IconName, title: 'Launch your campaign', text: 'Build your campaign, choose your recipients, approve it and follow its sending activity.' },
];

export type Solution = { key: string; icon: IconName; tone: string; name: string; tagline: string; available: boolean; bestFor: string; points: string[] };
export const SOLUTIONS: Solution[] = [
  {
    key: 'google', icon: 'google', tone: 'cyan', name: 'Google Sending', available: false,
    tagline: 'Send from the Gmail or Google Workspace account you already use.',
    bestFor: 'Individuals and small teams sending smaller, personal-scale campaigns.',
    points: ['Connect through Google’s own secure sign-in. EmailGenZ never sees your password', 'Send-only permission. EmailGenZ cannot read your inbox', 'Emails go out from your own Gmail address', 'Your Google account’s daily sending allowance applies', 'Disconnect at any time'],
  },
  {
    key: 'domain', icon: 'globe', tone: 'blue', name: 'Domain Sending', available: true,
    tagline: 'Send from your own business domain through EmailGenZ’s email infrastructure.',
    bestFor: 'Businesses with their own domain that want a professional, branded sender.',
    points: ['Add your domain and publish the DNS records we give you', 'Send from addresses on your domain once it is verified', 'No email-provider account or API key needed', 'Manage sender identities in your workspace', 'Includes Google Sending when it launches'],
  },
  {
    key: 'managed', icon: 'sparkle', tone: 'violet', name: 'Managed Sending', available: false,
    tagline: 'No domain? Send from an EmailGenZ sending address that carries your business name.',
    bestFor: 'People and businesses without a domain of their own.',
    points: ['Your business name as the sender name', 'Choose your own email prefix', 'Replies go to your own reply-to address', 'No DNS setup required', 'Includes Google Sending when it launches'],
  },
  {
    key: 'company', icon: 'building', tone: 'indigo', name: 'Company Plans', available: true,
    tagline: 'A company workspace for your team, with Domain Sending for your company domains.',
    bestFor: 'Organisations with several people creating and sending campaigns.',
    points: ['Company workspace with member management', 'Up to 10 members, or no member limit', 'Domain Sending for your company domains', 'Shared company sending addresses', 'Includes Google Sending when it launches'],
  },
];

export type Plan = { key: string; name: string; price: number; summary: string; available: boolean; featured?: boolean; group: 'individual' | 'company'; points: string[] };
export const PLANS: Plan[] = [
  { key: 'GOOGLE', name: 'Google Sending', price: 10, group: 'individual', available: false, summary: 'Send campaigns from your connected Google mailboxes.', points: ['Connect your Gmail or Google Workspace account', 'Send from your own address', 'All campaign and audience tools'] },
  { key: 'DOMAIN', name: 'Domain Sending', price: 20, group: 'individual', available: true, featured: true, summary: 'Send from your own verified domain through EmailGenZ’s email infrastructure.', points: ['Your own verified sending domain', 'No email-provider account or API key needed', 'All campaign and audience tools', 'Google Sending included when it launches'] },
  { key: 'MANAGED', name: 'Managed Sending', price: 30, group: 'individual', available: false, summary: 'Send without a domain, from an EmailGenZ sending address with your name.', points: ['Your business name and your own prefix', 'Your own reply-to address', 'No DNS setup', 'Google Sending included when it launches'] },
  { key: 'COMPANY_STANDARD', name: 'Company Standard', price: 50, group: 'company', available: true, summary: 'Company & Team for up to 10 members, with Domain Sending for your company domains.', points: ['Up to 10 team members', 'Roles and permissions', 'Domain Sending for company domains', 'Google Sending included when it launches'] },
  { key: 'COMPANY_UNLIMITED', name: 'Company Unlimited', price: 100, group: 'company', available: true, summary: 'Company & Team with no member limit, with Domain Sending for your company domains.', points: ['No member limit', 'Roles and permissions', 'Domain Sending for company domains', 'Sending limits still apply'] },
];

export const COMPARISON: { label: string; values: [string, string, string, string] }[] = [
  { label: 'Sends from', values: ['Your Gmail address', 'Your own domain', 'An EmailGenZ sending address', 'Your company domains'] },
  { label: 'Domain needed', values: ['No', 'Yes', 'No', 'Yes'] },
  { label: 'DNS setup', values: ['None', 'Add the records we give you', 'None', 'Add the records we give you'] },
  { label: 'Team members', values: ['Workspace members', 'Workspace members', 'Workspace members', 'Up to 10, or unlimited'] },
  { label: 'Price per month', values: ['$10', '$20', '$30', '$50 or $100'] },
  { label: 'Availability', values: ['Coming soon', 'Available now', 'Coming soon', 'Available now'] },
];

export const FAQS: { q: string; a: string }[] = [
  { q: 'What is EmailGenZ?', a: 'EmailGenZ is an email marketing platform. You manage your contacts and their consent, build campaigns from editable templates, review and approve them, and send them through the sending method that suits you. Companies get shared workspaces with roles for their team.' },
  { q: 'How does Gmail sending work?', a: 'Google Sending is coming soon. You will connect your Google account through Google’s own sign-in screen and grant send-only permission, so EmailGenZ never sees your password and cannot read your inbox. Campaigns are then sent from your Gmail address, within your Google account’s daily sending allowance and the limits EmailGenZ applies to protect your account.' },
  { q: 'Can I connect my own Gmail account?', a: 'Yes, once Google Sending launches. You will be able to connect a Gmail or Google Workspace account, send from its address and disconnect it at any time. Until then, Domain Sending is available now.' },
  { q: 'Can I use my own sending domain?', a: 'Yes. With Domain Sending you add your domain, publish the DNS records EmailGenZ gives you and, once the domain is verified, send from addresses on it. EmailGenZ delivers through its own email infrastructure, so you do not need an email-provider account or API key.' },
  { q: 'What is Managed Sending?', a: 'Managed Sending is for people without a domain of their own, and it is coming soon. You send from an EmailGenZ sending address that shows your business name, with an email prefix you choose and replies going to your own reply-to address. No DNS setup is needed.' },
  { q: 'Can I manage multiple campaigns?', a: 'Yes. You can keep many campaigns in progress at once, each with its own drafts, approval, schedule and sending status. You can also run A/B experiments and automated email workflows.' },
  { q: 'Can I invite team members?', a: 'Yes. Invite teammates to your workspace and give each one a role: Owner, Admin, Campaign manager, Editor or Analyst. Company plans add a company workspace for up to 10 members (Company Standard) or with no member limit (Company Unlimited).' },
  { q: 'Is EmailGenZ suitable for businesses?', a: 'Yes. Approvals before sending, role-based permissions, consent records, enforced unsubscribe and suppression handling, and company workspaces are all built in, so a business can let its team work on campaigns with the right controls in place.' },
  { q: 'How does billing work?', a: 'Creating an account is free. When you are ready to send, choose a monthly plan in Billing inside EmailGenZ. Payments are processed securely by Paddle. Each plan shows the sending method it includes and its sending limits before you subscribe.' },
  { q: 'Can I upgrade my subscription?', a: 'Yes. You can change your plan from Billing inside EmailGenZ, for example between Google, Domain and Managed Sending as they become available, or from Company Standard to Company Unlimited.' },
];
