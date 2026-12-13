'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Dialog } from '../ui/dialog';
import { Icon } from '../ui/primitives';
import { CompanyApiError, companyApi, errorText, send } from './company-api';
import { copy } from './copy';
import type { CompanyRole } from './company-module';

type ManagedRole = Exclude<CompanyRole, 'OWNER'>;
/** Roles this person may give: Administrators manage day-to-day roles; only the Owner adds or removes Administrators. */
const assignable = (isOwner: boolean): ManagedRole[] => [...(isOwner ? ['ADMIN' as const] : []), 'CAMPAIGN_MANAGER', 'EDITOR', 'ANALYST'];

type Permissions = { canSend: boolean; requiresApproval: boolean; canSchedule: boolean; canImportRecipients: boolean; dailyQuota: number | null; monthlyQuota: number | null; version?: number };
type Person = { userId: string; name: string; email: string; role: CompanyRole; status: 'ACTIVE' | 'SUSPENDED'; joinedAt: string; permissions?: Permissions | null; campaigns: number; addresses: number; isMe: boolean; manageable: boolean };
type Invitation = { id: string; email: string; role: ManagedRole; expiresAt: string; permissions: (Permissions & { addresses: number }) | null; cancellable: boolean };
type Limits = { companyDaily: number | null; companyMonthly: number | null; accessDaily: number | null; accessMonthly: number | null };
type PeopleList = { people: Person[]; invitations: Invitation[]; limits: Limits; maxPeople: number; seatsUsed: number; canInvite: boolean };
type Policy = { defaultCanSend: boolean; defaultRequiresApproval: boolean; defaultCanSchedule: boolean; defaultCanImport: boolean; defaultDailyQuota: number | null; defaultMonthlyQuota: number | null; companyDailyLimit: number | null; companyMonthlyLimit: number | null; personContactLimit?: number | null; version: number };
type SharedAddress = { id: string; email: string; displayName: string; kind: string; status: string };

const p = copy.people;
const formatDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
const numberOrNull = (v: string) => v.trim() === '' ? null : Number(v);
const text = (n: number | null | undefined) => n === null || n === undefined ? '' : String(n);

function Flash({ notice, error, onClose }: { notice: string; error: string; onClose: () => void }) {
  if (!notice && !error) return null;
  return <div className={`flash-message ${error ? 'flash-error' : 'flash-success'}`} role={error ? 'alert' : 'status'}>{error || notice}<button aria-label={copy.close} onClick={onClose}><Icon name="close" /></button></div>;
}

function Check({ id, label, help, checked, onChange }: { id: string; label: string; help?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return <label className="company-check" htmlFor={id}><input id={id} type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} aria-describedby={help ? id + '-help' : undefined} /><span><strong>{label}</strong>{help && <small id={id + '-help'}>{help}</small>}</span></label>;
}

function NumberField({ id, label, help, value, onChange }: { id: string; label: string; help?: string; value: string; onChange: (v: string) => void }) {
  return <div className="company-field"><label htmlFor={id}>{label}</label><input id={id} type="number" inputMode="numeric" min={1} step={1} value={value} onChange={e => onChange(e.target.value)} aria-describedby={help ? id + '-help' : undefined} />{help && <small id={id + '-help'}>{help}</small>}</div>;
}

