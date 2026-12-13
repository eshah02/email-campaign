'use client';

import { useCallback, useEffect, useState } from 'react';
import { companyApi, companyDownload, errorText } from './company-api';
import { copy } from './copy';

type Overview = {
  checklist: { key: string; done: boolean }[];
  counts: { people: number; active: number; suspended: number; invitations: number; domains: number; connectedDomains: number; addresses: number; readyAddresses: number; waitingApprovals: number; contacts?: number; doNotEmail?: number };
  campaigns: { status: string; statusText: string; count: number }[];
  sending: { paused: boolean; today: { used: number; limit: number | null }; period: { used: number; limit: number | null }; people: { userId: string; name: string; status: string; canSend: boolean; today: number; dailyLimit: number | null; period: number; monthlyLimit: number | null }[] };
};
type Totals = { campaigns: number; recipients: number; accepted: number; delivered: number; bounced: number; unsubscribed: number };
type Report = { scope?: 'company' | 'mine'; days: number; totals: Totals; campaigns: { campaignId: string; name: string; sentBy: string; startedAt: string; recipients: number; delivered: number; bounced: number; unsubscribed: number }[]; people: { name: string; campaigns: number; recipients: number; delivered: number; bounced: number; unsubscribed: number }[] };
type Audit = { page: number; pageSize: number; total: number; items: { id: string; at: string; actor: string; text: string; technical: boolean }[] };

const t = copy.insights;
function useLoad<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<{ text: string; code?: string } | null>(null);
  const load = useCallback(async () => { setError(null); try { setData(await companyApi<T>(path)); } catch (e: any) { setError({ text: errorText(e), code: e?.code }); } }, [path]);
  useEffect(() => { setData(null); load(); }, [load]);
  return { data, error, load };
}
const Failed = ({ text, retry }: { text: string; retry: () => void }) => <section className="panel company-panel" role="alert"><p>{text}</p><button className="button button-secondary" onClick={retry}>{copy.retry}</button></section>;
const Loading = () => <div className="company-loading" role="status">{copy.loading}</div>;

export function AdminOverview({ companyId }: { companyId: string }) {
  const { data, error, load } = useLoad<Overview>(`/company/${companyId}/overview`);
  if (!data) return error ? <Failed text={error.text} retry={load} /> : <Loading />;
  const n = data.counts, s = data.sending;
  return <div className="company-grid">
    <section className="panel company-panel" aria-labelledby="ov-setup"><h3 id="ov-setup">{t.setupTitle}</h3>
      <ol className="company-checklist">{data.checklist.map(item => <li key={item.key} className={item.done ? 'done' : ''}><strong>{t.steps[item.key]?.title}</strong><span>{item.done ? t.done : t.steps[item.key]?.detail}</span><span className="sr-only">{item.done ? t.done : t.todo}</span></li>)}</ol>
    </section>
    <section className="panel company-panel company-facts" aria-labelledby="ov-numbers"><h3 id="ov-numbers">{t.numbersTitle}</h3><dl>
      <dt>{t.people}</dt><dd>{n.people}{n.suspended ? ` (${t.suspended(n.suspended)})` : ''}</dd>
      <dt>{t.invitations}</dt><dd>{n.invitations}</dd>
      <dt>{t.domains}</dt><dd>{n.connectedDomains}</dd>
      <dt>{t.addresses}</dt><dd>{n.readyAddresses}</dd>
      <dt>{t.waiting}</dt><dd>{n.waitingApprovals}</dd>
      {n.contacts !== undefined && <><dt>{t.contacts}</dt><dd>{n.contacts}</dd></>}
      {n.doNotEmail !== undefined && <><dt>{t.doNotEmail}</dt><dd>{n.doNotEmail}</dd></>}
    </dl></section>
    <section className="panel company-panel" aria-labelledby="ov-sending"><h3 id="ov-sending">{t.sendingTitle}</h3>
      {s.paused && <p className="company-hint" role="note">{t.paused}</p>}
      <dl className="company-facts-inline"><dt>{t.today}</dt><dd>{t.of(s.today.used, s.today.limit)}</dd><dt>{t.period}</dt><dd>{t.of(s.period.used, s.period.limit)}</dd></dl>
      {s.people.length > 0 && <><h4>{t.perPerson}</h4><ul className="company-address-list">{s.people.map(p => <li key={p.userId}><div><strong>{p.name}</strong><br /><small>{p.canSend ? t.personLine(p.today, p.dailyLimit, p.period, p.monthlyLimit) : t.cannotSend}</small></div></li>)}</ul></>}
    </section>
    <section className="panel company-panel" aria-labelledby="ov-campaigns"><h3 id="ov-campaigns">{t.campaignsTitle}</h3>
      {!data.campaigns.length ? <p className="muted">{t.noCampaigns}</p> : <dl className="company-facts-inline">{data.campaigns.map(c => <div key={c.status} className="company-fact"><dt>{c.statusText}</dt><dd>{c.count}</dd></div>)}</dl>}
    </section>
  </div>;
}

