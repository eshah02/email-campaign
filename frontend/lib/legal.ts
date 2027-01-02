// Legal set shown at /legal/*. backend/src/legal/legal.ts carries the same LEGAL_VERSION; a unit test keeps them equal.
// Change LEGAL_VERSION whenever any legal page changes materially: every user is then asked to accept again.
export const LEGAL_VERSION = '2026-12-20';

/**
 * Business facts only the operator can confirm. Nothing here is guessed: a null value is shown on the
 * pages as "not yet published", never filled with an invented name, address or commitment.
 * Fill each one (and bump LEGAL_VERSION) once the owner confirms it.
 */
export const LEGAL_FACTS: {
  operatorName: string | null;      // registered legal name of the business that runs EmailGenZ
  contactEmail: string | null;      // address for legal, privacy and billing questions
  postalAddress: string | null;     // registered business address
  governingLaw: string | null;      // e.g. "the laws of England and Wales"
  refundWindowDays: number | null;  // refund window for first purchases, if the owner offers one
} = {
  operatorName: 'Roots Multimedia (SMC-Private) Limited',
  contactEmail: 'support@rootsmultimedia.com',
  postalAddress: null,
  governingLaw: null,
  refundWindowDays: null,
};

export const LEGAL_PAGES = [
  { slug: 'terms', title: 'Terms of Service' },
  { slug: 'privacy', title: 'Privacy Policy' },
  { slug: 'refunds', title: 'Refund & Cancellation Policy' },
  { slug: 'acceptable-use', title: 'Acceptable Use Policy' },
  { slug: 'cookies', title: 'Cookie Policy' },
] as const;

export type LegalSlug = (typeof LEGAL_PAGES)[number]['slug'];

/** Facts still awaiting owner confirmation (used by the pages and by the launch-readiness test). */
export function missingLegalFacts(facts = LEGAL_FACTS): string[] {
  return Object.entries(facts).filter(([, value]) => value === null).map(([key]) => key);
}

export const legalDate = new Date(LEGAL_VERSION + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