type PermForm = { canSend: boolean; requiresApproval: boolean; canSchedule: boolean; canImportRecipients: boolean; dailyQuota: string; monthlyQuota: string };
function PermissionFields({ prefix, form, set }: { prefix: string; form: PermForm; set: (patch: Partial<PermForm>) => void }) {
  const t = copy.permissions;
  return <>
    <Check id={prefix + '-send'} label={t.canSend} help={t.canSendHelp} checked={form.canSend} onChange={v => set({ canSend: v })} />
    <Check id={prefix + '-approval'} label={t.requiresApproval} help={t.requiresApprovalHelp} checked={form.requiresApproval} onChange={v => set({ requiresApproval: v })} />
    <Check id={prefix + '-schedule'} label={t.canSchedule} checked={form.canSchedule} onChange={v => set({ canSchedule: v })} />
    <Check id={prefix + '-import'} label={t.canImport} checked={form.canImportRecipients} onChange={v => set({ canImportRecipients: v })} />
    <div className="company-two">
      <NumberField id={prefix + '-daily'} label={t.dailyQuota} help={t.quotaHelp} value={form.dailyQuota} onChange={v => set({ dailyQuota: v })} />
      <NumberField id={prefix + '-monthly'} label={t.monthlyQuota} value={form.monthlyQuota} onChange={v => set({ monthlyQuota: v })} />
    </div>
  </>;
}

function summary(perm: Permissions) {
  return [perm.canSend ? p.canSendYes : p.canSendNo, perm.canSend ? (perm.requiresApproval ? p.needsApproval : p.noApproval) : null, perm.dailyQuota ? p.dailyLimit(perm.dailyQuota) : null, perm.monthlyQuota ? p.monthlyLimit(perm.monthlyQuota) : null].filter(Boolean).join(' · ');
}