export function ReportsView({ companyId, canExport = false }: { companyId: string; canExport?: boolean }) {
  const r = copy.reports;
  const [days, setDays] = useState(30);
  const [busy, setBusy] = useState('');
  const [exportNote, setExportNote] = useState<{ ok?: string; error?: string }>({});
  async function download(key: string, query: string) {
    setBusy(key); setExportNote({});
    try { const name = await companyDownload(`/company/${companyId}/reports/export?${query}`, 'company-report.csv'); setExportNote({ ok: r.downloaded(name) }); }
    catch (e) { setExportNote({ error: errorText(e) }); } finally { setBusy(''); }
  }
  const { data, error, load } = useLoad<Report>(`/company/${companyId}/reports?days=${days}`);
  if (error?.code === 'COMPANY_PLAN_REQUIRED') return <section className="panel company-panel"><h3>{r.title}</h3><p className="muted">{r.locked}</p></section>;
  if (!data) return error ? <Failed text={error.text} retry={load} /> : <Loading />;
  const tot = data.totals;
  return <div className="company-module">
    <section className="panel company-panel" aria-labelledby="rp-title">
      <h3 id="rp-title">{r.title}</h3><p className="muted">{data.scope === 'mine' ? r.introMine : r.intro}</p>
      <div className="company-filters" role="group" aria-label={r.range}>{[7, 30, 90].map(d => <button key={d} className={`button ${days === d ? 'button-secondary' : 'button-ghost'}`} aria-pressed={days === d} onClick={() => setDays(d)}>{r.days(d)}</button>)}</div>
      <dl className="company-facts-inline">
        <div className="company-fact"><dt>{r.campaigns}</dt><dd>{tot.campaigns}</dd></div>
        <div className="company-fact"><dt>{r.recipients}</dt><dd>{tot.recipients.toLocaleString()}</dd></div>
        <div className="company-fact"><dt>{r.delivered}</dt><dd>{tot.delivered.toLocaleString()}</dd></div>
        <div className="company-fact"><dt>{r.bounced}</dt><dd>{tot.bounced.toLocaleString()}</dd></div>
        <div className="company-fact"><dt>{r.unsubscribed}</dt><dd>{tot.unsubscribed.toLocaleString()}</dd></div>
      </dl>
      {!data.campaigns.length && <p>{r.empty}</p>}
      {canExport && <div className="company-export" role="group" aria-label={r.exportTitle}>
        <h4>{r.exportTitle}</h4><p className="muted"><small>{r.exportHelp}</small></p>
        <div className="company-actions">
          <button className="button button-secondary" disabled={!!busy} onClick={() => download('campaigns', `type=campaigns&days=${days}`)}>{busy === 'campaigns' ? r.preparing : r.exportCampaigns}</button>
          <button className="button button-secondary" disabled={!!busy} onClick={() => download('people', `type=people&days=${days}`)}>{busy === 'people' ? r.preparing : r.exportPeople}</button>
        </div>
        {exportNote.ok && <p className="form-success" role="status">{exportNote.ok}</p>}
        {exportNote.error && <p className="form-error" role="alert">{exportNote.error}</p>}
      </div>}
    </section>
    {data.campaigns.length > 0 && <section className="panel company-panel" aria-labelledby="rp-campaigns"><h3 id="rp-campaigns">{r.byCampaign}</h3>
      <div className="company-table-wrap"><table className="company-table"><thead><tr><th scope="col">{r.campaign}</th><th scope="col">{r.sentBy}</th><th scope="col">{r.recipients}</th><th scope="col">{r.delivered}</th><th scope="col">{r.bounced}</th><th scope="col">{r.unsubscribed}</th>{canExport && <th scope="col"><span className="sr-only">{r.exportTitle}</span></th>}</tr></thead>
        <tbody>{data.campaigns.map(c => <tr key={c.campaignId + c.startedAt}><th scope="row">{c.name}</th><td>{c.sentBy}</td><td>{c.recipients}</td><td>{c.delivered}</td><td>{c.bounced}</td><td>{c.unsubscribed}</td>{canExport && <td><button className="button button-ghost" disabled={!!busy} aria-label={r.exportOne(c.name)} onClick={() => download('c-' + c.campaignId, `type=campaign&campaignId=${encodeURIComponent(c.campaignId)}`)}>{busy === 'c-' + c.campaignId ? r.preparing : r.csv}</button></td>}</tr>)}</tbody></table></div>
    </section>}
    {data.people.length > 0 && <section className="panel company-panel" aria-labelledby="rp-people"><h3 id="rp-people">{r.byPerson}</h3>
      <div className="company-table-wrap"><table className="company-table"><thead><tr><th scope="col">{r.person}</th><th scope="col">{r.campaigns}</th><th scope="col">{r.recipients}</th><th scope="col">{r.delivered}</th><th scope="col">{r.bounced}</th><th scope="col">{r.unsubscribed}</th></tr></thead>
        <tbody>{data.people.map(p => <tr key={p.name}><th scope="row">{p.name}</th><td>{p.campaigns}</td><td>{p.recipients}</td><td>{p.delivered}</td><td>{p.bounced}</td><td>{p.unsubscribed}</td></tr>)}</tbody></table></div>
    </section>}
  </div>;
}

