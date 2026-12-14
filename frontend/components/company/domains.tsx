'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Icon } from '../ui/primitives';
import { companyApi, errorText, send } from './company-api';
import { copy } from './copy';

type Explanation = { title: string; detail: string; fix?: string };
type Item = Explanation & { code: string };
type DomainRow = { id: string; domain: string; status: string; statusText: Explanation; usable: boolean; lastCheckedAt: string | null; addresses: number };
type DomainList = { domains: DomainRow[]; limits: { maxDomains: number; used: number }; companyItems: Item[]; canAdd: boolean };
type Step = { key: string; state: string; title: string; explanation: Explanation | null };
type RecordCard = { key: string; type: string; host: string; relativeHost: string; value: string; priority: number | null; purposeText: string; state: string; explanation: Explanation | null };
type Detail = DomainRow & { steps: Step[]; records: RecordCard[]; problems: Item[]; companyItems: Item[]; provider: { name: string; url: string | null } | null; spf: { host: string; suggestion: { ok: boolean; value?: string } | null }[]; itInstructions: string; technical: Record<string, unknown> };

const d = copy.domains;
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const badge = (status: string) => status === 'CONNECTED' ? 'badge-subscribed' : status === 'DISCONNECTED' ? 'badge-unsubscribed' : status === 'CHECK_DUE' || status === 'WAITING' || status === 'NOT_STARTED' ? 'badge-pending' : 'badge-bounced';

function CopyButton({ text, label = d.copy }: { text: string; label?: string }) {
  const [state, setState] = useState<'' | 'ok' | 'fail'>('');
  async function run() { try { await navigator.clipboard.writeText(text); setState('ok'); } catch { setState('fail'); } window.setTimeout(() => setState(''), 2500); }
  return <><button type="button" className="button button-secondary company-copy" onClick={run}><Icon name="duplicate" />{state === 'ok' ? d.copied : label}</button>{state === 'fail' && <span className="form-error" role="alert">{d.copyFailed}</span>}<span className="sr-only" aria-live="polite">{state === 'ok' ? d.copied : ''}</span></>;
}

