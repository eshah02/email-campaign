'use client';
import { FormEvent, ReactNode, useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Badge, Icon } from '../ui/primitives';

// Managed Sending: send from an address on EmailGenZ's own sending domain, with your name and your reply-to.
// The server decides everything (availability, subscription, domain readiness, allowed reply-to addresses);
// this screen only shows that state and submits the Owner's choices.
type Status = {
  available: boolean; entitled: boolean; domain: string | null; domainReady: boolean;
  identity: null | { email: string; displayName: string; replyTo: string; postalAddress: string; senderId: string; version: number; connectionStatus: string; enabled: boolean; createdAt: string };
  replyToOptions: string[]; suggestedName: string; blockers: string[];
};

const BLOCKERS: Record<string, string> = {
  COMPANY_WORKSPACE: 'Managed Sending is for individual workspaces. Company workspaces send from their own domains with Domain Sending.',
  MANAGED_SENDING_SUBSCRIPTION_REQUIRED: 'Subscribe to Managed Sending to set up your sending address.',
  MANAGED_DOMAIN_NOT_VERIFIED: 'EmailGenZ’s sending domain is being prepared. You can set up your address once it is ready.',
  MANAGED_DOMAIN_RECHECK_REQUIRED: 'EmailGenZ is rechecking its sending domain. Sending resumes automatically once the check completes.',
  MANAGED_DOMAIN_SUSPENDED: 'Managed Sending is paused by EmailGenZ to protect deliverability. Your address and settings are kept.',
  MANAGED_SENDING_DISABLED: 'Managed Sending is turned off for now.',
  VERIFIED_REPLY_TO_REQUIRED: 'Verify your account email address first: replies to your campaigns go to it.',
};

/** Shows the address the server will create: a readable prefix and a random suffix (never chosen by the browser). */
export const addressPreview = (name: string, domain: string | null) => {
  const slug = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20).replace(/-+$/g, '') || 'sender';
  return `${slug}.xxxxxx@${domain || 'emailgenz'}`;
};

