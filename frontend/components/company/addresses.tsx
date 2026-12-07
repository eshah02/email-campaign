'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Dialog } from '../ui/dialog';
import { Icon } from '../ui/primitives';
import { companyApi, errorText, send } from './company-api';
import { copy } from './copy';

type Person = { userId: string; name: string; email: string; role: string };
type Address = { id: string; email: string; displayName: string; replyTo: string; domain: string; kind: 'SHARED' | 'PERSONAL' | 'UNCLASSIFIED'; status: 'READY' | 'WAITING_FOR_CONFIRMATION' | 'NEEDS_CONFIRMATION' | 'OFF'; statusText: { title: string; detail: string }; owner: Person | null; usable: boolean; version?: number; assigned?: { grantId: string; userId: string; name: string }[]; waitingForMe?: boolean };
type AdminList = { addresses: Address[]; people: Person[]; connectedDomains: { id: string; domain: string }[]; hasPostalAddress: boolean; canCreate: boolean };

const a = copy.addresses;
const badge = (s: Address['status']) => s === 'READY' ? 'badge-subscribed' : s === 'OFF' ? 'badge-unsubscribed' : 'badge-pending';
const kindLabel = (x: Address) => x.kind === 'PERSONAL' ? a.personalLabel(x.owner?.name || '') : a.sharedLabel;

export function AddressesView({ companyId, isAdmin, canUsePlan }: { companyId: string; isAdmin: boolean; canUsePlan: boolean }) {
  const [list, setList] = useState<AdminList | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [giving, setGiving] = useState<Address | null>(null);
  const base = `/company/${companyId}/addresses`;
  const load = useCallback(async () => { try { setList(await companyApi<AdminList>(base)); } catch (e) { setError(errorText(e)); } }, [base]);
  useEffect(() => { load(); }, [load]);
  async function act(x: Address, action: string, body?: unknown, done?: string) {
    if (action === 'disable' && !window.confirm(a.turnOffConfirm)) return;
    setBusy(x.id + action); setError(''); setNotice('');
    try { await companyApi(`${base}/${x.id}/${action}`, send('POST', body)); if (done) setNotice(done); await load(); } catch (e) { setError(errorText(e)); } finally { setBusy(''); }
  }
  if (!list) return error ? <section className="panel company-panel" role="alert"><p>{error}</p><button className="button button-secondary" onClick={load}>{copy.retry}</button></section> : <div className="company-loading" role="status">{copy.loading}</div>;

  if (!isAdmin) return <section className="panel company-panel" aria-labelledby="company-my-addresses">
    <h3 id="company-my-addresses">{a.myTitle}</h3><p className="muted">{a.myIntro}</p>
    {!list.addresses.length && <p>{a.myEmpty}</p>}
    <ul className="company-address-list">{list.addresses.map(x => <li key={x.id}><div><strong>{x.displayName}</strong> &lt;{x.email}&gt;<br /><small>{kindLabel(x)}</small></div>
      {x.usable ? <span className="badge badge-subscribed">{a.ready}</span> : <p className="company-hint" role="note">{a.waitingForMe(x.email)}</p>}</li>)}</ul>
  </section>;

  return <div className="company-module">
    {(notice || error) && <div className={`flash-message ${error ? 'flash-error' : 'flash-success'}`} role={error ? 'alert' : 'status'}>{error || notice}<button aria-label={copy.close} onClick={() => { setError(''); setNotice(''); }}><Icon name="close" /></button></div>}
    <section className="panel company-panel" aria-labelledby="company-addresses-title">
      <h3 id="company-addresses-title">{a.title}</h3><p className="muted">{a.intro}</p>
      {!list.addresses.length && <p>{a.empty}</p>}
      <ul className="company-address-list">{list.addresses.map(x => <li key={x.id}>
        <div className="company-address-main">
          <div><strong>{x.displayName}</strong> &lt;{x.email}&gt; <span className={`badge ${badge(x.status)}`}>{x.statusText.title}</span><br /><small>{kindLabel(x)} · {x.statusText.detail}</small></div>
          <div className="company-people"><small className="muted">{a.peopleWithAccess}:</small> {x.assigned?.length ? x.assigned.map(p => <span key={p.userId} className="company-chip">{p.name}<button aria-label={a.remove(p.name)} disabled={!!busy} onClick={() => act(x, 'unassign', { userId: p.userId })}><Icon name="close" /></button></span>) : <small>{a.nobody}</small>}</div>
        </div>
        <div className="company-actions">
          {(x.status === 'NEEDS_CONFIRMATION' || x.status === 'WAITING_FOR_CONFIRMATION') && <button className="button button-secondary" disabled={!!busy || !canUsePlan} onClick={() => act(x, 'send-confirmation', undefined, a.confirmationSent(x.email))}>{busy === x.id + 'send-confirmation' ? a.sending : a.sendConfirmation}</button>}
          {x.status === 'READY' && <button className="button button-primary" disabled={!!busy || !canUsePlan} onClick={() => setGiving(x)}>{a.giveAccess}</button>}
          {x.status === 'OFF' ? <button className="button button-secondary" disabled={!!busy || !canUsePlan} onClick={() => act(x, 'enable')}>{a.turnOn}</button> : <button className="button button-ghost" disabled={!!busy} onClick={() => act(x, 'disable')}>{a.turnOff}</button>}
        </div>
      </li>)}</ul>
    </section>
    <CreateAddress list={list} base={base} canUsePlan={canUsePlan} onCreated={async () => { setNotice(a.created); await load(); }} />
    {giving && <GiveAccess address={giving} people={list.people} onClose={() => setGiving(null)} onGive={async userId => { await act(giving, 'assign', { userId }); setGiving(null); }} />}
  </div>;
}

