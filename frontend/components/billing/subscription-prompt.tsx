'use client';
import { SUBSCRIPTION_REQUIRED_CODES } from './billing-core';

/** True when an error means "a subscription is needed for this sending method". */
export const needsPlan = (code?: string, extra: string[] = []) => !!code && (SUBSCRIPTION_REQUIRED_CODES.includes(code) || extra.includes(code));

/** Shown next to a blocked send/schedule/resume: the backend message stays visible, this adds the way forward. */
export function ViewPlans({ code, onViewPlans, extra }: { code?: string; onViewPlans?: (() => void) | null; extra?: string[] }) {
  // null means the person cannot buy plans (for example a company employee): the message alone is shown.
  if (!needsPlan(code, extra) || onViewPlans === null) return null;
  return <button type="button" className="button button-primary billing-view-plans" onClick={onViewPlans || (() => { window.location.hash = 'billing'; })}>View plans</button>;
}