export function ManagedSending({ workspaceId, role, onPlans }: { workspaceId: string; role: string; onPlans: () => void }) {
  const base = `/workspaces/${workspaceId}/sending/managed`, owner = role === 'OWNER';
  const [status, setStatus] = useState<Status | null>(null), [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false), [editing, setEditing] = useState(false), [name, setName] = useState(''), [addressName, setAddressName] = useState('');
  const load = useCallback(async () => { const s = await api<Status>(base); setStatus(s); setName(n => n || s.identity?.displayName || s.suggestedName || ''); return s; }, [base]);
  useEffect(() => { let alive = true; load().catch(e => alive && setError(e.message)); return () => { alive = false; }; }, [load]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); if (busy) return;
    const f = new FormData(e.currentTarget), identity = status?.identity;
    const body: Record<string, unknown> = { displayName: String(f.get('displayName') || '').trim(), replyTo: String(f.get('replyTo') || ''), postalAddress: String(f.get('postalAddress') || '').trim() };
    if (identity) body.version = identity.version; else { body.authorized = f.get('authorized') === 'on'; if (addressName.trim()) body.addressName = addressName.trim(); }
    setBusy(true); setError(''); setNotice('');
    try { const s = await api<Status>(base, { method: 'POST', body: JSON.stringify(body) }); setStatus(s); setEditing(false); setNotice(identity ? 'Sender details saved.' : 'Your Managed Sending address is ready. Choose it as the sender when you create a campaign.'); }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not save Managed Sending.'); }
    finally { setBusy(false); }
  }

  const heading = (badge: ReactNode) => <div className="panel-heading"><div><h3>Managed Sending</h3><p className="sending-explainer">Send without a domain of your own: from an EmailGenZ sending address with your name, and replies come straight to you. There is no DNS to set up. Google Sending is included.</p></div>{badge}</div>;
  if (!status) return <section className="panel sending-section managed-sending">{heading(null)}{error ? <div className="campaign-alert campaign-alert-error" role="alert">{error}</div> : <p className="helper-copy" role="status">Loading Managed Sending…</p>}</section>;

  if (!status.available) return <section className="panel sending-section managed-sending">{heading(<Badge status="PENDING">Coming soon</Badge>)}<p className="helper-copy">Managed Sending is not available to buy yet, so there is nothing to configure here. Domain Sending, from your own verified domain, is available now. <button type="button" className="text-button" onClick={onPlans}>View plans</button></p></section>;

  const identity = status.identity, blockers = status.blockers.filter(b => b !== 'MANAGED_SENDING_NOT_AVAILABLE');
  const ready = !!identity && identity.enabled && identity.connectionStatus === 'CONNECTED' && status.domainReady && status.entitled;
  const badge = identity ? <Badge status={ready ? 'ACTIVE' : 'PENDING'}>{ready ? 'Ready to send' : 'Needs attention'}</Badge> : <Badge status="PENDING">{status.entitled ? 'Set up your address' : 'Not subscribed'}</Badge>;
  const form = (owner && (!identity || editing)) && status.entitled && !blockers.includes('COMPANY_WORKSPACE');
  const formBlocked = !identity && blockers.some(b => b !== 'VERIFIED_REPLY_TO_REQUIRED');

  return <section className="panel sending-section managed-sending" aria-busy={busy}>
    {heading(badge)}
    {error && <div className="campaign-alert campaign-alert-error" role="alert">{error}</div>}
    {notice && <div className="campaign-toast" role="status">{notice}</div>}
    {!status.entitled && !blockers.includes('COMPANY_WORKSPACE') && <div className="managed-sending-offer">
      <div><strong>Managed Sending</strong><p className="helper-copy">An EmailGenZ sending address with your name, replies to your own inbox, sending limits and list-health protection included. Google Sending is included too.</p></div>
      <button type="button" className="button button-primary" onClick={onPlans}>{owner ? 'Subscribe in Plans & billing' : 'View plans'}</button>
    </div>}
    {blockers.filter(b => b !== 'MANAGED_SENDING_SUBSCRIPTION_REQUIRED' || status.entitled).map(b => BLOCKERS[b] && <p key={b} className="sending-plan-note" role="note"><Icon name="shield" /><span>{BLOCKERS[b]}</span></p>)}
    {identity && !editing && <div className="managed-sending-identity">
      <div className="managed-sending-address"><span>Your sending address</span><strong>{identity.displayName} &lt;{identity.email}&gt;</strong></div>
      <dl className="managed-sending-details"><div><dt>Replies go to</dt><dd>{identity.replyTo}</dd></div><div><dt>Postal address in every email</dt><dd>{identity.postalAddress}</dd></div><div><dt>Connection</dt><dd>{identity.connectionStatus === 'CONNECTED' ? 'Connected' : identity.connectionStatus.toLowerCase().replaceAll('_', ' ')}</dd></div></dl>
      <p className="helper-copy">Choose this address as the sender when you create a campaign. Consent, unsubscribe and suppression rules, your plan limits and EmailGenZ’s list-health checks apply to every send.</p>
      {owner && <div className="sending-card-actions"><button type="button" className="button button-secondary" onClick={() => { setName(identity.displayName); setEditing(true); }}>Edit sender details</button></div>}
    </div>}
    {!identity && !owner && status.entitled && <p className="helper-copy">Only the workspace Owner can set up the Managed Sending address.</p>}
    {form && !formBlocked && <form className="sending-config-form managed-sending-form" onSubmit={submit}>
      <div className="form-two">
        <label>Sender name<input name="displayName" required maxLength={80} value={name} onChange={e => setName(e.target.value)} placeholder="Acme Bakery" /><small>Recipients see this name in their inbox.</small></label>
        {!identity && <label>Address name (optional)<input name="addressName" maxLength={40} value={addressName} onChange={e => setAddressName(e.target.value)} placeholder={name || 'acme-bakery'} /><small>Your address will look like <code>{addressPreview(addressName || name, status.domain)}</code>. The last part is random so no one can claim your name in advance.</small></label>}
      </div>
      <label>Replies go to<select name="replyTo" required defaultValue={identity?.replyTo || status.replyToOptions[0]}>{status.replyToOptions.map(o => <option key={o} value={o}>{o}</option>)}</select><small>Only verified account emails of this workspace’s Owner and Admins can receive replies.</small></label>
      <label>Business postal address<input name="postalAddress" required maxLength={300} defaultValue={identity?.postalAddress} placeholder="Street, city, postcode, country" /><small>Shown in every campaign, as anti-spam laws require.</small></label>
      {!identity && <label className="sending-check"><input type="checkbox" name="authorized" required /><span>I will only send to people who agreed to receive my email, and I accept that EmailGenZ may pause sending to protect deliverability.</span></label>}
      <div className="modal-actions">{identity && <button type="button" className="button button-secondary" disabled={busy} onClick={() => setEditing(false)}>Cancel</button>}<button className="button button-primary" disabled={busy || !status.replyToOptions.length}>{busy ? 'Saving…' : identity ? 'Save sender details' : 'Create my sending address'}</button></div>
    </form>}
  </section>;
}
