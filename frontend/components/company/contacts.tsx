'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Icon } from '../ui/primitives';
import { companyApi, errorText, send } from './company-api';
import { copy } from './copy';

// Company contacts: every member's contacts are private to them. Admins can also look at everyone's
// contacts (read-only). The do-not-email list applies to the whole company.
type Person = { userId: string; name: string };
type Contact = { id: string; email: string; firstName: string; lastName: string; status: string; statusText: string; canReceive: boolean; lists: { id: string; name: string }[]; owner: Person; mine: boolean; addedAt: string };
type Page = { contacts: Contact[]; total: number; page: number; pageSize: number; viewing: string; myContacts: number; contactLimit: number; canAdd: boolean; people: (Person & { contacts: number })[]; sharing?: { shared: boolean; since: string | null } };
type List = { id: string; name: string; kind: 'MANUAL' | 'ALL'; mine: boolean };
type Preview = { filename: string; headers: string[]; total: number; sample: string[][]; mapping: { email?: string; firstName?: string; lastName?: string } };
type ImportResult = { added: number; alreadyThere: number; doNotEmail: number; invalid: number; repeated: number; total: number; problems: { row: number; email?: string; problem: string }[]; moreProblems: number };
type Dne = { total: number; byReason?: Record<string, number>; canView: boolean; entries: { email: string; reasonText: string; canRemove: boolean; addedAt: string }[]; matching?: number };

const t = copy.contacts;
const formatDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const MAX_FILE = 5 * 1024 * 1024;

function Flash({ notice, error, onClose }: { notice: string; error: string; onClose: () => void }) {
  if (!notice && !error) return null;
  return <div className={`flash-message ${error ? 'flash-error' : 'flash-success'}`} role={error ? 'alert' : 'status'}>{error || notice}<button aria-label={copy.close} onClick={onClose}><Icon name="close" /></button></div>;
}

function readBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(new Error(t.fileTooLarge));
    r.readAsDataURL(file);
  });
}

function Consent({ id, one, checked, source, onChecked, onSource }: { id: string; one?: boolean; checked: boolean; source: string; onChecked: (v: boolean) => void; onSource: (v: string) => void }) {
  return <fieldset className="company-checks"><legend>{t.consentLegend}</legend>
    <label className="company-check"><input id={id + '-ok'} type="checkbox" checked={checked} onChange={e => onChecked(e.target.checked)} /><span>{one ? t.consentConfirmOne : t.consentConfirm}</span></label>
    <div className="company-field"><label htmlFor={id + '-source'}>{t.consentSource}</label><input id={id + '-source'} maxLength={200} value={source} onChange={e => onSource(e.target.value)} aria-describedby={id + '-source-help'} /><small id={id + '-source-help'}>{t.consentSourceHelp}</small></div>
  </fieldset>;
}

