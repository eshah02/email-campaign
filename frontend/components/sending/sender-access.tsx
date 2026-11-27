'use client';
import { FormEvent, useState } from 'react';
import { api } from '../../lib/api';
import { Badge, Icon } from '../ui/primitives';
import { Dialog } from '../ui/dialog';

// Owner/Admin sender classification and access grants, shown inside each sender identity card.
// The server enforces every rule; this panel explains the state and offers only valid actions.
export type WorkspaceMember = { id: string; role: string; status: string; user: { id: string; email: string; displayName: string | null } };
export type SenderGrant = { id: string; kind: string; senderAddressId: string; userId: string; grantedAt: string; membership: { role: string; status: string; user: { id: string; email: string; displayName: string | null } } };
const SENDING_ROLES = ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER'];
const who = (m?: { email: string; displayName: string | null }) => m ? (m.displayName ? `${m.displayName} (${m.email})` : m.email) : 'a former member';
const when = (s: string | null) => s ? new Date(s).toLocaleDateString() : '';
const CODES: Record<string, string> = { SENDER_CLASSIFICATION_REQUIRED: 'Sender not classified', SENDER_NOT_AUTHORIZED_FOR_ACTOR: 'Dispatcher has no access grant', GOOGLE_CONNECTION_NOT_OWNED: 'Not the Google account owner' };

/** Derived classification state; a classification only counts for the address it was made for. */
export function senderState(s: any) {
  const email = String(s.email || '').trim().toLowerCase();
  const type: 'PERSONAL' | 'SHARED' | null = s.mailboxType && s.classifiedEmail === email ? s.mailboxType : null;
  return { email, type, stale: !!s.mailboxType && !type,
    personalConfirmed: type === 'PERSONAL' && !!s.assignedUserId && s.ownerConfirmedByUserId === s.assignedUserId && s.ownerConfirmedEmail === email,
    sharedConfirmed: type === 'SHARED' && !s.ownerConfirmedByUserId && s.ownerConfirmedEmail === email };
}