function CompanyItems({ companyId, items, onChanged }: { companyId: string; items: Item[]; onChanged: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!items.length) return null;
  async function allow(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try { await companyApi(`/company/${companyId}/sending-permission`, send('POST', { confirm })); onChanged(); } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  return <section className="panel company-panel company-items" aria-labelledby="company-items-title">
    <h3 id="company-items-title">{d.companyItemsTitle}</h3>
    <ul>{items.map(item => <li key={item.code}><strong>{item.title}</strong><p>{item.detail}</p>{item.fix && <p className="muted">{item.fix}</p>}
      {item.code === 'WORKSPACE_NOT_AUTHORIZED' && <form onSubmit={allow} className="company-allow"><label className="company-check"><input type="checkbox" checked={confirm} onChange={e => setConfirm(e.target.checked)} />{d.allowConfirm}</label><button className="button button-primary" disabled={busy || !confirm}>{busy ? d.allowing : d.allow}</button>{error && <p className="form-error" role="alert">{error}</p>}</form>}
    </li>)}</ul>
  </section>;
}

export function DomainsView({ companyId, canUsePlan }: { companyId: string; canUsePlan: boolean }) {
  const [list, setList] = useState<DomainList | null>(null);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const load = useCallback(async () => { setError(''); try { setList(await companyApi<DomainList>(`/company/${companyId}/domains`)); } catch (e) { setError(errorText(e)); } }, [companyId]);
  useEffect(() => { load(); }, [load]);
  async function add(e: FormEvent) {
    e.preventDefault(); setBusy(true); setFormError('');
    try { const created = await companyApi<Detail>(`/company/${companyId}/domains`, send('POST', { domain: name.trim() })); setName(''); await load(); setOpenId(created.id); }
    catch (err) { setFormError(errorText(err)); } finally { setBusy(false); }
  }
  if (openId) return <DomainDetail companyId={companyId} id={openId} onBack={() => { setOpenId(''); load(); }} />;
  if (error) return <section className="panel company-panel" role="alert"><p>{error}</p><button className="button button-secondary" onClick={load}>{copy.retry}</button></section>;
  if (!list) return <div className="company-loading" role="status">{copy.loading}</div>;
  const full = list.limits.used >= list.limits.maxDomains;
  return <div className="company-module">
    <CompanyItems companyId={companyId} items={list.companyItems} onChanged={load} />
    <section className="panel company-panel" aria-labelledby="company-domains-title">
      <h3 id="company-domains-title">{d.title}</h3><p>{d.intro}</p><p className="muted">{d.used(list.limits.used, list.limits.maxDomains)}</p>
      {!list.domains.length && <p>{d.empty}</p>}
      {list.domains.length > 0 && <ul className="company-domain-list">{list.domains.map(row => <li key={row.id}>
        <div><strong>{row.domain}</strong> <span className={`badge ${badge(row.status)}`}>{row.statusText.title}</span><br /><small>{row.lastCheckedAt ? d.lastChecked(when(row.lastCheckedAt)) : d.neverChecked} · {d.addresses(row.addresses)}</small></div>
        <button className="button button-secondary" onClick={() => setOpenId(row.id)} aria-label={`${d.open} ${row.domain}`}>{d.open}</button>
      </li>)}</ul>}
      {list.canAdd ? <form className="company-inline company-add-domain" onSubmit={add}>
        <div className="company-field"><label htmlFor="company-domain-name">{d.addLabel}</label><input id="company-domain-name" required maxLength={253} placeholder="yourcompany.com" value={name} onChange={e => setName(e.target.value)} aria-describedby="company-domain-help" /><small id="company-domain-help">{d.addHelp}</small></div>
        <button className="button button-primary" disabled={busy || !name.trim()}>{busy ? d.adding : d.add}</button>
      </form> : <p className="muted">{!canUsePlan ? d.lockedAdd : full ? d.limitReached : d.lockedAdd}</p>}
      {formError && <p className="form-error" role="alert">{formError}</p>}
    </section>
  </div>;
}

function DomainDetail({ companyId, id, onBack }: { companyId: string; id: string; onBack: () => void }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const path = `/company/${companyId}/domains/${id}`;
  const load = useCallback(async () => { setError(''); try { setDetail(await companyApi<Detail>(path)); } catch (e) { setError(errorText(e)); } }, [path]);
  useEffect(() => { load(); }, [load]);
  async function act(action: 'check' | 'disconnect' | 'reconnect') {
    if (action === 'disconnect' && !window.confirm(d.disconnectConfirm)) return;
    setBusy(action); setError('');
    try { setDetail(await companyApi<Detail>(`${path}/${action}`, send('POST'))); } catch (e) { setError(errorText(e)); } finally { setBusy(''); }
  }
  if (!detail) return <section className="panel company-panel">{error ? <p role="alert">{error}</p> : <p role="status">{copy.loading}</p>}<button className="button button-secondary" onClick={onBack}>{d.back}</button></section>;
  const disconnected = detail.status === 'DISCONNECTED';
  return <div className="company-module company-domain">
    <div className="company-topline"><button className="button button-ghost" onClick={onBack}><Icon name="arrow-left" />{d.back}</button></div>
    <section className="panel company-panel" aria-labelledby="company-domain-title">
      <h3 id="company-domain-title">{detail.domain} <span className={`badge ${badge(detail.status)}`}>{detail.statusText.title}</span></h3>
      <p>{detail.statusText.detail}</p>
      <p className="muted">{detail.lastCheckedAt ? d.lastChecked(when(detail.lastCheckedAt)) : d.neverChecked}</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!disconnected && <div className="company-actions company-actions-start"><button className="button button-primary" disabled={!!busy} onClick={() => act('check')}>{busy === 'check' ? d.checking : d.check}</button><small className="muted">{d.checkHelp}</small></div>}
    </section>
    {detail.steps.length > 0 && <section className="panel company-panel" aria-labelledby="company-steps-title">
      <h3 id="company-steps-title">{d.stepsTitle}</h3>
      <ol className="company-stepper">{detail.steps.map((step, i) => <li key={step.key} className={`step-${step.state}`}>
        <span className="company-step-index" aria-hidden="true">{step.state === 'done' ? <Icon name="check" /> : i + 1}</span>
        <div><strong>{step.title}</strong> <span className="company-step-state">{d.stepState[step.state] || step.state}</span>{step.explanation && <p>{step.explanation.detail}</p>}{step.explanation?.fix && step.state !== 'done' && <p className="muted">{step.explanation.fix}</p>}</div>
      </li>)}</ol>
    </section>}
    {detail.problems.length > 0 && <section className="panel company-panel company-problems" aria-labelledby="company-problems-title">
      <h3 id="company-problems-title">{d.problemsTitle}</h3>
      <ul>{detail.problems.map(p => <li key={p.code}><strong>{p.title}</strong><p>{p.detail}</p>{p.fix && <p><span className="muted">{d.howToFix}</span> {p.fix}</p>}</li>)}</ul>
    </section>}
    <CompanyItems companyId={companyId} items={detail.companyItems} onChanged={load} />
    {detail.records.length > 0 && <section className="panel company-panel" aria-labelledby="company-records-title">
      <h3 id="company-records-title">{d.recordsTitle}</h3><p>{d.recordsIntro}</p>
      {detail.provider?.url && <p><a className="button button-secondary" href={detail.provider.url} target="_blank" rel="noopener noreferrer">{d.providerLink(detail.provider.name)}</a></p>}
      <div className="company-records">{detail.records.map(r => <article key={r.key} className={`company-record step-${r.state}`} aria-label={r.purposeText}>
        <header><strong>{r.purposeText}</strong> <span className="company-step-state">{d.stepState[r.state] || r.state}</span></header>
        {r.explanation && r.state !== 'done' && <p className="muted">{r.explanation.detail}</p>}
        <dl>
          <dt>{d.type}</dt><dd>{r.type}</dd>
          <dt>{d.hostFull}</dt><dd><code>{r.host}</code> <CopyButton text={r.host} /></dd>
          <dt>{d.hostShort}</dt><dd><code>{r.relativeHost}</code> <CopyButton text={r.relativeHost} /></dd>
          <dt>{d.value}</dt><dd><code className="company-value">{r.value}</code> <CopyButton text={r.value} /></dd>
          {r.priority !== null && <><dt>{d.priority}</dt><dd>{r.priority}</dd></>}
        </dl>
      </article>)}</div>
      {detail.spf.filter(x => x.suggestion?.ok && x.suggestion.value).map(x => <div key={x.host} className="company-spf"><strong>{d.spfTitle}</strong><p><code>{x.suggestion!.value}</code> <CopyButton text={x.suggestion!.value!} /></p></div>)}
    </section>}
    {detail.itInstructions && <section className="panel company-panel" aria-labelledby="company-it-title">
      <h3 id="company-it-title">{d.itTitle}</h3><p>{d.itIntro}</p>
      <textarea className="company-it-text" readOnly rows={10} value={detail.itInstructions} aria-labelledby="company-it-title" />
      <div className="company-actions company-actions-start"><CopyButton text={detail.itInstructions} label={d.itCopy} /></div>
    </section>}
    <details className="panel company-panel company-details"><summary>{d.details}</summary><p className="muted">{d.detailsIntro}</p><pre>{JSON.stringify(detail.technical, null, 2)}</pre></details>
    <section className="company-actions company-actions-start">
      {disconnected ? <button className="button button-secondary" disabled={!!busy} onClick={() => act('reconnect')}>{d.reconnect}</button>
        : <><button className="button button-danger" disabled={!!busy || detail.addresses > 0} onClick={() => act('disconnect')}>{d.disconnect}</button>{detail.addresses > 0 && <small className="muted">{d.disconnectBlocked}</small>}</>}
    </section>
  </div>;
}
