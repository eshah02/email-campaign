// All user-facing English text in the Company Campaign Sending screens lives here so it can be
// reviewed in one place (exported to docs/company-team/phase-a-ui-copy.txt for owner review).
// Plain, non-technical language.
export const copy = {
  tab: 'Company Campaign Sending',
  tabGroup: 'COMPANY',
  loading: 'Loading Company Campaign Sending…',
  retry: 'Try again',
  close: 'Close',
  cancel: 'Cancel',
  save: 'Save changes',
  saving: 'Saving…',
  saved: 'Your changes have been saved.',
  backToWorkspace: 'Back to my workspace',
  signOut: 'Sign out',

  comingSoon: {
    eyebrow: 'COMING SOON',
    title: 'Company Campaign Sending',
    body: 'Send email campaigns as a team from your company’s own domain. Your admins connect the domain once, then every employee can send from an approved company address.',
    note: 'This feature is not available yet. We will let you know when it is ready.',
  },

  landing: {
    eyebrow: 'FOR TEAMS',
    title: 'Send campaigns as a company',
    body: 'Connect your company domain once. Then give each employee an approved company address, set what they are allowed to send, and see all of your company’s campaigns in one place.',
    points: [
      'Your admins connect the company domain one time. Employees never touch technical settings.',
      'Every employee sends only from company addresses you approve.',
      'You decide who can send, who needs approval and how much each person can send.',
      'Admins see every campaign and report across the company.',
    ],
    start: 'Set up your company',
    planNote: 'Company Plans are coming soon. You can set up your company now. Sending features unlock with a Company Plan or early access.',
  },

  wizard: {
    title: 'Set up your company',
    stepOf: (step: number, total: number) => `Step ${step} of ${total}`,
    steps: ['Company name', 'Company details', 'Review'],
    nameLabel: 'Company name',
    nameHelp: 'This is how your company appears to your team.',
    legalNameLabel: 'Legal company name (optional)',
    legalNameHelp: 'Leave this empty if it is the same as the company name.',
    websiteLabel: 'Website (optional)',
    websiteHelp: 'For example https://example.com',
    addressLabel: 'Mailing address (optional)',
    addressHelp: 'Many countries require a mailing address at the bottom of marketing emails. You can add it later.',
    replyToLabel: 'Default reply address (optional)',
    replyToHelp: 'Where replies go when a campaign does not set its own reply address.',
    next: 'Continue',
    back: 'Back',
    create: 'Create company',
    creating: 'Creating your company…',
    reviewIntro: 'Check the details below. You can change them later in Company settings.',
    notProvided: 'Not provided',
    created: (name: string) => `${name} is ready. You are the company owner.`,
  },

  switcher: { label: 'Company', choose: 'Choose a company', newCompany: 'Set up another company' },

  roles: { OWNER: 'Owner', ADMIN: 'Admin', EMPLOYEE: 'Employee' } as Record<string, string>,

  locked: {
    title: 'Sending features are locked',
    body: 'Your company is set up, but sending features need a Company Plan. Company Plans are coming soon.',
    contact: 'Want to try it early? Contact EmailGenZ to ask for early access.',
    employeeBody: 'Your company does not have access to sending features yet. Please contact your company admin.',
  },

  access: {
    preview: 'Early access',
    plan: 'Company Plan',
    none: 'No Company Plan',
    until: (date: string) => `Until ${date}`,
    domains: (n: number) => `Up to ${n} ${n === 1 ? 'domain' : 'domains'}`,
    people: (n: number) => `Up to ${n} people`,
  },

  nav: { overview: 'Overview', settings: 'Company settings', staff: 'Early access (staff)' },

  overview: {
    welcome: (name: string) => `Welcome to ${name}`,
    adminIntro: 'Here is what to do next to start sending as a company.',
    employeeIntro: 'Your company admins manage the company domain and addresses. Your campaigns will appear here.',
    checklistTitle: 'Getting started',
    checklist: [
      { title: 'Create your company', detail: 'Done.' },
      { title: 'Connect your company domain', detail: 'Admins connect the domain one time. Available in the next update.' },
      { title: 'Create company addresses', detail: 'For example marketing@yourcompany.com. Available in a later update.' },
      { title: 'Invite your employees', detail: 'Choose what each person can send. Available in a later update.' },
    ],
    people: 'People',
    admins: 'Admins',
    domains: 'Domains',
    yourRole: 'Your role',
  },

  settings: {
    title: 'Company settings',
    intro: 'These details are used across your company’s campaigns.',
    readOnly: 'Only company admins can change these details.',
    name: 'Company name',
    legalName: 'Legal company name',
    website: 'Website',
    address: 'Mailing address',
    replyTo: 'Default reply address',
  },

  staff: {
    title: 'Early access (staff only)',
    intro: 'Give a company early access to sending features for testing or a pilot. Early access lasts at most 90 days and is never a paid plan.',
    companyId: 'Company ID',
    reason: 'Reason',
    reasonHelp: 'Required. For example: named pilot customer.',
    days: 'Number of days (1 to 90)',
    give: 'Give early access',
    giving: 'Giving access…',
    given: 'Early access given.',
    list: 'Recent early-access grants',
    none: 'No early-access grants yet.',
    active: 'Active',
    ended: 'Ended',
    end: 'End access',
    endReason: 'Why is access ending?',
    ended_notice: 'Early access ended.',
    expires: 'Ends',
  },
} as const;
