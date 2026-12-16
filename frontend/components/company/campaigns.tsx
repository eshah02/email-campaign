'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Icon } from '../ui/primitives';
import { companyApi, errorText, send } from './company-api';
import { ViewPlans } from '../billing/subscription-prompt';
import { copy } from './copy';

type Person = { userId: string; name: string };
type Rights = { canEdit: boolean; canManage: boolean; canDelete?: boolean; canChooseAudience?: boolean; canChangeSender?: boolean; canRequestApproval?: boolean; canApprove: boolean; canSend: boolean; canSchedule: boolean; needsAdminApproval: boolean };
type Row = { id: string; name: string; subject: string; status: string; statusText: string; visibility: 'PRIVATE' | 'COMPANY'; owner: Person | null; mine: boolean; updatedAt: string; canEdit: boolean };
type Approval = { status: string; requestedBy: Person | null; reviewedBy: Person | null; comments: string; createdAt: string };
type Detail = { id: string; name: string; subject: string; senderName: string; senderAddressId: string | null; segmentId: string | null; notice?: string | null; listBlocked?: boolean; sendingPaused?: boolean; schedule?: { armed: boolean; overdue: boolean } | null; status: string; statusText: string; version: number; scheduledAt: string | null; visibility: 'PRIVATE' | 'COMPANY'; owner: Person | null; mine: boolean; heading: string; message: string; collaborators: Person[]; approvals: Approval[]; rights: Rights };
type Options = { addresses: { id: string; email: string; displayName: string; mine: boolean }[]; lists: { id: string; name: string; mine?: boolean; visibility?: string; ownerName?: string | null }[]; people: Person[] };
type Inbox = { items: { campaignId: string; name: string; subject: string; owner: Person | null; requestedBy: Person | null; requestedAt: string }[] };
type List = { id: string; name: string; description: string; visibility: 'PRIVATE' | 'COMPANY'; kind: 'MANUAL' | 'ALL'; canReceive: number; owner: Person | null; mine: boolean; canManage: boolean; canShare: boolean; canUnshare?: boolean; canAddContacts: boolean };

type Preview = { subject: string; preheader: string; senderName: string; senderEmail: string; html: string; plainText: string; personalFields: string[] };
const c = copy.campaigns, e = copy.editor;
const formatDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
const badge = (s: string) => ['APPROVED', 'COMPLETED', 'SCHEDULED', 'SENDING', 'READY_TO_SEND'].includes(s) ? 'badge-subscribed' : ['CANCELLED', 'FAILED', 'CHANGES_REQUESTED'].includes(s) ? 'badge-unsubscribed' : 'badge-pending';

function Flash({ notice, error, onClose }: { notice: string; error: string; onClose: () => void }) {
  if (!notice && !error) return null;
  return <div className={`flash-message ${error ? 'flash-error' : 'flash-success'}`} role={error ? 'alert' : 'status'}>{error || notice}<button aria-label={copy.close} onClick={onClose}><Icon name="close" /></button></div>;
}