export function PeopleView({ companyId, isOwner, canUsePlan }: { companyId: string; isOwner: boolean; canUsePlan: boolean }) {
  const [list, setList] = useState<PeopleList | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [editing, setEditing] = useState<Person | null>(null);
  const [removing, setRemoving] = useState<Person | null>(null);
  const [locksVersion, setLocksVersion] = useState(0);
  const base = `/company/${companyId}`;
  const load = useCallback(async () => { try { setList(await companyApi<PeopleList>(base + '/employees')); } catch (e) { setError(errorText(e)); } }, [base]);
  useEffect(() => { load(); }, [load]);
  async function act(key: string, path: string, body: unknown, done: string, confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(key); setError(''); setNotice('');
    try { await companyApi(base + path, send('POST', body)); setNotice(done); await load(); } catch (e) { setError(errorText(e)); } finally { setBusy(''); }
  }
  if (!list) return error ? <section className="panel company-panel" role="alert"><p>{error}</p><button className="button button-secondary" onClick={load}>{copy.retry}</button></section> : <div className="company-loading" role="status">{copy.loading}</div>;

  return <div className="company-module">
    <Flash notice={notice} error={error} onClose={() => { setError(''); setNotice(''); }} />
    <section className="panel company-panel" aria-labelledby="company-people-title">
      <h3 id="company-people-title">{p.title}</h3><p className="muted">{p.intro}</p>
      <p className="muted"><small>{p.seats(list.seatsUsed, list.maxPeople)}</small></p>
      <ul className="company-address-list">{list.people.map(x => <li key={x.userId}>
        <div>
          <strong>{x.name}</strong>{x.isMe && <> <span className="badge badge-pending">{p.you}</span></>} <span className="badge badge-subscribed">{copy.roles[x.role]}</span>{x.status === 'SUSPENDED' && <> <span className="badge badge-unsubscribed">{p.suspended}</span></>}<br />
          <small>{x.email} · {p.campaigns(x.campaigns)} · {p.addresses(x.addresses)}</small><br />
          <small className="muted">{x.role === 'CAMPAIGN_MANAGER' ? (x.permissions ? summary(x.permissions) : p.canSendNo) : x.role === 'OWNER' || x.role === 'ADMIN' ? p.adminsHaveNoLimits : copy.roleHelp[x.role]}</small>
        </div>
        {x.manageable && <div className="company-actions">
          {x.role === 'CAMPAIGN_MANAGER' && <button className="button button-secondary" disabled={!!busy} onClick={() => setEditing(x)}>{p.editPermissions}</button>}
          <label className="sr-only" htmlFor={'role-' + x.userId}>{p.roleFor(x.name)}</label>
          <select id={'role-' + x.userId} className="company-role-select" value={x.role} disabled={!!busy} onChange={ev => { const role = ev.target.value as ManagedRole; act(x.userId + 'role', `/employees/${x.userId}/role`, { role }, p.role_notice(x.name), p.roleChangeConfirm(x.name, copy.roles[role])); }}>
            {assignable(isOwner).includes(x.role as ManagedRole) ? null : <option value={x.role}>{copy.roles[x.role]}</option>}
            {assignable(isOwner).map(role => <option key={role} value={role}>{copy.roles[role]}</option>)}
          </select>
          {x.status === 'ACTIVE'
            ? <button className="button button-ghost" disabled={!!busy} onClick={() => act(x.userId + 'suspend', `/employees/${x.userId}/suspend`, undefined, p.suspended_notice(x.name), p.suspendConfirm(x.name))}>{p.suspend}</button>
            : <button className="button button-secondary" disabled={!!busy} onClick={() => act(x.userId + 'reactivate', `/employees/${x.userId}/reactivate`, undefined, p.reactivated_notice(x.name))}>{p.reactivate}</button>}
          {x.role !== 'OWNER' && <button className="button button-danger" disabled={!!busy} onClick={() => setRemoving(x)}>{p.remove}</button>}
        </div>}
      </li>)}</ul>
    </section>
    <section className="panel company-panel" aria-labelledby="company-invitations-title">
      <h3 id="company-invitations-title">{p.invitationsTitle}</h3>
      {!list.invitations.length && <p className="muted">{p.noInvitations}</p>}
      <ul className="company-address-list">{list.invitations.map(i => <li key={i.id}>
        <div><strong>{i.email}</strong><br /><small>{p.invitedAs(copy.roles[i.role])} · {p.expires(formatDate(i.expiresAt))}</small>{i.permissions && i.role === 'CAMPAIGN_MANAGER' && <><br /><small className="muted">{summary(i.permissions)}</small></>}</div>
        {i.cancellable && <div className="company-actions"><button className="button button-ghost" disabled={!!busy} onClick={() => act(i.id + 'cancel', `/invitations/${i.id}/cancel`, undefined, p.cancelled_notice, p.cancelInvitationConfirm(i.email))}>{p.cancelInvitation}</button></div>}
      </li>)}</ul>
    </section>
    <InviteForm base={base} isOwner={isOwner} list={list} canUsePlan={canUsePlan} onSent={async email => { setNotice(copy.invite.sent(email)); await load(); }} />
    {editing && <EditPermissions person={editing} base={base} onClose={() => setEditing(null)} onSaved={async () => { setNotice(p.saved_notice(editing.name)); setEditing(null); await load(); }} />}
    <LockedContacts key={locksVersion} base={base} people={list.people} onReleased={name => { setNotice(copy.locks.done(name)); setLocksVersion(v => v + 1); }} onError={setError} />
    {removing && <RemovePerson person={removing} people={list.people} base={base} onClose={() => setRemoving(null)} onRemoved={async (locked: number) => { setNotice(locked ? p.removed_locked_notice(removing.name, locked) : p.removed_notice(removing.name)); setRemoving(null); setLocksVersion(v => v + 1); await load(); }} />}
  </div>;
}