export function ContactsView({ companyId, isAdmin, canUsePlan, initialList = '' }: { companyId: string; isAdmin: boolean; canUsePlan: boolean; initialList?: string }) {
  const base = `/company/${companyId}`;
  const [data, setData] = useState<Page | null>(null);
  const [lists, setLists] = useState<List[]>([]);
  const [owner, setOwner] = useState('');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [listFilter, setListFilter] = useState(initialList);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<Contact | null>(null);
  const myLists = lists.filter(l => l.mine && l.kind === 'MANUAL');

  const load = useCallback(async () => {
    const q = new URLSearchParams();
    if (owner) q.set('owner', owner);
    if (search) q.set('q', search);
    if (listFilter) q.set('list', listFilter);
    if (page > 1) q.set('page', String(page));
    try {
      const [p, l] = await Promise.all([companyApi<Page>(`${base}/contacts${q.toString() ? '?' + q : ''}`), companyApi<{ lists: List[] }>(`${base}/lists`)]);
      if (!p.contacts.length && page > 1 && p.total > 0) { setPage(Math.max(1, Math.ceil(p.total / p.pageSize))); return; }
      setData(p); setLists(l.lists); setSelected([]);
    } catch (err) { setError(errorText(err)); }
  }, [base, owner, search, listFilter, page]);
  useEffect(() => { load(); }, [load]);

  async function run(key: string, fn: () => Promise<any>, done: (r: any) => string) {
    setBusy(key); setError(''); setNotice('');
    try { const r = await fn(); setNotice(done(r)); await load(); return r; } catch (err) { setError(errorText(err)); } finally { setBusy(''); }
  }

  if (!data) return error ? <section className="panel company-panel" role="alert"><p>{error}</p><button className="button button-secondary" onClick={load}>{copy.retry}</button></section> : <div className="company-loading" role="status">{copy.loading}</div>;
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  const own = data.contacts.filter(c => c.mine);
  const allSelected = own.length > 0 && own.every(c => selected.includes(c.id));

  return <div className="company-module">
    <Flash notice={notice} error={error} onClose={() => { setError(''); setNotice(''); }} />
    <section className="panel company-panel" aria-labelledby="company-contacts-title">
      <h3 id="company-contacts-title">{t.title}</h3>
      <p className="muted">{isAdmin ? t.adminIntro : t.intro}</p>
      <p><strong>{t.count(data.myContacts, data.contactLimit)}</strong></p>
      {data.sharing && <div className="company-inline company-sharing" role="group" aria-label={t.share}>
        <p className="muted" role="status">{data.sharing.shared ? t.sharingOn : t.sharingOff}</p>
        <button className="button button-secondary" disabled={!!busy} onClick={() => { const next = !data.sharing!.shared; if (next && !window.confirm(t.shareConfirm)) return; run('share', () => companyApi<{ shared: boolean }>(`${base}/contacts/sharing`, send('POST', { shared: next })), r => r.shared ? t.sharedNow : t.unsharedNow); }}>{data.sharing.shared ? t.stopSharing : t.share}</button>
      </div>}
      {isAdmin && !data.people.length && <p className="muted" role="note">{t.noneShared}</p>}
      <form className="company-inline" role="search" onSubmit={(e: FormEvent) => { e.preventDefault(); setPage(1); setSearch(query.trim()); }}>
        {isAdmin && <><label htmlFor="cc-owner">{t.showing}</label>
          <select id="cc-owner" value={owner} onChange={e => { setOwner(e.target.value); setListFilter(''); setPage(1); }}>
            <option value="">{t.showMine}</option><option value="all">{t.showAll}</option>
            {data.people.map(p => <option key={p.userId} value={p.userId}>{t.personCount(p.name, p.contacts)}</option>)}
          </select></>}
        <label htmlFor="cc-search" className="sr-only">{t.search}</label>
        <input id="cc-search" type="search" placeholder={t.search} value={query} maxLength={100} onChange={e => setQuery(e.target.value)} />
        {!owner && myLists.length > 0 && <><label htmlFor="cc-list" className="sr-only">{t.filterList}</label>
          <select id="cc-list" value={listFilter} onChange={e => { setListFilter(e.target.value); setPage(1); }}><option value="">{t.anyList}</option>{myLists.map(l => <option key={l.id} value={l.id}>{t.filterList}: {l.name}</option>)}</select></>}
        <button className="button button-secondary">{t.searchAction}</button>
      </form>
      {owner && <p className="muted" role="note">{t.readOnlyView}</p>}
      {!data.contacts.length ? <p>{search || listFilter ? t.noMatches : t.empty}</p> : <>
        <div className="company-table-wrap"><table className="company-table">
          <thead><tr>
            {!owner && <th scope="col"><input type="checkbox" aria-label={t.selectAll} checked={allSelected} onChange={e => setSelected(e.target.checked ? own.map(c => c.id) : [])} /></th>}
            <th scope="col">{t.email}</th><th scope="col">{t.name}</th><th scope="col">{t.status}</th><th scope="col">{t.lists}</th>{owner && <th scope="col">{t.owner}</th>}<th scope="col">{t.added}</th>{!owner && <th scope="col"><span className="sr-only">{t.actions}</span></th>}
          </tr></thead>
          <tbody>{data.contacts.map(ct => <tr key={ct.id}>
            {!owner && <td>{ct.mine && <input type="checkbox" aria-label={t.select(ct.email)} checked={selected.includes(ct.id)} onChange={e => setSelected(s => e.target.checked ? [...s, ct.id] : s.filter(x => x !== ct.id))} />}</td>}
            <td>{ct.email}</td><td>{[ct.firstName, ct.lastName].filter(Boolean).join(' ')}</td>
            <td><span className={`badge ${ct.canReceive ? 'badge-subscribed' : 'badge-unsubscribed'}`}>{ct.statusText}</span></td>
            <td>{ct.lists.map(l => l.name).join(', ')}</td>{owner && <td>{ct.owner.name}</td>}
            <td><time dateTime={ct.addedAt}>{formatDate(ct.addedAt)}</time></td>
            {!owner && <td>{ct.mine && <button className="button button-ghost" aria-label={t.deleteContact(ct.email)} disabled={!!busy} onClick={() => setConfirmDelete(ct)}><Icon name="close" /></button>}</td>}
          </tr>)}</tbody>
        </table></div>
        {pages > 1 && <div className="company-inline"><button className="button button-ghost" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>{t.previous}</button><span>{t.page(page, pages)}</span><button className="button button-ghost" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>{t.next}</button></div>}
        {!owner && selected.length > 0 && myLists.length > 0 && <div className="company-inline" role="group" aria-label={t.selected(selected.length)}>
          <span>{t.selected(selected.length)}</span>
          <label htmlFor="cc-target" className="sr-only">{t.chooseList}</label>
          <select id="cc-target" value={target} onChange={e => setTarget(e.target.value)}><option value="">{t.chooseList}</option>{myLists.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
          <button className="button button-secondary" disabled={!target || !!busy} onClick={() => run('add-list', () => companyApi<{ changed: number }>(`${base}/lists/${target}/contacts`, send('POST', { contactIds: selected })), r => t.listUpdated(r.changed))}>{t.addToList}</button>
          <button className="button button-ghost" disabled={!target || !!busy} onClick={() => run('remove-list', () => companyApi<{ changed: number }>(`${base}/lists/${target}/contacts/remove`, send('POST', { contactIds: selected })), r => t.listUpdated(r.changed))}>{t.removeFromList}</button>
        </div>}
      </>}
      {confirmDelete && <div className="company-confirm" role="dialog" aria-modal="false" aria-labelledby="cc-delete-title">
        <h4 id="cc-delete-title">{t.deleteTitle(confirmDelete.email)}</h4><p>{t.deleteBody}</p>
        <div className="company-actions"><button className="button button-secondary" onClick={() => setConfirmDelete(null)}>{copy.cancel}</button>
          <button className="button button-danger" disabled={!!busy} onClick={() => { const id = confirmDelete.id; setConfirmDelete(null); run('delete', () => companyApi(`${base}/contacts/${id}/remove`, send('POST')), () => t.deleted); }}>{t.deleteAction}</button></div>
      </div>}
    </section>

    {canUsePlan && !owner && (data.canAdd ? <>
      <AddContact base={base} lists={myLists} onDone={msg => { setNotice(msg); setError(''); load(); }} onError={setError} />
      <ImportFile base={base} lists={myLists} onDone={() => load()} />
    </> : <section className="panel company-panel"><p>{t.noPermission}</p></section>)}

    <CampaignUse base={base} />
    <DoNotEmail base={base} isAdmin={isAdmin} />
  </div>;
}

function AddContact({ base, lists, onDone, onError }: { base: string; lists: List[]; onDone: (msg: string) => void; onError: (msg: string) => void }) {
  const blank = { email: '', firstName: '', lastName: '', consent: false, source: '', listId: '' };
  const [f, setF] = useState(blank);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true);
    try {
      const r = await companyApi<{ message: string }>(`${base}/contacts`, send('POST', { email: f.email.trim(), firstName: f.firstName, lastName: f.lastName, consentConfirmed: f.consent, consentSource: f.source.trim(), ...(f.listId ? { listIds: [f.listId] } : {}) }));
      setF(x => ({ ...blank, consent: x.consent, source: x.source, listId: x.listId })); onDone(r.message);
    } catch (err) { onError(errorText(err)); } finally { setBusy(false); }
  }
  return <section className="panel company-panel" aria-labelledby="cc-add-title">
    <h3 id="cc-add-title">{t.addTitle}</h3>
    <form className="form-stack" onSubmit={submit}>
      <div className="company-field"><label htmlFor="cc-email">{t.email}</label><input id="cc-email" type="email" required maxLength={254} value={f.email} onChange={e => setF(x => ({ ...x, email: e.target.value }))} /></div>
      <div className="company-two">
        <div className="company-field"><label htmlFor="cc-first">{t.firstName}</label><input id="cc-first" maxLength={100} value={f.firstName} onChange={e => setF(x => ({ ...x, firstName: e.target.value }))} /></div>
        <div className="company-field"><label htmlFor="cc-last">{t.lastName}</label><input id="cc-last" maxLength={100} value={f.lastName} onChange={e => setF(x => ({ ...x, lastName: e.target.value }))} /></div>
      </div>
      {lists.length > 0 && <div className="company-field"><label htmlFor="cc-add-list">{t.addToListOptional}</label><select id="cc-add-list" value={f.listId} onChange={e => setF(x => ({ ...x, listId: e.target.value }))}><option value="">{t.noList}</option>{lists.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div>}
      <Consent id="cc-add" one checked={f.consent} source={f.source} onChecked={v => setF(x => ({ ...x, consent: v }))} onSource={v => setF(x => ({ ...x, source: v }))} />
      <div className="company-actions"><button className="button button-primary" disabled={busy || !f.email.trim() || !f.consent || f.source.trim().length < 3}>{t.add}</button></div>
    </form>
  </section>;
}

