'use client';
import { FormEvent, ReactNode, useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Badge, Icon } from '../ui/primitives';

// Managed Sending: send from an address on EmailGenZ's own sending domain, with your name and your reply-to.
// The server decides everything (availability, subscription, domain readiness, allowed reply-to addresses);
// this screen only shows that state and submits the Owner's choices.
type Status = {
  available: boolean; entitled: boolean; domain: string | null; domainReady: boolean;
  identity: null | { email: string; prefix: string; displayName: string; replyTo: string; postalAddress: string; senderId: string; version: number; connectionStatus: string; enabled: boolean; createdAt: string };
  replyToOptions: string[]; suggestedName: string; suggestedPrefix?: string; prefixRules?: string; blockers: string[];
  reservations?: { prefix: string; email: string | null; expiresAt: string }[]; reservationDays?: number;
};
type Availability = { prefix: string; available: boolean; reason: string | null; message: string };

const BLOCKERS: Record<string, string> = {
  COMPANY_WORKSPACE: 'Managed Sending is for individual workspaces. Company workspaces send from their own domains with Domain Sending.',
  MANAGED_SENDING_SUBSCRIPTION_REQUIRED: 'Subscribe to Managed Sending to set up your sending address.',
  MANAGED_DOMAIN_NOT_VERIFIED: 'EmailGenZ’s sending domain is being prepared. You can set up your address once it is ready.',
  MANAGED_DOMAIN_RECHECK_REQUIRED: 'EmailGenZ is rechecking its sending domain. Sending resumes automatically once the check completes.',
  MANAGED_DOMAIN_SUSPENDED: 'Managed Sending is paused by EmailGenZ to protect deliverability. Your address and settings are kept.',
  MANAGED_SENDING_DISABLED: 'Managed Sending is turned off for now.',
  VERIFIED_REPLY_TO_REQUIRED: 'Verify your account email address first: replies to your campaigns go to it.',
};

const PREFIX_RULES = 'Use 2 to 32 lowercase letters, numbers and single hyphens, starting and ending with a letter or number.';
/** The same format rule the server applies (the server also checks reserved and taken prefixes). */
export const prefixFormatOk = (prefix: string) => /^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$/.test(prefix) && !prefix.includes('--');
/** The From line recipients will see. The domain always comes from the server. */
const day = (d: Date | string | number) => new Date(d).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
export const senderPreview = (name: string, prefix: string, domain: string | null) => `${name.replace(/\s+/g, ' ').trim() || 'Your business name'} <${prefix || 'prefix'}@${domain || 'send.emailgenz.com'}>`;

