'use client';
import { FormEvent, ReactNode, useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Badge, Icon } from '../ui/primitives';
import { Dialog } from '../ui/dialog';

// Owner/Admin member administration for the existing Contributors page. The server enforces every
// rule (role limits, last Owner, no self-changes); the UI only offers the actions it will accept.
type AdminMember = { id: string; userId: string; email: string; displayName: string | null; role: string; status: string; joinedAt: string; self: boolean; manageable: boolean; activeSenderGrants: number; personalSenders: number; googleConnections: number };
type PendingInvitation = { id: string; email: string; role: string; expiresAt: string; createdAt: string; revocable: boolean };
type Overview = { actorRole: string; assignableRoles: string[]; members: AdminMember[]; invitations: PendingInvitation[] };
const label = (role: string) => role.toLowerCase().replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());

export function MemberAdmin({ workspaceId, version = 0, fallback }: { workspaceId: string; version?: number; fallback?: ReactNode }) {
  const [data, setData] = useState<Overview | null>(null), [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false);
  const [roles, setRoles] = useState<Record<string, string>>({}), [removing, setRemoving] = useState<AdminMember | null>(null), [understood, setUnderstood] = useState(false);
  const base = `/workspaces/${workspaceId}`;
  const load = useCallback(async () => { setData(await api<Overview>(`${base}/member-admin`)); setRoles({}); }, [base]);
  useEffect(() => { let alive = true; load().catch(e => alive && setError((e as Error).message)); return () => { alive = false; }; }, [load, version]);
  async function act(fn: () => Promise<string>) {
    if (busy) return; setBusy(true); setError(''); setNotice('');
    try { const message = await fn(); setNotice(message); await load(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const post = (path: string, body: unknown = {}) => api<any>(base + path, { method: 'POST', body: JSON.stringify(body) });
  function remove(event: FormEvent) {
    event.preventDefault(); const member = removing!;
    void act(async () => { const r = await post(`/members/${member.id}/remove`, { confirm: true }); setRemoving(null); setUnderstood(false); return `${member.email} was removed.` + (r.googleDisconnectFailures ? ' A Google connection could not be disconnected automatically; disconnect it in Sending infrastructure.' : ''); });
  }
  // If member administration cannot be loaded, show the existing read-only member list instead.
  if (!data) return error ? <>{fallback}<p className="helper-copy" role="status">Member management is unavailable right now: {error}</p></> : <div className="panel campaign-skeleton" role="status">Loading members…</div>;
  return <div className="member-admin" aria-busy={busy}>
    {error && <div className="campaign-alert campaign-alert-error" role="alert">{error}</div>}
    {notice && <div className="campaign-toast" role="status">{notice}</div>}
    <div className="table-wrap"><table className="data-table member-admin-table"><thead><tr><th>Member</th><th>Role</th><th>Status</th><th>Sender access</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>
      {data.members.map(m => { const chosen = roles[m.id] ?? m.role; return <tr key={m.id}>
        <td data-label="Member"><strong className="member-name">{m.displayName || m.email}</strong>{m.self && <span className="member-self"> (you)</span>}<small className="member-email">{m.email}</small></td>
        <td data-label="Role">{m.manageable && m.status !== 'INVITED' ? <div className="member-role">
          <select aria-label={`Role for ${m.email}`} value={chosen} disabled={busy} onChange={e => setRoles(r => ({ ...r, [m.id]: e.target.value }))}>{[...new Set([m.role, ...data.assignableRoles])].map(role => <option key={role} value={role}>{label(role)}</option>)}</select>
          {chosen !== m.role && <button className="button button-secondary" disabled={busy} onClick={() => void act(async () => { const r = await post(`/members/${m.id}/role`, { role: chosen }); return `${m.email} is now ${label(chosen)}.` + (r.revokedSenderGrants ? ` ${r.revokedSenderGrants} sender access grant(s) ended because this role cannot send campaigns.` : ''); })}>Apply</button>}
        </div> : <Badge status={m.role}>{label(m.role)}</Badge>}</td>
        <td data-label="Status"><Badge status={m.status}>{label(m.status)}</Badge></td>
        <td data-label="Sender access"><small>{m.activeSenderGrants} grant(s){m.personalSenders ? ` · ${m.personalSenders} personal mailbox(es)` : ''}{m.googleConnections ? ` · ${m.googleConnections} Google connection(s)` : ''}</small></td>
        <td data-label="Actions"><div className="member-actions">{m.manageable && <>
          {m.status === 'ACTIVE' && <button className="button button-quiet" disabled={busy} onClick={() => void act(async () => { await post(`/members/${m.id}/suspend`); return `${m.email} is suspended. Their campaigns pause at the next sending check.`; })}>Suspend</button>}
          {m.status === 'SUSPENDED' && <button className="button button-quiet" disabled={busy} onClick={() => void act(async () => { await post(`/members/${m.id}/reactivate`); return `${m.email} is active again. Paused campaigns stay paused until someone resumes them.`; })}>Reactivate</button>}
          <button className="button button-quiet member-remove" disabled={busy} onClick={() => { setRemoving(m); setUnderstood(false); }}>Remove</button>
        </>}</div></td>
      </tr>; })}
    </tbody></table></div>
    <p className="helper-copy member-admin-note">{data.actorRole === 'OWNER' ? 'Owners can manage every member. A workspace always keeps at least one active Owner.' : 'Admins manage Campaign Managers, Editors and Analysts. Only an Owner can manage Owners and Admins.'} You cannot change your own role or status here.</p>
    <h3 className="member-admin-subhead">Pending invitations</h3>
    {data.invitations.length ? <div className="table-wrap"><table className="data-table member-admin-table"><thead><tr><th>Email</th><th>Role</th><th>Expires</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>{data.invitations.map(i => <tr key={i.id}>
      <td data-label="Email">{i.email}</td><td data-label="Role"><Badge status={i.role}>{label(i.role)}</Badge></td><td data-label="Expires">{new Date(i.expiresAt).toLocaleDateString()}</td>
      <td data-label="Actions">{i.revocable && <button className="button button-quiet" disabled={busy} onClick={() => void act(async () => { await post(`/invitations/${i.id}/revoke`); return `The invitation for ${i.email} was revoked.`; })}>Revoke</button>}</td>
    </tr>)}</tbody></table></div> : <p className="helper-copy">No pending invitations.</p>}
    {removing && <Dialog onClose={() => !busy && setRemoving(null)}><form onSubmit={remove} className="member-remove-dialog">
      <div className="modal-heading"><div><p className="eyebrow">CONTRIBUTORS</p><h2 id="modal-heading">Remove {removing.email}?</h2></div><button type="button" className="icon-button" aria-label="Close" onClick={() => setRemoving(null)}><Icon name="close" /></button></div>
      <p>Removing this member immediately ends their access to this workspace:</p>
      <ul className="member-consequences">
        <li>Campaigns they dispatched pause at the next sending check and cannot be resumed on their behalf.</li>
        <li>{removing.activeSenderGrants} sender access grant(s) end.</li>
        <li>{removing.personalSenders ? `${removing.personalSenders} personal mailbox(es) stay assigned to them and cannot be used. They are never moved to another person automatically; reclassify them explicitly if needed.` : 'No personal mailboxes are assigned to them.'}</li>
        <li>{removing.googleConnections ? `${removing.googleConnections} Google connection(s) they connected are disconnected.` : 'They have no connected Google account here.'}</li>
        <li>Pending invitations for their address expire.</li>
      </ul>
      <label className="sending-check"><input type="checkbox" checked={understood} onChange={e => setUnderstood(e.target.checked)} /><span>I understand and want to remove this member.</span></label>
      <div className="modal-actions"><button type="button" className="button button-secondary" disabled={busy} onClick={() => setRemoving(null)}>Cancel</button><button className="button button-danger" disabled={busy || !understood}>Remove member</button></div>
    </form></Dialog>}
  </div>;
}
