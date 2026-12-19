import { BadRequestException, ConflictException } from '@nestjs/common';

// One version for the whole legal set (Terms, Privacy, Refund & Cancellation, Acceptable Use, Cookies).
// Change it whenever any of those pages changes materially: every user is then asked to accept again.
// frontend/lib/legal.ts carries the same value; a unit test keeps the two in step.
export const LEGAL_VERSION = '2026-12-20';

export type LegalContext = 'REGISTRATION' | 'CHECKOUT' | 'UPDATED_TERMS';

// The browser must send the exact version it showed. An older page gets a 409 and is asked to reload,
// so nobody is recorded as accepting text they never saw.
export function requireLegalAcceptance(body: any) {
  if (body?.acceptTerms !== true) throw new BadRequestException('Accept the Terms of Service, Privacy Policy and Acceptable Use Policy to continue.');
  if (body?.legalVersion !== LEGAL_VERSION) throw new ConflictException('Our legal terms were updated. Reload the page to review the current version.');
}

export function legalState(user: { legalVersion: string | null; legalAcceptedAt: Date | null }) {
  return { currentVersion: LEGAL_VERSION, acceptedVersion: user.legalVersion, acceptedAt: user.legalAcceptedAt?.toISOString() ?? null, acceptanceRequired: user.legalVersion !== LEGAL_VERSION };
}