function CreateAddress({ list, base, canUsePlan, onCreated }: { list: AdminList; base: string; canUsePlan: boolean; onCreated: () => void }) {
  const [form, setForm] = useState({ localPart: '', domainId: list.connectedDomains[0]?.id || '', displayName: '', replyTo: '', kind: 'SHARED', ownerUserId: '', sharedReason: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (!form.domainId && list.connectedDomains[0]) setForm(f => ({ ...f, domainId: list.connectedDomains[0].id })); }, [list.connectedDomains, form.domainId]);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm(f => ({ ...f, [k]: e.target.value }));
  const blocked = !canUsePlan ? a.locked : !list.connectedDomains.length ? a.noDomains : !list.hasPostalAddress ? a.noPostal : '';
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    const body: Record<string, string> = { localPart: form.localPart.trim(), domainId: form.domainId, kind: form.kind };
    if (form.displayName.trim()) body.displayName = form.displayName.trim();
    if (form.replyTo.trim()) body.replyTo = form.replyTo.trim();
    if (form.kind === 'PERSONAL') body.ownerUserId = form.ownerUserId; else body.sharedReason = form.sharedReason;
    try { await companyApi(base, send('POST', body)); setForm(f => ({ ...f, localPart: '', displayName: '', replyTo: '', sharedReason: '', ownerUserId: '' })); onCreated(); }
    catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  return <section className="panel company-panel" aria-labelledby="company-create-address">
    <h3 id="company-create-address">{a.createTitle}</h3>
    {blocked ? <p className="muted">{blocked}</p> : <form className="form-stack" onSubmit={submit}>
      <div className="company-address-field">
        <div className="company-field"><label htmlFor="ca-local">{a.localPart}</label><input id="ca-local" required maxLength={64} value={form.localPart} onChange={set('localPart')} aria-describedby="ca-local-help" /><small id="ca-local-help">{a.localHelp}</small></div>
        <span className="company-at" aria-hidden="true">@</span>
        <div className="company-field"><label htmlFor="ca-domain">{a.domain}</label><select id="ca-domain" value={form.domainId} onChange={set('domainId')}>{list.connectedDomains.map(d => <option key={d.id} value={d.id}>{d.domain}</option>)}</select></div>
      </div>
      <div className="company-field"><label htmlFor="ca-name">{a.displayName}</label><input id="ca-name" maxLength={100} value={form.displayName} onChange={set('displayName')} aria-describedby="ca-name-help" /><small id="ca-name-help">{a.displayHelp}</small></div>
      <div className="company-field"><label htmlFor="ca-reply">{a.replyTo}</label><input id="ca-reply" type="email" maxLength={254} value={form.replyTo} onChange={set('replyTo')} aria-describedby="ca-reply-help" /><small id="ca-reply-help">{a.replyHelp}</small></div>
      <fieldset className="company-radios"><legend>{a.kind}</legend>
        <label><input type="radio" name="ca-kind" value="SHARED" checked={form.kind === 'SHARED'} onChange={set('kind')} /><span><strong>{a.shared}</strong><small>{a.sharedHelp}</small></span></label>
        <label><input type="radio" name="ca-kind" value="PERSONAL" checked={form.kind === 'PERSONAL'} onChange={set('kind')} /><span><strong>{a.personal}</strong><small>{a.personalHelp}</small></span></label>
      </fieldset>
      {form.kind === 'PERSONAL'
        ? <div className="company-field"><label htmlFor="ca-owner">{a.owner}</label><select id="ca-owner" required value={form.ownerUserId} onChange={set('ownerUserId')}><option value="">{a.choosePerson}</option>{list.people.map(p => <option key={p.userId} value={p.userId}>{p.name} ({p.email})</option>)}</select></div>
        : <div className="company-field"><label htmlFor="ca-reason">{a.reason}</label><input id="ca-reason" required minLength={10} maxLength={500} value={form.sharedReason} onChange={set('sharedReason')} aria-describedby="ca-reason-help" /><small id="ca-reason-help">{a.reasonHelp}</small></div>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="company-actions"><button className="button button-primary" disabled={busy || !form.localPart.trim()}>{busy ? a.creating : a.create}</button></div>
    </form>}
  </section>;
}

function GiveAccess({ address, people, onClose, onGive }: { address: Address; people: Person[]; onClose: () => void; onGive: (userId: string) => Promise<void> }) {
  const options = address.kind === 'PERSONAL' ? people.filter(p => p.userId === address.owner?.userId) : people.filter(p => !address.assigned?.some(x => x.userId === p.userId));
  const [userId, setUserId] = useState(options[0]?.userId || '');
  const [busy, setBusy] = useState(false);
  return <Dialog onClose={onClose} label="company-give-title">
    <h2 id="company-give-title">{a.giveTitle(address.email)}</h2>
    {address.kind === 'PERSONAL' && <p className="muted">{a.personalOnly}</p>}
    <form className="form-stack" onSubmit={async e => { e.preventDefault(); setBusy(true); try { await onGive(userId); } finally { setBusy(false); } }}>
      <div className="company-field"><label htmlFor="give-person">{a.givePerson}</label><select id="give-person" value={userId} onChange={e => setUserId(e.target.value)}>{options.map(p => <option key={p.userId} value={p.userId}>{p.name} ({p.email})</option>)}</select></div>
      <div className="company-actions"><button type="button" className="button button-secondary" onClick={onClose}>{copy.cancel}</button><button className="button button-primary" disabled={busy || !userId}>{a.giveConfirm}</button></div>
    </form>
  </Dialog>;
}