export function AuditView({ companyId }: { companyId: string }) {
  const a = copy.audit;
  const [page, setPage] = useState(1);
  const [kind, setKind] = useState<'all' | 'company'>('all');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  // The person picks local calendar days; the server gets the exact start of each day (to = start of the next day).
  const startOf = (day: string, plusDays = 0) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d + plusDays).toISOString(); };
  const range = `${from ? `&from=${encodeURIComponent(startOf(from))}` : ''}${to ? `&to=${encodeURIComponent(startOf(to, 1))}` : ''}`;
  const { data, error, load } = useLoad<Audit>(`/company/${companyId}/audit?page=${page}${kind === 'company' ? '&kind=company' : ''}${range}`);
  if (!data) return error ? <Failed text={error.text} retry={load} /> : <Loading />;
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  return <section className="panel company-panel" aria-labelledby="au-title">
    <h3 id="au-title">{a.title}</h3><p className="muted">{a.intro}</p>
    <div className="company-filters" role="group" aria-label={a.title}>{(['all', 'company'] as const).map(k => <button key={k} className={`button ${kind === k ? 'button-secondary' : 'button-ghost'}`} aria-pressed={kind === k} onClick={() => { setKind(k); setPage(1); }}>{k === 'all' ? a.all : a.companyOnly}</button>)}</div>
    <div className="company-two company-dates">
      <div className="company-field"><label htmlFor="au-from">{a.from}</label><input id="au-from" type="date" value={from} max={to || undefined} onChange={ev => { setFrom(ev.target.value); setPage(1); }} /></div>
      <div className="company-field"><label htmlFor="au-to">{a.to}</label><input id="au-to" type="date" value={to} min={from || undefined} onChange={ev => { setTo(ev.target.value); setPage(1); }} /></div>
    </div>
    {(from || to) && <div className="company-actions"><button className="button button-ghost" onClick={() => { setFrom(''); setTo(''); setPage(1); }}>{a.clearDates}</button></div>}
    {!data.items.length ? <p>{from || to ? a.emptyRange : a.empty}</p> : <ol className="company-activity">{data.items.map(i => <li key={i.id}><span>{i.technical ? <><strong>{i.actor}:</strong> {i.text} <small className="muted">({a.technical})</small></> : i.text}</span><time dateTime={i.at}>{new Date(i.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time></li>)}</ol>}
    <div className="company-actions company-pager"><button className="button button-ghost" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>{a.newer}</button><span className="muted" aria-live="polite">{a.page(page, pages)}</span><button className="button button-ghost" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>{a.older}</button></div>
  </section>;
}

type Me = { role: string; permissions: { canSend: boolean; requiresApproval: boolean; canSchedule: boolean; dailyQuota: number | null; monthlyQuota: number | null }; contacts?: { total: number; canReceive: number }; addresses: { total: number; ready: number }; campaigns: Record<'drafts' | 'changesRequested' | 'waiting' | 'approved', { id: string; name: string; statusText: string }[]> & { total: number }; usage: { today: number; dailyLimit: number | null; period: number; monthlyLimit: number | null }; sendingIncluded: boolean };

export function EmployeeOverview({ companyId, companyName, onCampaigns }: { companyId: string; companyName: string; onCampaigns: () => void }) {
  const m = copy.me;
  const { data, error, load } = useLoad<Me>(`/company/${companyId}/me`);
  if (!data) return error ? <Failed text={error.text} retry={load} /> : <Loading />;
  const p = data.permissions, u = data.usage, groups = [['changesRequested', m.changes], ['waiting', m.waiting], ['approved', m.approved], ['drafts', m.drafts]] as const;
  const any = groups.some(([k]) => data.campaigns[k].length);
  return <div className="company-grid">
    <section className="panel company-panel" aria-labelledby="me-title"><h3 id="me-title">{m.title(companyName)}</h3><p>{m.intro}</p>
      <h4>{m.canTitle}</h4>
      <ul className="company-points">
        <li>{p.canSend ? m.canSend : m.cannotSend}</li>
        {p.canSend && <li>{p.requiresApproval ? m.needsApproval : m.noApproval}</li>}
        {p.canSend && p.canSchedule && <li>{m.canSchedule}</li>}
        {p.dailyQuota !== null && <li>{m.dailyLimit(u.today, p.dailyQuota)}</li>}
        {p.monthlyQuota !== null && <li>{m.monthlyLimit(u.period, p.monthlyQuota)}</li>}
        {data.contacts && <li>{m.contacts(data.contacts.total, data.contacts.canReceive)}</li>}
        <li>{m.addresses(data.addresses.ready)}</li>
        {!data.sendingIncluded && <li>{m.sendingLocked}</li>}
      </ul>
    </section>
    <section className="panel company-panel" aria-labelledby="me-attention"><h3 id="me-attention">{m.attention}</h3>
      {!any ? <p className="muted">{m.nothing}</p> : groups.filter(([k]) => data.campaigns[k].length).map(([k, label]) => <div key={k}><h4>{label}</h4><ul className="company-address-list">{data.campaigns[k].map(c => <li key={c.id}><span>{c.name}</span></li>)}</ul></div>)}
      <div className="company-actions"><button className="button button-secondary" onClick={onCampaigns}>{m.goCampaigns}</button></div>
    </section>
  </div>;
}