export function SenderAccess({ base, sender, members, grants, onChanged }: { base: string; sender: any; members: WorkspaceMember[]; grants: SenderGrant[]; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState(''), [classifying, setClassifying] = useState(false);
  const [kind, setKind] = useState<'PERSONAL' | 'SHARED'>(sender.mailboxType === 'SHARED' ? 'SHARED' : 'PERSONAL'), [grantee, setGrantee] = useState(''), [sharedOk, setSharedOk] = useState(false);
  const st = senderState(sender), mine = grants.filter(g => g.senderAddressId === sender.id), assignee = members.find(m => m.user.id === sender.assignedUserId);
  const active = members.filter(m => m.status === 'ACTIVE'), granted = new Set(mine.map(g => g.userId));
  const candidates = st.type === 'PERSONAL' ? active.filter(m => m.user.id === sender.assignedUserId && SENDING_ROLES.includes(m.role) && !granted.has(m.user.id)) : active.filter(m => SENDING_ROLES.includes(m.role) && !granted.has(m.user.id));
  const ready = st.type === 'PERSONAL' ? st.personalConfirmed : st.sharedConfirmed;
  const id = sender.id;
  async function act(fn: () => Promise<string>) { if (busy) return; setBusy(true); setError(''); setNotice(''); try { const m = await fn(); await onChanged(); setNotice(m); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } }
  const post = (path: string, body: unknown) => api<any>(base + path, { method: 'POST', body: JSON.stringify(body) });
  function classify(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); const f = new FormData(e.currentTarget);
    const body = kind === 'PERSONAL' ? { mailboxType: 'PERSONAL', assignedUserId: String(f.get('assignedUserId') || '') } : { mailboxType: 'SHARED', confirmShared: f.has('confirmShared'), note: String(f.get('note') || '') };
    void act(async () => { const r = await post(`/identities/${id}/classification`, body); setClassifying(false); return (kind === 'PERSONAL' ? 'Classified as a personal mailbox. Send a mailbox confirmation; the assigned member must confirm it while signed in.' : 'Classified as a shared mailbox. Send a mailbox confirmation; the mailbox holder must confirm shared use.') + (r.revokedGrants ? ` ${r.revokedGrants} previous access grant(s) were revoked.` : ''); });
  }
  const status = !st.type ? { badge: 'UNTESTED', text: st.stale ? 'Classification out of date' : 'Unclassified' } : st.type === 'PERSONAL' ? { badge: st.personalConfirmed ? 'VERIFIED' : 'PAUSED', text: 'Personal mailbox' } : { badge: st.sharedConfirmed ? 'VERIFIED' : 'PAUSED', text: 'Shared mailbox' };
  return <section className="sender-access" aria-label={`Sender access for ${sender.email}`}>
    <div className="sender-access-head"><h5>Sender access</h5><Badge status={status.badge}>{status.text}</Badge></div>
    {!st.type && <p className="helper-copy">{st.stale ? 'This sender’s address changed after it was classified. Classify it again before anyone can be granted access.' : 'Legacy sender: it keeps sending while sender-grant enforcement is off. Classify it as a personal or shared mailbox before granting access.'}</p>}
    {st.type === 'PERSONAL' && <p className="helper-copy">{st.personalConfirmed ? `Assigned to ${who(assignee?.user)}. Confirmed by them on ${when(sender.ownerConfirmedAt)}.` : `Assigned to ${who(assignee?.user)}. Waiting for ${assignee ? 'them' : 'the assigned member'} to confirm: send a mailbox confirmation, then ${assignee ? assignee.user.email : 'the member'} must open the link while signed in to their own account. An administrator cannot confirm on their behalf.`}</p>}
    {st.type === 'SHARED' && <p className="helper-copy">{st.sharedConfirmed ? `Shared use confirmed on ${when(sender.ownerConfirmedAt)}. Members you grant access to can send campaigns from this mailbox.` : 'Shared company mailbox. Send a new mailbox confirmation: whoever controls the mailbox must confirm shared use before anyone can be granted access.'}{sender.classificationNote ? <><br /><span className="sender-access-note">Authorization note (admins only): {sender.classificationNote}</span></> : null}</p>}
    <div className="sender-access-actions"><button className="button button-secondary" disabled={busy || !!sender.disabledAt} onClick={() => { setKind(sender.mailboxType === 'SHARED' ? 'SHARED' : 'PERSONAL'); setClassifying(true); setError(''); }}>{st.type ? 'Change classification' : 'Classify sender'}</button></div>
    {st.type && <div className="sender-grants">
      <h6>Who can send as this sender</h6>
      {mine.length ? <ul>{mine.map(g => <li key={g.id}><span>{who(g.membership.user)} <small>· {g.kind.toLowerCase()} · since {when(g.grantedAt)}</small></span><button className="button button-quiet" disabled={busy} onClick={() => void act(async () => { await post(`/sender-grants/${g.id}/revoke`, { reason: 'Revoked in Sending infrastructure' }); return `Access for ${g.membership.user.email} was revoked.`; })}>Revoke</button></li>)}</ul> : <p className="helper-copy">No one has been granted access yet.</p>}
      {ready && candidates.length > 0 && <form className="sender-grant-form" onSubmit={e => { e.preventDefault(); const member = candidates.find(m => m.user.id === (grantee || candidates[0].user.id))!; void act(async () => { await post(`/identities/${id}/grants`, { userId: member.user.id, kind: st.type, ...(st.type === 'SHARED' ? { confirmShared: sharedOk } : {}) }); setSharedOk(false); setGrantee(''); return `${member.user.email} can now send as ${sender.email}.`; }); }}>
        <select aria-label={`Member to grant access to ${sender.email}`} value={grantee || candidates[0].user.id} onChange={e => setGrantee(e.target.value)}>{candidates.map(m => <option key={m.user.id} value={m.user.id}>{who(m.user)}</option>)}</select>
        {st.type === 'SHARED' && <label className="sending-check"><input type="checkbox" checked={sharedOk} onChange={e => setSharedOk(e.target.checked)} /><span>I authorize this member to send from this shared mailbox.</span></label>}
        <button className="button button-secondary" disabled={busy || (st.type === 'SHARED' && !sharedOk)}>Grant access</button>
      </form>}
      {!ready && <p className="helper-copy">Access can be granted after the mailbox confirmation is completed.</p>}
    </div>}
    {error && <p role="alert" className="campaign-alert campaign-alert-error">{error}</p>}{notice && <p role="status" className="helper-copy">{notice}</p>}
    {classifying && <Dialog className="sending-config-dialog" onClose={() => !busy && setClassifying(false)}><form className="sending-config-form" onSubmit={classify}>
      <div className="modal-heading"><div><p className="eyebrow">SENDER ACCESS</p><h2 id="modal-heading">Classify {sender.email}</h2></div><button type="button" className="icon-button" aria-label="Close" onClick={() => setClassifying(false)}><Icon name="close" /></button></div>
      <fieldset className="sender-kind"><legend>Mailbox type</legend>
        <label className="sending-check"><input type="radio" name="kind" checked={kind === 'PERSONAL'} onChange={() => setKind('PERSONAL')} /><span><strong>Personal mailbox</strong> — belongs to one employee. Only that employee can confirm it, and only they can be granted access.</span></label>
        <label className="sending-check"><input type="radio" name="kind" checked={kind === 'SHARED'} onChange={() => setKind('SHARED')} /><span><strong>Shared company mailbox</strong> — controlled by the company. Members you authorize can send campaigns from it.</span></label>
      </fieldset>
      {kind === 'PERSONAL' ? <label>Assigned employee<select name="assignedUserId" required defaultValue={sender.assignedUserId || ''}><option value="" disabled>Choose a member</option>{active.map(m => <option key={m.user.id} value={m.user.id}>{who(m.user)}</option>)}</select></label> : <>
        <p className="helper-copy">A shared mailbox can be used by several members. After you classify it, a new mailbox confirmation must be accepted by whoever controls the mailbox; the email explains that authorized members will send from it. A member’s own account address cannot be shared.</p>
        <label>Company authorization<textarea name="note" required minLength={10} maxLength={500} placeholder="Who approved shared use of this mailbox, and when" /></label>
        <label className="sending-check"><input type="checkbox" name="confirmShared" required /><span>I confirm this is a company-controlled mailbox and I authorize shared sending from it.</span></label></>}
      {st.type && <p className="campaign-alert">Changing the type or the assigned employee revokes every current access grant for this sender and requires a new mailbox confirmation.</p>}
      <div className="modal-actions"><button type="button" className="button button-secondary" disabled={busy} onClick={() => setClassifying(false)}>Cancel</button><button className="button button-primary" disabled={busy}>Save classification</button></div>
    </form></Dialog>}
  </section>;
}

