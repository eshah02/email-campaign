// All user-facing English text returned by the Company Campaign Sending API lives in this file,
// so it can be reviewed in one place. Plain language, no unexplained technical terms.
export const companyCopy = {
  moduleDisabled: 'Company Campaign Sending is not available yet. Please check back soon.',
  companyNotFound: 'We could not find this company, or you are no longer a member of it.',
  adminOnly: 'Only company admins can do this.',
  ownerOnly: 'Only the company owner can do this.',
  planRequired: 'This needs an active Company Plan. Company Plans are coming soon. Contact us for early access.',
  tooManyCompanies: 'You already own the maximum number of companies (5).',
  companyNameRequired: 'Enter your company name (up to 80 characters).',
  invalidWebsite: 'Enter your website as a full address, for example https://example.com.',
  changedElsewhere: 'Someone else changed this while you were editing. Reload the page and try again.',
  platformOnly: 'Only EmailGenZ staff can manage early access.',
  grantReasonRequired: 'Explain why this company is getting early access.',
  grantNotFound: 'This early-access grant was not found.',
  grantAlreadyRevoked: 'This early-access grant has already ended.',
  revokeReasonRequired: 'Explain why early access is being removed.',
  legalNameInvalid: 'Enter the legal company name (up to 120 characters).',
  invalidPostalAddress: 'Enter a mailing address of up to 300 characters. It is shown at the bottom of your emails.',
  invalidReplyTo: 'Enter a valid email address for replies, for example hello@example.com.',
  notACompany: 'Early access can only be given to a company.',
  grantActiveExists: 'This company already has early access. End the current access before giving new access.',
  grantDaysInvalid: 'Early access can last from 1 to 90 days.',
  grantLimitInvalid: 'Check the limits. Each one must be a whole number within the allowed range.',
  grantFeaturesInvalid: 'Choose which parts of Company Campaign Sending to include.',
  invalidRequest: 'Something in this request was not valid. Check the form and try again.',
} as const;

export type CompanyCopyKey = keyof typeof companyCopy;