export function ManagedSending({ workspaceId, role, onPlans }: { workspaceId: string; role: string; onPlans: () => void }) {
  const base = `/workspaces/${workspaceId}/sending/managed`, owner = role === 'OWNER';
  const [status, setStatus] = useState<Status | null>(null), [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false), [editing, setEditing] = useState(false), [name, setName] = useState(''), [prefix, setPrefix] = useState(''), [check, setCheck] = useState<Availability | null>(null), [confirmChange, setConfirmChange] = useState(false);
  const load = useCallback(async () => { const s = await api<Status>(base); setStatus(s); setName(n => n || s.identity?.displayName || s.suggestedName || ''); setPrefix(p => p || s.identity?.prefix || s.suggestedPrefix || ''); return s; }, [base]);
  useEffect(() => { let alive = true; load().catch(e => alive && setError(e.message)); return () => { alive = false; }; }, [load]);
  // Live availability while the Owner types (debounced). Format problems are shown at once without asking the server.
  const ownerForm = owner && !!status?.available && status.entitled && (!status.identity || editing);
  useEffect(() => { setConfirmChange(false); }, [prefix, editing]);
  useEffect(() => {
    setCheck(null);
    if (!ownerForm || !prefixFormatOk(prefix)) return;
    let alive = true;
    const t = setTimeout(() => { api<Availability>(`${base}/prefix?prefix=${encodeURIComponent(prefix)}`).then(a => { if (alive) setCheck(a); }).catch(() => undefined); }, 350);
    return () => { alive = false; clearTimeout(t); };
  }, [prefix, ownerForm, base]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); if (busy) return;
    const f = new FormData(e.currentTarget), identity = status?.identity;
    // Changing the prefix changes the sending address: confirm first, showing both addresses and the 15-day hold.
    if (identity && prefix !== identity.prefix && !confirmChange) { setConfirmChange(true); return; }
    const body: Record<string, unknown> = { displayName: name.trim(), emailPrefix: prefix, replyTo: String(f.get('replyTo') || ''), postalAddress: String(f.get('postalAddress') || '').trim() };
    if (identity) body.version = identity.version; else body.authorized = f.get('authorized') === 'on';
    setBusy(true); setError(''); setNotice('');
    try { const s = await api<Status>(base, { method: 'POST', body: JSON.stringify(body) }); setStatus(s); setEditing(false); setConfirmChange(false); setNotice(identity ? 'Sender identity saved. New campaigns send as ' + senderPreview(s.identity?.displayName || '', s.identity?.prefix || '', s.domain) + '.' : 'Your Managed Sending address is ready. Choose it as the sender when you create a campaign.'); }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not save Managed Sending.'); }
    finally { setBusy(false); }
  }

  const heading = (badge: ReactNode) => <div className="panel-heading"><div><h3>Managed Sending</h3><p className="sending-explainer">Send without a domain of your own: from an EmailGenZ sending address with your name, and replies come straight to you. There is no DNS to set up. Google Sending is included.</p></div>{badge}</div>;
  if (!status) return <section className="panel sending-section managed-sending">{heading(null)}{error ? <div className="campaign-alert campaign-alert-error" role="alert">{error}</div> : <p className="helper-copy" role="status">Loading Managed Sending…</p>}</section>;

  if (!status.available) return <section className="panel sending-section managed-sending">{heading(<Badge status="PENDING">Coming soon</Badge>)}<p className="helper-copy">Managed Sending is not available to buy yet, so there is nothing to configure here. Domain Sending, from your own verified domain, is available now. <button type="button" className="text-button" onClick={onPlans}>View plans</button></p></section>;

  const identity = status.identity, blockers = status.blockers.filter(b => b !== 'MANAGED_SENDING_NOT_AVAILABLE');
  const ready = !!identity && identity.enabled && identity.connectionStatus === 'CONNECTED' && status.domainReady && status.entitled;
  const badge = identity ? <Badge status={ready ? 'ACTIVE' : 'PENDING'}>{ready ? 'Ready to send' : 'Needs attention'}</Badge> : <Badge status="PENDING">{status.entitled ? 'Set up your address' : 'Not subscribed'}</Badge>;
  const form = ownerForm && !blockers.includes('COMPANY_WORKSPACE');
  const prefixNote = !prefix ? null : !prefixFormatOk(prefix) ? { ok: false, text: status.prefixRules || PREFIX_RULES } : check?.prefix === prefix ? { ok: check.available, text: check.available ? (check.reason === 'CURRENT' ? 'Your current prefix.' : check.reason === 'YOURS' ? check.message : 'Available.') : check.message } : { ok: true, text: 'Checking availability…' };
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
      <div className="managed-sending-address"><span>Your sender identity</span><strong>{identity.displayName} &lt;{identity.email}&gt;</strong></div>
      <dl className="managed-sending-details"><div><dt>Replies go to</dt><dd>{identity.replyTo}</dd></div><div><dt>Postal address in every email</dt><dd>{identity.postalAddress}</dd></div>{!!status.reservations?.length && <div><dt>Previous addresses held for you</dt><dd>{status.reservations.map(r => <span key={r.prefix} className="managed-held">{r.email || r.prefix} until {day(r.expiresAt)}</span>)}</dd></div>}<div><dt>Connection</dt><dd>{identity.connectionStatus === 'CONNECTED' ? 'Connected' : identity.connectionStatus.toLowerCase().replaceAll('_', ' ')}</dd></div></dl>
      <p className="helper-copy">Choose this address as the sender when you create a campaign. Consent, unsubscribe and suppression rules, your plan limits and EmailGenZ’s list-health checks apply to every send.</p>
      {owner && <div className="sending-card-actions"><button type="button" className="button button-secondary" onClick={() => { setName(identity.displayName); setPrefix(identity.prefix); setNotice(''); setEditing(true); }}>Edit sender identity</button></div>}
    </div>}
    {!identity && !owner && status.entitled && <p className="helper-copy">Only the workspace Owner can set up the Managed Sending address.</p>}
    {form && !formBlocked && <form className="sending-config-form managed-sending-form" onSubmit={submit}>
      <h4 className="managed-sending-subhead">Sender identity</h4>
      <div className="form-two">
        <label>Business display name<input name="displayName" required minLength={2} maxLength={60} value={name} onChange={e => setName(e.target.value)} placeholder="Your business or brand" /><small>The business or brand name recipients see in their inbox.</small></label>
        <label>Email prefix<span className="managed-prefix-field"><input name="emailPrefix" required minLength={2} maxLength={32} value={prefix} onChange={e => setPrefix(e.target.value.trim().toLowerCase())} placeholder="offers" autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-describedby="managed-prefix-status" aria-invalid={prefixNote ? !prefixNote.ok : undefined} /><span className="managed-prefix-domain" aria-label="Sending domain (fixed)">@{status.domain}</span></span><small id="managed-prefix-status" className={prefixNote ? (prefixNote.ok ? 'managed-prefix-ok' : 'managed-prefix-error') : undefined} role="status">{prefixNote ? prefixNote.text : 'Lowercase letters, numbers and hyphens.'}</small></label>
      </div>
      <p className="helper-copy">Managed Sending uses EmailGenZ’s shared, authenticated sending domain <code>{status.domain}</code>, which cannot be changed. This address only sends: replies go to the reply-to address below.</p>
      <div className="managed-sending-preview" aria-live="polite"><span>Recipients will see</span><strong>{senderPreview(name, prefix, status.domain)}</strong></div>
      <label>Replies go to<select name="replyTo" required defaultValue={identity?.replyTo || status.replyToOptions[0]}>{status.replyToOptions.map(o => <option key={o} value={o}>{o}</option>)}</select><small>Only verified account emails of this workspace’s Owner and Admins can receive replies.</small></label>
      <label>Business postal address<input name="postalAddress" required maxLength={300} defaultValue={identity?.postalAddress} placeholder="Street, city, postcode, country" /><small>Shown in every campaign, as anti-spam laws require.</small></label>
      {!identity && <label className="sending-check"><input type="checkbox" name="authorized" required /><span>I will only send to people who agreed to receive my email, and I accept that EmailGenZ may pause sending to protect deliverability.</span></label>}
      {identity && <p className="sending-plan-note" role="note"><Icon name="shield" /><span>Campaigns already sent keep the name and address they were sent with. Campaigns waiting to send must be reviewed and approved again to use the new identity.</span></p>}
      {identity && confirmChange && <div className="billing-confirm managed-change-confirm" role="alertdialog" aria-labelledby="managed-change-title" aria-describedby="managed-change-hold">
        <h4 id="managed-change-title">Change your sending address?</h4>
        <dl className="managed-sending-details"><div><dt>Current address</dt><dd>{identity.displayName} &lt;{identity.email}&gt;</dd></div><div><dt>New address</dt><dd>{senderPreview(name, prefix, status.domain)}</dd></div></dl>
        <p id="managed-change-hold">Your current prefix <strong>{identity.prefix}</strong> stays reserved for this workspace for {status.reservationDays || 15} days, until {day(Date.now() + (status.reservationDays || 15) * 86400000)}. During that time no other customer can use it and you can switch back to it. After that, anyone can choose it.</p>
        <p className="helper-copy">Campaigns waiting to send must be reviewed and approved again to use the new address.</p>
        <div className="billing-confirm-actions"><button className="button button-primary" disabled={busy}>{busy ? 'Saving…' : 'Change address'}</button><button type="button" className="button button-quiet" disabled={busy} onClick={() => setConfirmChange(false)}>Keep editing</button></div>
      </div>}
      {!confirmChange && <div className="modal-actions">{identity && <button type="button" className="button button-secondary" disabled={busy} onClick={() => { setEditing(false); setError(''); }}>Cancel</button>}<button className="button button-primary" disabled={busy || !status.replyToOptions.length || !!prefixNote && !prefixNote.ok}>{busy ? 'Saving…' : identity ? 'Save sender identity' : 'Create my sending address'}</button></div>}
    </form>}
  </section>;
}