/** Shadow-mode diagnostics: jobs that sender-grant enforcement would block. Identifiers and codes only. */
export function SenderDiagnostics({ diagnostics, members }: { diagnostics: any; members: WorkspaceMember[] }) {
  if (!diagnostics) return null;
  const blocked = (diagnostics.items || []).filter((i: any) => !i.authorized);
  return <div className="sender-diagnostics" role="region" aria-label="Sender authorization diagnostics">
    <strong>{diagnostics.enforced ? 'Sender-grant enforcement is on.' : 'Sender-grant enforcement is off (shadow mode).'}</strong>
    <p>{diagnostics.enforced ? 'Campaigns without a valid access grant are blocked.' : 'Campaigns send as before. This is what would be blocked if enforcement were turned on.'} {diagnostics.checkedJobs} active job(s) checked, {diagnostics.wouldBlock} would be blocked.</p>
    {blocked.length > 0 && <ul>{blocked.map((i: any) => <li key={i.jobId}><span>Campaign job {String(i.jobId).slice(0, 8)} · {String(i.state).toLowerCase()} · dispatched by {who(members.find(m => m.user.id === i.actorUserId)?.user)}</span><small>{i.issues.map((c: string) => CODES[c] || c).join(' · ')}</small></li>)}</ul>}
  </div>;
}
