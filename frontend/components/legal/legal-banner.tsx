'use client';
import { useState } from 'react';
import { api } from '../../lib/api';
import { LEGAL_VERSION } from '../../lib/legal';

export type LegalState = { currentVersion: string; acceptedVersion: string | null; acceptedAt: string | null; acceptanceRequired: boolean };

/** Shown to signed-in users who have not accepted the current legal set (accounts created before it, or after an update). */
export function LegalAcceptanceBanner({ legal, onAccepted }: { legal?: LegalState; onAccepted: (legal: LegalState) => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  if (!legal?.acceptanceRequired) return null;
  async function accept() {
    setBusy(true); setError('');
    try { const result = await api<{ legal: LegalState }>('/auth/legal/accept', { method: 'POST', body: JSON.stringify({ acceptTerms: true, legalVersion: LEGAL_VERSION }) }); onAccepted(result.legal); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Unable to record your acceptance.'); }
    finally { setBusy(false); }
  }
  return <section className="legal-banner" role="region" aria-label="Updated terms">
    <p>{legal.acceptedVersion ? 'Our legal terms have been updated.' : 'Please review our legal terms.'} Read the <a href="/legal/terms" target="_blank" rel="noopener">Terms of Service</a>, <a href="/legal/acceptable-use" target="_blank" rel="noopener">Acceptable Use Policy</a>, <a href="/legal/refunds" target="_blank" rel="noopener">Refund &amp; Cancellation Policy</a>, <a href="/legal/privacy" target="_blank" rel="noopener">Privacy Policy</a> and <a href="/legal/cookies" target="_blank" rel="noopener">Cookie Policy</a>.</p>
    <button className="button button-primary" disabled={busy} onClick={() => void accept()}>{busy ? 'Saving…' : 'I agree'}</button>
    {error && <p className="form-error" role="alert">{error}</p>}
  </section>;
}