function ImportFile({ base, lists, onDone }: { base: string; lists: List[]; onDone: () => void }) {
  const [file, setFile] = useState<{ filename: string; data: string } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [mapping, setMapping] = useState<{ email: string; firstName: string; lastName: string }>({ email: '', firstName: '', lastName: '' });
  const [consent, setConsent] = useState(false);
  const [source, setSource] = useState('');
  const [listId, setListId] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState<number | null>(null);
  const [error, setError] = useState('');
  function reset() { setFile(null); setPreview(null); setResult(null); setError(''); setMapping({ email: '', firstName: '', lastName: '' }); }
  async function read(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setError(''); setResult(null);
    const input = (e.currentTarget.elements.namedItem('cc-file') as HTMLInputElement | null);
    const chosen = input?.files?.[0];
    if (!chosen) return;
    if (chosen.size > MAX_FILE) { setError(t.fileTooLarge); return; }
    setBusy(true);
    try {
      const data = await readBase64(chosen);
      const p = await companyApi<Preview>(`${base}/contacts/import/preview`, send('POST', { filename: chosen.name, file: data }));
      setFile({ filename: chosen.name, data }); setPreview(p);
      setMapping({ email: p.mapping.email ?? '', firstName: p.mapping.firstName ?? '', lastName: p.mapping.lastName ?? '' });
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  async function start() {
    if (!file) return;
    setBusy(true); setError(''); setImporting(preview?.total ?? 0);
    try {
      const m: Record<string, string> = { email: mapping.email };
      if (mapping.firstName) m.firstName = mapping.firstName;
      if (mapping.lastName) m.lastName = mapping.lastName;
      const r = await companyApi<ImportResult>(`${base}/contacts/import`, send('POST', { filename: file.filename, file: file.data, mapping: m, consentConfirmed: consent, consentSource: source.trim(), ...(listId ? { listId } : {}) }));
      setResult(r); setPreview(null); setFile(null); onDone();
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); setImporting(null); }
  }
  const column = (key: 'email' | 'firstName' | 'lastName', label: string, optional: boolean) => <div className="company-field">
    <label htmlFor={'cc-col-' + key}>{label}</label>
    <select id={'cc-col-' + key} value={mapping[key]} required={!optional} onChange={e => setMapping(m => ({ ...m, [key]: e.target.value }))}>
      {optional ? <option value="">{t.notInFile}</option> : <option value="" disabled>{t.chooseColumn}</option>}
      {preview!.headers.map(h => <option key={h} value={h}>{h}</option>)}
    </select></div>;
  return <section className="panel company-panel" aria-labelledby="cc-import-title">
    <h3 id="cc-import-title">{t.importTitle}</h3><p className="muted">{t.importIntro}</p>
    {error && <p className="form-error" role="alert">{error}</p>}
    {result && <div role="status" className="company-result">
      <h4>{t.resultTitle}</h4>
      <ul><li>{t.resultAdded(result.added)}</li>{result.alreadyThere > 0 && <li>{t.resultAlready(result.alreadyThere)}</li>}{result.doNotEmail > 0 && <li>{t.resultBlocked(result.doNotEmail)}</li>}{result.invalid + result.repeated > 0 && <li>{t.resultSkipped(result.invalid + result.repeated)}</li>}</ul>
      {result.problems.length > 0 && <><h5>{t.problemsTitle}</h5><ul>{result.problems.map(p => <li key={p.row}>{t.row(p.row)}{p.email ? ` (${p.email})` : ''}: {p.problem}</li>)}</ul>{result.moreProblems > 0 && <p>{t.moreProblems(result.moreProblems)}</p>}</>}
    </div>}
    {!preview ? <form className="form-stack" onSubmit={read}>
      <div className="company-field"><label htmlFor="cc-file">{t.chooseFile}</label><input id="cc-file" name="cc-file" type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required /></div>
      <div className="company-actions"><button className="button button-secondary" disabled={busy}>{t.readFile}</button></div>
    </form> : <div className="form-stack">
      <p><strong>{preview.filename}</strong> · {t.rowsFound(preview.total)}</p>
      <div className="company-table-wrap"><table className="company-table"><caption>{t.preview}</caption>
        <thead><tr>{preview.headers.map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
        <tbody>{preview.sample.map((r, i) => <tr key={i}>{preview.headers.map((h, j) => <td key={h}>{r[j] ?? ''}</td>)}</tr>)}</tbody>
      </table></div>
      <fieldset className="company-checks"><legend>{t.columnsLegend}</legend>
        {column('email', t.emailColumn, false)}
        <div className="company-two">{column('firstName', t.firstNameColumn, true)}{column('lastName', t.lastNameColumn, true)}</div>
      </fieldset>
      {lists.length > 0 && <div className="company-field"><label htmlFor="cc-import-list">{t.importList}</label><select id="cc-import-list" value={listId} onChange={e => setListId(e.target.value)}><option value="">{t.noList}</option>{lists.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div>}
      <Consent id="cc-import" checked={consent} source={source} onChecked={setConsent} onSource={setSource} />
      {importing !== null && <p role="status" aria-live="polite" className="muted">{t.importing(importing)}</p>}
      <div className="company-actions">
        <button className="button button-ghost" onClick={reset} disabled={busy}>{t.startOver}</button>
        <button className="button button-primary" onClick={start} disabled={busy || !mapping.email || !consent || source.trim().length < 3} aria-busy={importing !== null}>{importing !== null ? t.importingAction : t.importAction}</button>
      </div>
    </div>}
  </section>;
}

type UseGrant = { id: string; list: { id: string; name: string }; person: Person; createdAt: string; active: boolean; revokedAt: string | null; revokeReason: string | null };
type UseData = { lists: { id: string; name: string }[]; people: Person[]; given: UseGrant[]; received: { id: string; list: { id: string; name: string }; from: Person; createdAt: string }[] };

/** F3: campaign use is separate from sharing. A member lets one named colleague send the member's own campaigns to one
 *  of the member's lists, and can withdraw it at any time. The colleague still never sees the list. */
function CampaignUse({ base }: { base: string }) {
  const [data, setData] = useState<UseData | null>(null);
  const [listId, setListId] = useState('');
  const [userId, setUserId] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok?: string; error?: string }>({});
  const load = useCallback(async () => {
    try { setData(await companyApi<UseData>(`${base}/contacts/campaign-use`)); } catch (err) { setMessage({ error: errorText(err) }); }
  }, [base]);
  useEffect(() => { load(); }, [load]);
  async function act(path: string, body: unknown, ok: string) {
    setBusy(true); setMessage({});
    try { await companyApi(`${base}/${path}`, send('POST', body)); setMessage({ ok }); setListId(''); setUserId(''); setConfirmed(false); await load(); }
    catch (err) { setMessage({ error: errorText(err) }); } finally { setBusy(false); }
  }
  if (!data) return message.error ? <p className="form-error" role="alert">{message.error}</p> : null;
  const active = data.given.filter(g => g.active), past = data.given.filter(g => !g.active);
  return <section className="panel company-panel" aria-labelledby="cc-use-title">
    <h3 id="cc-use-title">{t.useTitle}</h3><p className="muted">{t.useIntro}</p>
    {message.ok && <p role="status">{message.ok}</p>}
    {message.error && <p className="form-error" role="alert">{message.error}</p>}
    {data.lists.length && data.people.length ? <form className="company-inline" onSubmit={e => { e.preventDefault(); act('contacts/campaign-use', { listId, userId, confirm: true }, t.useGranted); }}>
      <label htmlFor="cc-use-list">{t.useList}</label>
      <select id="cc-use-list" value={listId} onChange={e => setListId(e.target.value)}><option value="">{t.useChooseList}</option>{data.lists.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
      <label htmlFor="cc-use-person">{t.usePerson}</label>
      <select id="cc-use-person" value={userId} onChange={e => setUserId(e.target.value)}><option value="">{t.useChoosePerson}</option>{data.people.map(p => <option key={p.userId} value={p.userId}>{p.name}</option>)}</select>
      <label><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> {t.useConfirm}</label>
      <button className="button button-secondary" disabled={busy || !listId || !userId || !confirmed}>{t.useGrant}</button>
    </form> : <p className="muted"><small>{t.useNothing}</small></p>}
    {active.length ? <div className="company-table-wrap"><table className="company-table" aria-label={t.useActive}>
      <thead><tr><th scope="col">{t.useList}</th><th scope="col">{t.usePerson}</th><th scope="col">{t.useSince}</th><th scope="col">{t.useStatus}</th><th scope="col"><span className="sr-only">{t.actions}</span></th></tr></thead>
      <tbody>{active.map(g => <tr key={g.id}><td>{g.list.name}</td><td>{g.person.name}</td><td><time dateTime={g.createdAt}>{formatDate(g.createdAt)}</time></td><td>{t.useStatusActive}</td>
        <td><button className="button button-ghost" disabled={busy} onClick={() => { if (window.confirm(t.useRevokeConfirm(g.person.name, g.list.name))) act(`contacts/campaign-use/${g.id}/revoke`, undefined, t.useRevoked); }}>{t.useRevoke}</button></td></tr>)}</tbody>
    </table></div> : <p className="muted"><small>{t.useNoneActive}</small></p>}
    {past.length > 0 && <details><summary>{t.usePast(past.length)}</summary><ul>{past.map(g => <li key={g.id}>{t.usePastItem(g.person.name, g.list.name, g.revokedAt ? formatDate(g.revokedAt) : '', g.revokeReason)}</li>)}</ul></details>}
    {data.received.length > 0 && <><h4>{t.useReceived}</h4><ul>{data.received.map(g => <li key={g.id}>{t.useReceivedItem(g.from.name, g.list.name)}</li>)}</ul></>}
  </section>;
}

function DoNotEmail({ base, isAdmin }: { base: string; isAdmin: boolean }) {
  const [data, setData] = useState<Dne | null>(null);
  const [email, setEmail] = useState('');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok?: string; error?: string }>({});
  const load = useCallback(async () => {
    try { setData(await companyApi<Dne>(`${base}/do-not-email${search ? '?q=' + encodeURIComponent(search) : ''}`)); } catch (err) { setMessage({ error: errorText(err) }); }
  }, [base, search]);
  useEffect(() => { load(); }, [load]);
  async function act(path: string, address: string) {
    setBusy(true); setMessage({});
    try { const r = await companyApi<{ message: string }>(`${base}/${path}`, send('POST', { email: address })); setMessage({ ok: r.message }); setEmail(''); await load(); }
    catch (err) { setMessage({ error: errorText(err) }); } finally { setBusy(false); }
  }
  return <section className="panel company-panel" aria-labelledby="cc-dne-title">
    <h3 id="cc-dne-title">{t.dneTitle}</h3><p className="muted">{t.dneIntro}</p>
    {data && <p>{t.dneCount(data.total)}</p>}
    {data?.byReason && <p className="muted"><small>{t.dneByReason(data.byReason)}</small></p>}
    {message.ok && <p role="status">{message.ok}</p>}
    {message.error && <p className="form-error" role="alert">{message.error}</p>}
    <form className="company-inline" onSubmit={e => { e.preventDefault(); act('do-not-email', email.trim()); }}>
      <label htmlFor="cc-dne-email">{t.dneAdd}</label>
      <input id="cc-dne-email" type="email" required maxLength={254} value={email} onChange={e => setEmail(e.target.value)} />
      <button className="button button-secondary" disabled={busy || !email.trim()}>{t.dneAddAction}</button>
    </form>
    {data && <p className="muted"><small>{data.canView ? t.dneScopeNote : t.dneNoView}</small></p>}
    {data?.canView && <>
      <form className="company-inline" role="search" onSubmit={e => { e.preventDefault(); setSearch(query.trim()); }}>
        <label htmlFor="cc-dne-search" className="sr-only">{t.dneSearch}</label>
        <input id="cc-dne-search" type="search" placeholder={t.dneSearch} value={query} onChange={e => setQuery(e.target.value)} />
        <button className="button button-ghost">{t.searchAction}</button>
      </form>
      {!data.entries.length ? <p>{t.dneEmptyScope}</p> : <div className="company-table-wrap"><table className="company-table">
        <thead><tr><th scope="col">{t.email}</th><th scope="col">{t.dneReason}</th><th scope="col">{t.added}</th><th scope="col"><span className="sr-only">{t.actions}</span></th></tr></thead>
        <tbody>{data.entries.map(x => <tr key={x.email}><td>{x.email}</td><td>{x.reasonText}</td><td><time dateTime={x.addedAt}>{formatDate(x.addedAt)}</time></td>
          <td>{x.canRemove ? <button className="button button-ghost" disabled={busy} aria-label={t.dneRemove(x.email)} onClick={() => act('do-not-email/remove', x.email)}><Icon name="close" /></button> : <small className="muted">{t.dneKeep}</small>}</td></tr>)}</tbody>
      </table></div>}
    </>}
  </section>;
}