export function CampaignsView({ companyId, isAdmin, canUsePlan, canCreate = true, onViewPlans }: { companyId: string; isAdmin: boolean; canUsePlan: boolean; canCreate?: boolean; onViewPlans?: (() => void) | null }) {
  const [filter, setFilter] = useState<'all' | 'mine' | 'waiting'>('all');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [inbox, setInbox] = useState<Inbox['items']>([]);
  const [open, setOpen] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const base = `/company/${companyId}`;
  const load = useCallback(async () => {
    try {
      const [list, approvals] = await Promise.all([companyApi<{ campaigns: Row[] }>(`${base}/campaigns${filter === 'all' ? '' : `?filter=${filter}`}`), isAdmin ? companyApi<Inbox>(`${base}/approvals`) : Promise.resolve({ items: [] })]);
      setRows(list.campaigns); setInbox(approvals.items);
    } catch (err) { setError(errorText(err)); }
  }, [base, filter, isAdmin]);
  useEffect(() => { load(); }, [load]);
  async function create(ev: FormEvent) {
    ev.preventDefault(); setBusy(true); setError('');
    try { const d = await companyApi<Detail>(`${base}/campaigns`, send('POST', name.trim() ? { name: name.trim() } : {})); setName(''); setOpen(d.id); }
    catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  if (open) return <CampaignEditor onViewPlans={onViewPlans} base={base} id={open} onBack={() => { setOpen(''); load(); }} onDeleted={() => { setOpen(''); setError(''); load(); }} />;
  if (!rows) return error ? <section className="panel company-panel" role="alert"><p>{error}</p><button className="button button-secondary" onClick={load}>{copy.retry}</button></section> : <div className="company-loading" role="status">{copy.loading}</div>;
  return <div className="company-module">
    <Flash notice="" error={error} onClose={() => setError('')} />
    {isAdmin && <section className="panel company-panel" aria-labelledby="company-inbox-title">
      <h3 id="company-inbox-title">{c.approvalsTitle}</h3>
      {!inbox.length ? <p className="muted">{c.approvalsEmpty}</p> : <ul className="company-address-list">{inbox.map(i => <li key={i.campaignId}>
        <div><strong>{i.name}</strong><br /><small>{i.requestedBy ? c.requestedBy(i.requestedBy.name, formatDate(i.requestedAt)) : ''}</small></div>
        <div className="company-actions"><button className="button button-primary" aria-label={c.openNamed(i.name)} onClick={() => setOpen(i.campaignId)}>{c.open}</button></div>
      </li>)}</ul>}
    </section>}
    <section className="panel company-panel" aria-labelledby="company-campaigns-title">
      <h3 id="company-campaigns-title">{c.title}</h3><p className="muted">{isAdmin ? c.adminIntro : c.intro}</p>
      <div className="company-filters" role="group" aria-label={c.title}>{(['all', 'mine', 'waiting'] as const).map(f => <button key={f} className={`button ${filter === f ? 'button-secondary' : 'button-ghost'}`} aria-pressed={filter === f} onClick={() => setFilter(f)}>{c[f]}</button>)}</div>
      {!rows.length && <p>{c.empty}</p>}
      <ul className="company-address-list">{rows.map(r => <li key={r.id}>
        <div><strong>{r.name}</strong> <span className={`badge ${badge(r.status)}`}>{r.statusText}</span><br /><small>{r.subject || '—'} · {r.owner ? c.ownedBy(r.owner.name) : ''} · {r.visibility === 'PRIVATE' ? c.private : c.company}</small></div>
        <div className="company-actions"><button className="button button-secondary" aria-label={c.openNamed(r.name)} onClick={() => setOpen(r.id)}>{c.open}</button></div>
      </li>)}</ul>
      {!canCreate && <p className="company-hint" role="note">{c.readOnlyRole}</p>}
      {canUsePlan && canCreate && <form className="company-inline" onSubmit={create}>
        <label htmlFor="new-campaign" className="sr-only">{c.nameNew}</label>
        <input id="new-campaign" maxLength={200} placeholder={c.nameNew} value={name} onChange={ev => setName(ev.target.value)} />
        <button className="button button-primary" disabled={busy}><Icon name="plus" />{busy ? c.creating : c.create}</button>
      </form>}
    </section>
  </div>;
}

function CampaignEditor({ base, id, onBack, onDeleted, onViewPlans }: { base: string; id: string; onBack: () => void; onDeleted: () => void; onViewPlans?: (() => void) | null }) {
  const [d, setD] = useState<Detail | null>(null);
  const [opts, setOpts] = useState<Options | null>(null);
  const [form, setForm] = useState({ name: '', subject: '', heading: '', message: '', senderAddressId: '', segmentId: '' });
  const [when, setWhen] = useState('');
  const [person, setPerson] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [errCode, setErrCode] = useState<string | undefined>();
  const fail = (err: unknown) => { setError(errorText(err)); setErrCode((err as { code?: string })?.code); };
  const [notice, setNotice] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState('');
  const url = `${base}/campaigns/${id}`;
  // A saved change makes an open preview out of date, so it is closed and can be shown again.
  const fill = (x: Detail) => { setD(x); setPreview(null); setForm({ name: x.name, subject: x.subject, heading: x.heading, message: x.message, senderAddressId: x.senderAddressId || '', segmentId: x.segmentId || '' }); };
  const load = useCallback(async () => { try { const [x, o] = await Promise.all([companyApi<Detail>(url), companyApi<Options>(`${base}/campaign-options`)]); fill(x); setOpts(o); } catch (err) { fail(err); } }, [url, base]);
  useEffect(() => { load(); }, [load]);
  if (!d || !opts) return error ? <section className="panel company-panel" role="alert"><p>{error}</p><button className="button button-secondary" onClick={onBack}>{c.back}</button></section> : <div className="company-loading" role="status">{copy.loading}</div>;
  const r = d.rights, set = (k: keyof typeof form) => (ev: { target: { value: string } }) => setForm(f => ({ ...f, [k]: ev.target.value }));
  async function showPreview() {
    setBusy('preview'); setPreviewError('');
    try { setPreview(await companyApi<Preview>(`${url}/preview`)); } catch (err) { setPreviewError(errorText(err)); } finally { setBusy(''); }
  }
  async function run(key: string, fn: () => Promise<Detail>, done: string) {
    setBusy(key); setError(''); setNotice('');
    try { fill(await fn()); setNotice(done); } catch (err) { fail(err); } finally { setBusy(''); }
  }
  const save = (ev: FormEvent) => { ev.preventDefault(); run('save', () => companyApi<Detail>(url, send('PATCH', { ...form, senderAddressId: form.senderAddressId || null, segmentId: form.segmentId || null, version: d.version })), e.saved); };
  const act = (action: string, extra: Record<string, unknown> = {}, confirmText?: string, doneText?: string) => { if (confirmText && !window.confirm(confirmText)) return; run(action, () => companyApi<Detail>(`${url}/${action}`, send('POST', { version: d.version, ...extra })), doneText ?? e.done[extra.scheduled === true ? 'send_scheduled' : action]); };
  // D-C3: the Owner, admins and Campaign Managers who need no approval get their own campaign ready in one step.
  const selfApproves = d.mine && r.canApprove && !r.needsAdminApproval;
  async function remove() {
    if (!d || !window.confirm(e.deleteConfirm(d.name))) return;
    setBusy('delete'); setError(''); setNotice('');
    try { await companyApi(`${url}/delete`, send('POST', { version: d.version })); onDeleted(); } catch (err) { fail(err); } finally { setBusy(''); }
  }
  const sendBack = () => { const comments = window.prompt(e.sendBackPrompt); if (comments?.trim()) act('reject', { comments: comments.trim() }); };
  async function schedule() {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    setBusy('schedule'); setError(''); setNotice('');
    try {
      const s = await companyApi<Detail>(`${url}/schedule`, send('POST', { version: d!.version, localDateTime: when, timezone: zone }));
      // While sending is paused the saved schedule cannot be confirmed yet; say so instead of failing.
      if (s.sendingPaused) { fill(s); setNotice(e.scheduledWhilePaused); }
      else { fill(await companyApi<Detail>(`${url}/send`, send('POST', { version: s.version, scheduled: true }))); setNotice(e.done.schedule); }
    }
    catch (err) { fail(err); await load(); } finally { setBusy(''); }
  }
  const editable = r.canEdit && ['DRAFT', 'CHANGES_REQUESTED', 'IN_REVIEW', 'APPROVED'].includes(d.status);
  const waiting = d.status === 'IN_REVIEW' || d.status === 'PENDING_APPROVAL';
  const dirty = editable && (Object.keys(form) as (keyof typeof form)[]).some(k => (form[k] || '') !== ((d as Record<string, unknown>)[k] || ''));
  const locked = !!busy || dirty;
  // R-14: someone else's private list can be sent only by its owner unless the owner shares their contacts.
  const blocked = locked || !!d.listBlocked;
  const zone = typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : '';
  return <div className="company-module">
    <button className="button button-ghost company-back" onClick={onBack}>← {c.back}</button>
    <Flash notice={notice} error={error} onClose={() => { setError(''); setNotice(''); }} />
    {error && <ViewPlans code={errCode} extra={['COMPANY_PLAN_REQUIRED']} onViewPlans={onViewPlans} />}
    <section className="panel company-panel" aria-labelledby="company-editor-title">
      <h3 id="company-editor-title">{d.name}</h3>
      <p className="muted">{e.status}: <span className={`badge ${badge(d.status)}`}>{d.statusText}</span>{d.owner ? <> · {c.ownedBy(d.owner.name)}</> : null}</p>
      {d.notice ? <p className="form-error" role="status">{d.notice}</p> : null}
      {!r.canEdit && <p className="company-hint" role="note">{e.readOnly}</p>}
      {r.canEdit && !r.canSend && <p className="company-hint" role="note">{r.canRequestApproval === false ? e.editorNote : e.noSendPermission}</p>}
      {r.canEdit && r.canSend && r.needsAdminApproval && <p className="muted"><small>{e.needsApproval}</small></p>}
      {r.canEdit && r.canApprove && !r.needsAdminApproval && d.mine && <p className="muted"><small>{e.selfApprove}</small></p>}
      <form className="form-stack" onSubmit={save}>
        <fieldset className="company-checks" disabled={!editable}><legend>{e.details}</legend>
          <div className="company-field"><label htmlFor="ce-name">{e.name}</label><input id="ce-name" required maxLength={200} value={form.name} onChange={set('name')} /></div>
          <div className="company-field"><label htmlFor="ce-subject">{e.subject}</label><input id="ce-subject" maxLength={300} value={form.subject} onChange={set('subject')} aria-describedby="ce-subject-help" /><small id="ce-subject-help">{e.subjectHelp}</small></div>
          <div className="company-field"><label htmlFor="ce-heading">{e.heading}</label><input id="ce-heading" maxLength={200} value={form.heading} onChange={set('heading')} /></div>
          <div className="company-field"><label htmlFor="ce-message">{e.message}</label><textarea id="ce-message" rows={8} maxLength={20000} value={form.message} onChange={set('message')} aria-describedby="ce-message-help" /><small id="ce-message-help">{e.messageHelp}</small></div>
          {r.canChooseAudience !== false ? <div className="company-two">
            <div className="company-field"><label htmlFor="ce-sender">{e.sender}</label>{opts.addresses.length ? <select id="ce-sender" value={form.senderAddressId} onChange={set('senderAddressId')} disabled={r.canChangeSender === false} aria-describedby="ce-sender-help"><option value="">{e.chooseSender}</option>{opts.addresses.map(a => <option key={a.id} value={a.id}>{a.displayName} &lt;{a.email}&gt;</option>)}</select> : <p className="muted" id="ce-sender">{e.noSenders}</p>}<small id="ce-sender-help">{r.canChangeSender === false ? e.senderOwnerOnly : e.senderHelp}</small></div>
            <div className="company-field"><label htmlFor="ce-list">{e.list}</label>{opts.lists.length || form.segmentId ? <select id="ce-list" value={form.segmentId} onChange={set('segmentId')}><option value="">{e.chooseList}</option>{form.segmentId && !opts.lists.some(l => l.id === form.segmentId) ? <option value={form.segmentId}>{e.currentList}</option> : null}{opts.lists.map(l => <option key={l.id} value={l.id}>{l.mine === false && l.ownerName ? e.sharedBy(l.name, l.ownerName) : l.name}</option>)}</select> : <p className="muted" id="ce-list">{e.noLists}</p>}</div>
          </div> : <p className="company-hint" role="note">{e.editorAudience}</p>}
        </fieldset>
        {editable && <div className="company-actions"><button className="button button-primary" disabled={!!busy}>{busy === 'save' ? copy.saving : e.save}</button></div>}
      </form>
    </section>

    <section className="panel company-panel" aria-labelledby="company-preview-title">
      <h3 id="company-preview-title">{e.previewTitle}</h3><p className="muted">{e.previewIntro}</p>
      {dirty && <p className="company-hint" role="note">{e.previewUnsaved}</p>}
      {previewError && <p className="form-error" role="alert">{previewError}</p>}
      <div className="company-actions"><button className="button button-secondary" disabled={!!busy} onClick={showPreview}>{busy === 'preview' ? copy.loading : preview ? e.previewRefresh : e.previewShow}</button></div>
      {preview && <div className="company-preview">
        <dl className="company-preview-meta">
          <dt>{e.previewFrom}</dt><dd>{preview.senderEmail ? `${preview.senderName} <${preview.senderEmail}>` : e.previewNoSender}</dd>
          <dt>{e.previewSubject}</dt><dd>{preview.subject || e.previewNoSubject}</dd>
        </dl>
        {preview.personalFields.length > 0 && <p className="company-hint" role="note">{e.previewPersonal}</p>}
        {/* Sandboxed with no permissions: no scripts, forms or navigation from the email's HTML. */}
        <iframe title={e.previewFrameTitle} sandbox="" srcDoc={preview.html} className="company-preview-frame" />
      </div>}
    </section>

    <section className="panel company-panel company-campaign-actions" aria-label={e.status}>
      {dirty && <p className="company-hint" role="note">{e.unsavedFirst}</p>}
      {d.listBlocked && <p className="company-hint" role="note">{e.privateListBlocked}</p>}
      <div className="company-actions">
        {r.canEdit && r.canRequestApproval !== false && ['DRAFT', 'CHANGES_REQUESTED'].includes(d.status) && <button className="button button-primary" disabled={locked} onClick={() => act('request-approval', {}, undefined, selfApproves ? e.done.ready : undefined)}>{selfApproves ? e.getReady : e.askApproval}</button>}
        {waiting && r.canApprove && <button className="button button-primary" disabled={locked} onClick={() => act('approve')}>{e.approve}</button>}
        {waiting && r.canManage && !d.mine && <button className="button button-secondary" disabled={locked} onClick={sendBack}>{e.sendBack}</button>}
        {d.status === 'APPROVED' && r.canSend && <button className="button button-primary" disabled={blocked} onClick={() => act('send', {}, e.sendConfirm)}>{e.sendNow}</button>}
        {d.status === 'SCHEDULED' && r.canSchedule && d.schedule && !d.schedule.armed && !d.schedule.overdue && !d.sendingPaused && <button className="button button-primary" disabled={blocked} onClick={() => act('send', { scheduled: true })}>{e.confirmSchedule}</button>}
        {d.status === 'SCHEDULED' && r.canSchedule && <button className="button button-secondary" disabled={!!busy} onClick={() => act('unschedule')}>{e.unschedule}</button>}
        {['SENDING', 'READY_TO_SEND'].includes(d.status) && r.canEdit && r.canRequestApproval !== false && <button className="button button-secondary" disabled={!!busy} onClick={() => act('pause')}>{e.pause}</button>}
        {d.status === 'PAUSED' && r.canSend && <button className="button button-secondary" disabled={!!busy} onClick={() => act('resume')}>{e.resume}</button>}
        {r.canEdit && r.canRequestApproval !== false && !['CANCELLED', 'COMPLETED'].includes(d.status) && <button className="button button-ghost" disabled={!!busy} onClick={() => act('cancel', {}, e.cancelConfirm)}>{e.cancel}</button>}
        {r.canDelete && ['DRAFT', 'CHANGES_REQUESTED', 'CANCELLED'].includes(d.status) && <button className="button button-danger" disabled={!!busy} onClick={remove}>{busy === 'delete' ? copy.saving : e.delete}</button>}
      </div>
      {r.canEdit && r.canRequestApproval !== false && ['DRAFT', 'CHANGES_REQUESTED'].includes(d.status) && <p className="muted"><small>{selfApproves ? e.getReadyHelp : e.askApprovalHelp}</small></p>}
      {d.status === 'SCHEDULED' && d.schedule && !d.schedule.armed && <p className="company-schedule-note" role="status">{d.schedule.overdue ? e.scheduleOverdue : d.sendingPaused ? e.scheduleWaitingPaused : e.scheduleNeedsConfirm}</p>}
      {d.status === 'APPROVED' && r.canSchedule && <div className="company-inline">
        <label htmlFor="ce-when">{e.scheduleAt}</label>
        <input id="ce-when" type="datetime-local" value={when} onChange={ev => setWhen(ev.target.value)} aria-describedby="ce-when-help" />
        <button className="button button-secondary" disabled={blocked || !when} onClick={schedule}>{e.schedule}</button>
        <small id="ce-when-help" className="muted">{e.scheduleHelp(zone)}</small>
      </div>}
    </section>

    {r.canManage && <section className="panel company-panel" aria-labelledby="company-sharing-title">
      <h3 id="company-sharing-title">{e.whoCanSee}</h3>
      <fieldset className="company-radios"><legend className="sr-only">{e.whoCanSee}</legend>
        {(['PRIVATE', 'COMPANY'] as const).map(v => <label key={v}><input type="radio" name="ce-visibility" checked={d.visibility === v} disabled={!!busy} onChange={() => run('visibility', () => companyApi<Detail>(`${url}/visibility`, send('POST', { visibility: v })), copy.saved)} /><span><strong>{v === 'PRIVATE' ? c.private : c.company}</strong></span></label>)}
      </fieldset>
      <h4>{e.collaborators}</h4>
      {!d.collaborators.length ? <p className="muted">{e.noCollaborators}</p> : <div className="company-people">{d.collaborators.map(p => <span key={p.userId} className="company-chip">{p.name}<button aria-label={e.removePerson(p.name)} disabled={!!busy} onClick={() => run('unassign', () => companyApi<Detail>(`${url}/collaborators/remove`, send('POST', { userId: p.userId })), copy.saved)}><Icon name="close" /></button></span>)}</div>}
      <div className="company-inline">
        <label htmlFor="ce-person" className="sr-only">{e.addCollaborator}</label>
        <select id="ce-person" value={person} onChange={ev => setPerson(ev.target.value)}><option value="">{e.addCollaborator}</option>{opts.people.filter(p => p.userId !== d.owner?.userId && !d.collaborators.some(x => x.userId === p.userId)).map(p => <option key={p.userId} value={p.userId}>{p.name}</option>)}</select>
        <button className="button button-secondary" disabled={!!busy || !person} onClick={() => { const userId = person; setPerson(''); run('assign', () => companyApi<Detail>(`${url}/collaborators`, send('POST', { userId })), copy.saved); }}>{e.add}</button>
      </div>
    </section>}

    {d.approvals.length > 0 && <section className="panel company-panel" aria-labelledby="company-history-title">
      <h3 id="company-history-title">{e.history}</h3>
      <ol className="company-activity">{d.approvals.map((a, i) => <li key={i}><span>{a.status === 'APPROVED' ? e.approvedBy(a.reviewedBy?.name || '') : a.status === 'REJECTED' ? e.changesBy(a.reviewedBy?.name || '') : a.status === 'INVALIDATED' ? e.invalidated : e.requested(a.requestedBy?.name || '')}{a.comments ? ` — “${a.comments}”` : ''}</span><time dateTime={a.createdAt}>{formatDate(a.createdAt)}</time></li>)}</ol>
    </section>}
  </div>;
}

export function ListsView({ companyId, canUsePlan, isAdmin, onOpenContacts }: { companyId: string; canUsePlan: boolean; isAdmin: boolean; onOpenContacts?: (listId: string) => void }) {
  const t = copy.lists;
  const [lists, setLists] = useState<List[] | null>(null);
  const [form, setForm] = useState<{ name: string; kind: 'MANUAL' | 'ALL' }>({ name: '', kind: 'MANUAL' });
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const base = `/company/${companyId}/lists`;
  const load = useCallback(async () => { try { setLists((await companyApi<{ lists: List[] }>(base)).lists); } catch (err) { setError(errorText(err)); } }, [base]);
  useEffect(() => { load(); }, [load]);
  async function run(key: string, fn: () => Promise<unknown>, done: string) { setBusy(key); setError(''); setNotice(''); try { await fn(); setNotice(done); await load(); } catch (err) { setError(errorText(err)); } finally { setBusy(''); } }
  if (!lists) return error ? <section className="panel company-panel" role="alert"><p>{error}</p><button className="button button-secondary" onClick={load}>{copy.retry}</button></section> : <div className="company-loading" role="status">{copy.loading}</div>;
  return <div className="company-module">
    <Flash notice={notice} error={error} onClose={() => { setError(''); setNotice(''); }} />
    <section className="panel company-panel" aria-labelledby="company-lists-title">
      <h3 id="company-lists-title">{t.title}</h3><p className="muted">{t.intro}</p>
      {!lists.length && <p>{t.empty}</p>}
      <ul className="company-address-list">{lists.map(l => <li key={l.id}>
        <div><strong>{l.name}</strong>{l.mine && <> <span className="badge badge-pending">{t.mineLabel}</span></>}<br />
          <small>{t.kindLabel(l.kind === 'MANUAL')} · {t.canReceive(l.canReceive ?? 0)} · {l.owner && !l.mine ? c.ownedBy(l.owner.name) + ' · ' : ''}{l.visibility === 'PRIVATE' ? c.private : c.company}</small></div>
        <div className="company-actions">
          {l.canAddContacts && onOpenContacts && <button className="button button-ghost" onClick={() => onOpenContacts(l.id)} aria-label={`${t.openContacts}: ${l.name}`}>{t.openContacts}</button>}
          {l.canShare && l.visibility === 'PRIVATE' && <button className="button button-ghost" disabled={!!busy} title={t.shareHelp} onClick={() => run(l.id, () => companyApi(`${base}/${l.id}/visibility`, send('POST', { visibility: 'COMPANY' })), copy.saved)} aria-label={`${t.shareCompany}: ${l.name}`}>{t.shareCompany}</button>}
          {isAdmin && l.canUnshare && l.visibility === 'COMPANY' && <button className="button button-ghost" disabled={!!busy} onClick={() => run(l.id, () => companyApi(`${base}/${l.id}/visibility`, send('POST', { visibility: 'PRIVATE' })), copy.saved)} aria-label={`${t.makePrivate}: ${l.name}`}>{t.makePrivate}</button>}
        </div>
      </li>)}</ul>
      <p className="muted"><small>{t.privateNote}</small></p>
    </section>
    {canUsePlan && <section className="panel company-panel" aria-labelledby="company-list-create">
      <h3 id="company-list-create">{t.createTitle}</h3>
      <form className="form-stack" onSubmit={ev => { ev.preventDefault(); run('create', () => companyApi(base, send('POST', { name: form.name.trim(), kind: form.kind })).then(() => setForm({ name: '', kind: 'MANUAL' })), t.created); }}>
        <div className="company-field"><label htmlFor="cl-name">{t.name}</label><input id="cl-name" required maxLength={100} value={form.name} onChange={ev => setForm(f => ({ ...f, name: ev.target.value }))} /></div>
        <fieldset className="company-radios"><legend>{t.kindLegend}</legend>
          {([['MANUAL', t.kindManual, t.kindManualHelp], ['ALL', t.kindAll, t.kindAllHelp]] as const).map(([k, label, help]) => <label key={k}><input type="radio" name="cl-kind" checked={form.kind === k} onChange={() => setForm(f => ({ ...f, kind: k }))} /><span><strong>{label}</strong><br /><small>{help}</small></span></label>)}
        </fieldset>
        <div className="company-actions"><button className="button button-primary" disabled={!!busy || !form.name.trim()}>{t.create}</button></div>
      </form>
    </section>}
  </div>;
}