function InviteForm({ base, isOwner, list, canUsePlan, onSent }: { base: string; isOwner: boolean; list: PeopleList; canUsePlan: boolean; onSent: (email: string) => void }) {
  const t = copy.invite;
  const blank = (): PermForm & { email: string; role: ManagedRole; addressIds: string[] } => ({ email: '', role: 'CAMPAIGN_MANAGER', canSend: false, requiresApproval: true, canSchedule: true, canImportRecipients: true, dailyQuota: '', monthlyQuota: '', addressIds: [] });
  const [form, setForm] = useState(blank);
  const [addresses, setAddresses] = useState<SharedAddress[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [devCode, setDevCode] = useState('');
  useEffect(() => {
    companyApi<{ policy: Policy }>(base + '/policy').then(r => setForm(f => ({ ...f, canSend: r.policy.defaultCanSend, requiresApproval: r.policy.defaultRequiresApproval, canSchedule: r.policy.defaultCanSchedule, canImportRecipients: r.policy.defaultCanImport, dailyQuota: text(r.policy.defaultDailyQuota), monthlyQuota: text(r.policy.defaultMonthlyQuota) }))).catch(() => undefined);
    companyApi<{ addresses: SharedAddress[] }>(base + '/addresses').then(r => setAddresses(r.addresses.filter(a => a.kind === 'SHARED' && a.status === 'READY'))).catch(() => undefined);
  }, [base]);
  const blocked = !canUsePlan || !list.canInvite ? t.locked : list.seatsUsed >= list.maxPeople ? t.full : '';
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError(''); setDevCode('');
    const body: Record<string, unknown> = { email: form.email.trim(), role: form.role };
    if (form.role === 'CAMPAIGN_MANAGER') Object.assign(body, { canSend: form.canSend, requiresApproval: form.requiresApproval, canSchedule: form.canSchedule, canImportRecipients: form.canImportRecipients, dailyQuota: numberOrNull(form.dailyQuota), monthlyQuota: numberOrNull(form.monthlyQuota), addressIds: form.addressIds });
    try {
      const result = await companyApi<{ email: string; developmentInviteToken?: string }>(base + '/invitations', send('POST', body));
      if (result.developmentInviteToken) setDevCode(result.developmentInviteToken);
      setForm(f => ({ ...f, email: '', addressIds: [] })); onSent(result.email);
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  return <section className="panel company-panel" aria-labelledby="company-invite-title">
    <h3 id="company-invite-title">{t.title}</h3>
    {devCode && <p className="company-hint" role="note">{t.devCode} <code>{devCode}</code></p>}
    {blocked ? <p className="muted">{blocked}</p> : <form className="form-stack" onSubmit={submit}>
      <div className="company-field"><label htmlFor="inv-email">{t.email}</label><input id="inv-email" type="email" required maxLength={254} value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} aria-describedby="inv-email-help" /><small id="inv-email-help">{t.emailHelp}</small></div>
      <fieldset className="company-radios"><legend>{t.role}</legend>
        {assignable(isOwner).map(role => <label key={role}><input type="radio" name="inv-role" value={role} checked={form.role === role} onChange={() => setForm(f => ({ ...f, role }))} /><span><strong>{copy.roles[role]}</strong><small>{copy.roleHelp[role]}</small></span></label>)}
        {!isOwner && <small className="muted">{t.ownerInvitesAdmins}</small>}
      </fieldset>
      {form.role === 'CAMPAIGN_MANAGER' && <>
        <fieldset className="company-checks"><legend>{t.permissions}</legend><PermissionFields prefix="inv" form={form} set={patch => setForm(f => ({ ...f, ...patch }))} /></fieldset>
        <fieldset className="company-checks"><legend>{t.addresses}</legend><small className="muted">{t.addressesHelp}</small>
          {!addresses.length ? <p className="muted">{t.noAddresses}</p> : addresses.map(a => <Check key={a.id} id={'inv-addr-' + a.id} label={`${a.displayName} <${a.email}>`} checked={form.addressIds.includes(a.id)} onChange={v => setForm(f => ({ ...f, addressIds: v ? [...f.addressIds, a.id] : f.addressIds.filter(x => x !== a.id) }))} />)}
        </fieldset>
      </>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="company-actions"><button className="button button-primary" disabled={busy || !form.email.trim()}>{busy ? t.sending : t.send}</button></div>
    </form>}
  </section>;
}

function EditPermissions({ person, base, onClose, onSaved }: { person: Person; base: string; onClose: () => void; onSaved: () => void }) {
  const perm = person.permissions;
  const [form, setForm] = useState<PermForm>({ canSend: perm?.canSend ?? false, requiresApproval: perm?.requiresApproval ?? true, canSchedule: perm?.canSchedule ?? true, canImportRecipients: perm?.canImportRecipients ?? true, dailyQuota: text(perm?.dailyQuota), monthlyQuota: text(perm?.monthlyQuota) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try { await companyApi(`${base}/employees/${person.userId}/permissions`, send('PATCH', { ...form, dailyQuota: numberOrNull(form.dailyQuota), monthlyQuota: numberOrNull(form.monthlyQuota), ...(perm?.version !== undefined ? { version: perm.version } : {}) })); onSaved(); }
    catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  return <Dialog onClose={onClose} label="company-perm-title">
    <h2 id="company-perm-title">{copy.permissions.title(person.name)}</h2>
    <form className="form-stack" onSubmit={save}>
      <PermissionFields prefix="perm" form={form} set={patch => setForm(f => ({ ...f, ...patch }))} />
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="company-actions"><button type="button" className="button button-secondary" onClick={onClose}>{copy.cancel}</button><button className="button button-primary" disabled={busy}>{busy ? copy.saving : copy.permissions.save}</button></div>
    </form>
  </Dialog>;
}

type RemovalImpact = { contactsShared: boolean; contacts: number; lists: number; sharedLists: number; campaigns: number; othersCampaignsOnSharedLists: number };
type ContactLock = { id: string; formerName: string; removedBy: string | null; lockedAt: string; contacts: number; lists: number; status: 'LOCKED' | 'RELEASED'; releasedTo: string | null; releasedAt: string | null; keptContacts: number | null; duplicatesResolvedAt?: string | null; resolvedContacts?: number | null; mergedContacts?: number | null; canResolve?: boolean };

/** D-C6: locked contacts of people who left (counts only). The Owner can release a lock to one person. */
function LockedContacts({ base, people, onReleased, onError }: { base: string; people: Person[]; onReleased: (name: string) => void; onError: (m: string) => void }) {
  const t = copy.locks;
  const [data, setData] = useState<{ canRelease: boolean; locks: ContactLock[] } | null>(null);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [sure, setSure] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState('');
  const [loadError, setLoadError] = useState('');
  const load = useCallback(async () => { try { setData(await companyApi(base + '/contact-locks')); setLoadError(''); } catch (e) { setLoadError(errorText(e)); } }, [base]);
  useEffect(() => { load(); }, [load]);
  const receivers = people.filter(x => x.status === 'ACTIVE' && ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER'].includes(x.role));
  if (!data) return loadError ? <section className="panel company-panel" aria-labelledby="company-locks-title"><h3 id="company-locks-title">{t.title}</h3><p className="muted">{loadError}</p></section> : null;
  async function release(lock: ContactLock, ev: FormEvent) {
    ev.preventDefault();
    const to = choice[lock.id] || receivers[0]?.userId; const who = receivers.find(x => x.userId === to);
    if (!to || !who) return;
    setBusy(lock.id);
    try { await companyApi(`${base}/contact-locks/${lock.id}/release`, send('POST', { toUserId: to, confirm: true })); onReleased(who.name); await load(); }
    catch (e) { onError(errorText(e)); } finally { setBusy(''); }
  }
  async function resolve(lock: ContactLock, ev: FormEvent) {
    ev.preventDefault(); setBusy(lock.id);
    try { await companyApi(`${base}/contact-locks/${lock.id}/resolve-duplicates`, send('POST', { confirm: true })); await load(); }
    catch (e) { onError(errorText(e)); } finally { setBusy(''); }
  }
  return <section className="panel company-panel" aria-labelledby="company-locks-title">
    <h3 id="company-locks-title">{t.title}</h3><p className="muted">{t.intro}</p>
    {!data.locks.length && <p className="muted">{t.none}</p>}
    {!!data.locks.length && !data.canRelease && <p className="muted"><small>{t.ownerOnly}</small></p>}
    <ul className="company-address-list">{data.locks.map(l => <li key={l.id}>
      <div>
        <strong>{l.formerName}</strong> · {t.summary(l.contacts, l.lists)}<br />
        <small>{l.status === 'RELEASED' ? t.released(l.releasedTo, formatDate(l.releasedAt!)) : t.lockedBy(formatDate(l.lockedAt), l.removedBy)}</small>
        {l.status === 'RELEASED' && !!l.keptContacts && !l.duplicatesResolvedAt && <><br /><small className="muted">{t.kept(l.keptContacts)}</small></>}
        {!!l.duplicatesResolvedAt && <><br /><small className="muted">{t.resolved(l.resolvedContacts ?? 0, l.mergedContacts ?? 0, formatDate(l.duplicatesResolvedAt))}</small></>}
      </div>
      {l.canResolve && <form className="form-stack" onSubmit={e => resolve(l, e)}>
        <p className="muted"><small>{t.resolveHelp(l.releasedTo)}</small></p>
        <Check id={'lock-resolve-' + l.id} label={t.resolveConfirm} checked={!!sure['r' + l.id]} onChange={v => setSure({ ...sure, ['r' + l.id]: v })} />
        <div className="company-actions"><button className="button button-secondary" disabled={!!busy || !sure['r' + l.id]}>{t.resolve}</button></div>
      </form>}
      {l.status === 'LOCKED' && data.canRelease && (receivers.length ? <form className="form-stack" onSubmit={e => release(l, e)}>
        <div className="company-field"><label htmlFor={'lock-to-' + l.id}>{t.releaseTo(l.formerName)}</label><select id={'lock-to-' + l.id} value={choice[l.id] || receivers[0].userId} onChange={e => setChoice({ ...choice, [l.id]: e.target.value })}>{receivers.map(x => <option key={x.userId} value={x.userId}>{x.name} ({x.email})</option>)}</select></div>
        <Check id={'lock-sure-' + l.id} label={t.confirm} checked={!!sure[l.id]} onChange={v => setSure({ ...sure, [l.id]: v })} />
        <div className="company-actions"><button className="button button-primary" disabled={!!busy || !sure[l.id]}>{t.release}</button></div>
      </form> : <p className="muted"><small>{t.nobody}</small></p>)}
    </li>)}</ul>
  </section>;
}

function RemovePerson({ person, people, base, onClose, onRemoved }: { person: Person; people: Person[]; base: string; onClose: () => void; onRemoved: (lockedContacts: number) => void }) {
  const t = copy.remove;
  // D-C6-D: only the owner, admins and campaign managers can take over (the server checks this too).
  const heirs = people.filter(x => x.userId !== person.userId && x.status === 'ACTIVE' && ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER'].includes(x.role));
  const [impact, setImpact] = useState<RemovalImpact | null>(null);
  useEffect(() => { companyApi<RemovalImpact>(`${base}/employees/${person.userId}/removal-impact`).then(setImpact, () => setImpact(null)); }, [base, person.userId]);
  const [reassignTo, setReassignTo] = useState(heirs.find(x => x.isMe)?.userId || heirs[0]?.userId || '');
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try { const r = await companyApi<{ contactsLocked?: number }>(`${base}/employees/${person.userId}/remove`, send('POST', { confirm: true, reassignTo })); onRemoved(r.contactsLocked ?? 0); }
    catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  return <Dialog onClose={onClose} label="company-remove-title">
    <h2 id="company-remove-title">{t.title(person.name)}</h2>
    <p>{t.body}</p>
    <p>{t.contactsRule}</p>
    {impact && <p className="company-impact" role="status">{impact.contactsShared ? t.impactShared(impact.contacts, impact.lists) : t.impactLocked(impact.contacts, impact.lists)}{!!impact.othersCampaignsOnSharedLists && ' ' + t.impactOthers(impact.othersCampaignsOnSharedLists)}</p>}
    <form className="form-stack" onSubmit={submit}>
      <div className="company-field"><label htmlFor="remove-heir">{t.moveTo}</label><select id="remove-heir" value={reassignTo} onChange={e => setReassignTo(e.target.value)}>{heirs.map(x => <option key={x.userId} value={x.userId}>{x.name} ({x.email})</option>)}</select></div>
      <Check id="remove-sure" label={t.confirm} checked={sure} onChange={setSure} />
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="company-actions"><button type="button" className="button button-secondary" onClick={onClose}>{copy.cancel}</button><button className="button button-danger" disabled={busy || !sure || !reassignTo}>{t.action}</button></div>
    </form>
  </Dialog>;
}

export function PolicyView({ companyId, editable }: { companyId: string; editable: boolean }) {
  const t = copy.policy;
  const [data, setData] = useState<{ policy: Policy; access: { dailySendLimit: number | null; monthlySendLimit: number | null } } | null>(null);
  const [form, setForm] = useState<Record<string, string | boolean>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error?: string; ok?: string }>({});
  const base = `/company/${companyId}/policy`;
  const load = useCallback(async () => {
    try {
      const r = await companyApi<NonNullable<typeof data>>(base); setData(r);
      const x = r.policy; setForm({ defaultCanSend: x.defaultCanSend, defaultRequiresApproval: x.defaultRequiresApproval, defaultCanSchedule: x.defaultCanSchedule, defaultCanImport: x.defaultCanImport, defaultDailyQuota: text(x.defaultDailyQuota), defaultMonthlyQuota: text(x.defaultMonthlyQuota), companyDailyLimit: text(x.companyDailyLimit), companyMonthlyLimit: text(x.companyMonthlyLimit), personContactLimit: text(x.personContactLimit) });
    } catch (e) { setMessage({ error: errorText(e) }); }
  }, [base]);
  useEffect(() => { load(); }, [load]);
  if (!data) return message.error ? <section className="panel company-panel" role="alert"><p>{message.error}</p><button className="button button-secondary" onClick={load}>{copy.retry}</button></section> : <div className="company-loading" role="status">{copy.loading}</div>;
  const set = (k: string) => (v: string | boolean) => setForm(f => ({ ...f, [k]: v }));
  async function save(e: FormEvent) {
    e.preventDefault(); setBusy(true); setMessage({});
    const n = (k: string) => numberOrNull(String(form[k]));
    try {
      await companyApi(base, send('PATCH', { defaultCanSend: form.defaultCanSend, defaultRequiresApproval: form.defaultRequiresApproval, defaultCanSchedule: form.defaultCanSchedule, defaultCanImport: form.defaultCanImport, defaultDailyQuota: n('defaultDailyQuota'), defaultMonthlyQuota: n('defaultMonthlyQuota'), companyDailyLimit: n('companyDailyLimit'), companyMonthlyLimit: n('companyMonthlyLimit'), personContactLimit: n('personContactLimit'), version: data!.policy.version }));
      setMessage({ ok: t.saved }); await load();
    } catch (err) { setMessage({ error: errorText(err) }); } finally { setBusy(false); }
  }
  const pt = copy.permissions;
  return <section className="panel company-panel" aria-labelledby="company-policy-title">
    <h3 id="company-policy-title">{t.title}</h3><p className="muted">{editable ? t.intro : t.readOnly}</p>
    <form className="form-stack" onSubmit={save}>
      <fieldset className="company-checks" disabled={!editable}><legend>{t.limitsTitle}</legend><small className="muted">{t.limitsHelp}</small>
        <div className="company-two">
          <NumberField id="pol-cdaily" label={t.companyDaily} help={data.access.dailySendLimit ? t.accessLimit(data.access.dailySendLimit) : t.noAccessLimit} value={String(form.companyDailyLimit ?? '')} onChange={set('companyDailyLimit')} />
          <NumberField id="pol-cmonthly" label={t.companyMonthly} help={data.access.monthlySendLimit ? t.accessLimit(data.access.monthlySendLimit) : t.noAccessLimit} value={String(form.companyMonthlyLimit ?? '')} onChange={set('companyMonthlyLimit')} />
        </div>
      </fieldset>
      <fieldset className="company-checks" disabled={!editable}><legend>{t.defaultsTitle}</legend><small className="muted">{t.defaultsHelp}</small>
        <Check id="pol-send" label={pt.canSend} help={pt.canSendHelp} checked={!!form.defaultCanSend} onChange={set('defaultCanSend')} />
        <Check id="pol-approval" label={pt.requiresApproval} help={pt.requiresApprovalHelp} checked={!!form.defaultRequiresApproval} onChange={set('defaultRequiresApproval')} />
        <Check id="pol-schedule" label={pt.canSchedule} checked={!!form.defaultCanSchedule} onChange={set('defaultCanSchedule')} />
        <Check id="pol-import" label={pt.canImport} checked={!!form.defaultCanImport} onChange={set('defaultCanImport')} />
        <div className="company-two">
          <NumberField id="pol-daily" label={t.defaultDaily} help={pt.quotaHelp} value={String(form.defaultDailyQuota ?? '')} onChange={set('defaultDailyQuota')} />
          <NumberField id="pol-monthly" label={t.defaultMonthly} value={String(form.defaultMonthlyQuota ?? '')} onChange={set('defaultMonthlyQuota')} />
        </div>
      </fieldset>
      <fieldset className="company-checks" disabled={!editable}><legend>{t.contactsTitle}</legend>
        <NumberField id="pol-contacts" label={t.contactLimit} help={t.contactLimitHelp} value={String(form.personContactLimit ?? '')} onChange={set('personContactLimit')} />
      </fieldset>
      {message.error && <p className="form-error" role="alert">{message.error}</p>}
      {message.ok && <p className="form-success" role="status">{message.ok}</p>}
      {editable && <div className="company-actions"><button className="button button-primary" disabled={busy}>{busy ? copy.saving : t.save}</button></div>}
    </form>
  </section>;
}

export function ActivityView({ companyId }: { companyId: string }) {
  const t = copy.activity;
  const [items, setItems] = useState<{ id: string; at: string; text: string }[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => { try { setItems((await companyApi<{ items: { id: string; at: string; text: string }[] }>(`/company/${companyId}/activity`)).items); } catch (e) { setError(errorText(e)); } }, [companyId]);
  useEffect(() => { load(); }, [load]);
  if (!items) return error ? <section className="panel company-panel" role="alert"><p>{error}</p><button className="button button-secondary" onClick={load}>{copy.retry}</button></section> : <div className="company-loading" role="status">{copy.loading}</div>;
  return <section className="panel company-panel" aria-labelledby="company-activity-title">
    <h3 id="company-activity-title">{t.title}</h3><p className="muted">{t.intro}</p>
    {!items.length ? <p>{t.empty}</p> : <ol className="company-activity">{items.map(i => <li key={i.id}><span>{i.text}</span><time dateTime={i.at}>{new Date(i.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time></li>)}</ol>}
  </section>;
}

export function JoinCompany({ onJoined }: { onJoined: (companyId: string) => void }) {
  const t = copy.join;
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try {
      const result = await companyApi<{ workspaceId: string; kind: string }>('/invitations/accept', send('POST', { token: code.trim() }));
      setCode(''); onJoined(result.workspaceId);
    } catch (err) { setError(err instanceof CompanyApiError && [400, 404, 409].includes(err.status) ? t.failed : errorText(err)); } finally { setBusy(false); }
  }
  return <section className="panel company-panel company-join" aria-labelledby="company-join-title">
    <h3 id="company-join-title">{t.title}</h3><p className="muted">{t.intro}</p>
    <form className="company-inline" onSubmit={submit}>
      <label htmlFor="join-code" className="sr-only">{t.code}</label>
      <input id="join-code" required maxLength={128} autoComplete="off" placeholder={t.code} value={code} onChange={e => setCode(e.target.value)} />
      <button className="button button-secondary" disabled={busy || !code.trim()}>{busy ? t.joining : t.action}</button>
    </form>
    {error && <p className="form-error" role="alert">{error}</p>}
  </section>;
}
