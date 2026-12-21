'use client';

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../ui/primitives';
import { SESSION_ENDED, companyApi, errorText, send } from './company-api';

/** A load failure: when the session has ended, offer sign-in instead of a retry that cannot work. */
function LoadFailed({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <section className="panel company-panel" role="alert"><p>{message}</p>{message === SESSION_ENDED
    ? <a className="button button-primary" href="/auth/login">{copy.signIn}</a>
    : <button className="button button-secondary" onClick={onRetry}>{copy.retry}</button>}</section>;
}
import { copy } from './copy';
import { DomainsView } from './domains';
import { AddressesView } from './addresses';
import { ActivityView, JoinCompany, PeopleView, PolicyView } from './employees';
import { CampaignsView, ListsView } from './campaigns';
import { ContactsView } from './contacts';
import { BillingView } from '../billing/billing-view';
import { billingErrorText, planPrice, type Plan } from '../billing/billing-core';
import { openPaddleCheckout, type PaddleSetup } from '../billing/paddle';
import { LEGAL_VERSION } from '../../lib/legal';
import { LegalLinks } from '../legal/legal-layout';
import { AdminOverview, AuditView, EmployeeOverview, ReportsView } from './insights';

export type CompanyAccess = { active: boolean; source: 'NONE' | 'INTERNAL_PREVIEW' | 'PLAN'; features: string[]; maxEmployees: number | null; maxDomains: number | null; dailySendLimit: number | null; monthlySendLimit: number | null; expiresAt: string | null };
/** Phase C company roles. Editor and Analyst are optional; a company works with only an Owner. */
export type CompanyRole = 'OWNER' | 'ADMIN' | 'CAMPAIGN_MANAGER' | 'EDITOR' | 'ANALYST';
/** What each role may use. The server enforces the same rules (company-access.ts); this only shapes the screens. */
export const roleUses = (role: CompanyRole) => ({
  contacts: role === 'OWNER' || role === 'ADMIN' || role === 'CAMPAIGN_MANAGER',
  createCampaigns: role !== 'ANALYST',
  addresses: role === 'OWNER' || role === 'ADMIN' || role === 'CAMPAIGN_MANAGER',
  exportReports: role !== 'EDITOR', // D-C5
});
export type CompanySummary = { id: string; name: string; role: CompanyRole; isAdmin: boolean; createdAt: string; access: CompanyAccess };
type Pending = { id: string; name: string; product: string; createdAt: string };
type Context = { enabled: boolean; isPlatformStaff: boolean; onSale?: boolean; canCreateDirectly?: boolean; companies: CompanySummary[]; pending?: Pending[] };
type Detail = {
  company: { id: string; name: string; createdAt: string };
  profile: { legalName: string; website: string; postalAddress?: string; defaultReplyTo?: string; version?: number } | null;
  me: { role: CompanySummary['role']; isAdmin: boolean; isOwner: boolean };
  access: CompanyAccess;
  counts?: { members: number; admins: number; domains: number; seats?: number };
};
type Grant = { id: string; companyId: string; companyName: string; reason: string; expiresAt: string; active: boolean; revokedAt: string | null; revokeReason: string | null };

const STORAGE_KEY = 'emailgenz.company.active';
const formatDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });

export function CompanyModule({ onExit, checkout, plan, onPlanUsed }: { onExit?: () => void; checkout?: string; plan?: { product: string } | null; onPlanUsed?: () => void }) {
  const [context, setContext] = useState<Context | null>(null);
  const [loadError, setLoadError] = useState('');
  const [activeId, setActiveId] = useState('');
  const [wizard, setWizard] = useState(false);
  const [requestedProduct, setRequestedProduct] = useState('');
  // Subscribe on a Company plan card (Plans & billing) opens the purchase wizard with that plan already chosen. The
  // request is taken once, so coming back to this page later does not reopen the wizard.
  useEffect(() => { if (!plan?.product) return; setRequestedProduct(plan.product); setWizard(true); onPlanUsed?.(); }, [plan, onPlanUsed]);
  /** Opened without a plan (Choose a plan, New company): nothing is preselected. */
  const openWizard = () => { setRequestedProduct(''); setWizard(true); };
  const [notice, setNotice] = useState('');
  const [joining, setJoining] = useState(false);
  const joined = async (id: string) => { setJoining(false); setWizard(false); setNotice(copy.join.joined); await load(id); };

  const load = useCallback(async (prefer?: string) => {
    setLoadError('');
    try {
      const result = await companyApi<Context>('/company/context');
      setContext(result);
      const stored = prefer || (typeof window !== 'undefined' ? window.localStorage.getItem(STORAGE_KEY) || '' : '');
      setActiveId(result.companies.some(c => c.id === stored) ? stored : result.companies[0]?.id || '');
    } catch (e) { setLoadError(errorText(e)); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (activeId) window.localStorage.setItem(STORAGE_KEY, activeId); }, [activeId]);

  const active = useMemo(() => context?.companies.find(c => c.id === activeId) || null, [context, activeId]);

  if (loadError) return <LoadFailed message={loadError} onRetry={() => load()} />;
  if (!context) return <div className="company-loading" role="status">{copy.loading}</div>;
  if (!context.enabled) return <Unavailable onExit={onExit} />;
  const pending = context.pending || [];
  const waiting = pending.length > 0 && <PendingPurchases pending={pending} checkout={checkout} onReady={async (id, name) => { setNotice(copy.pending.ready(name)); await load(id); }} onRecheck={() => load()} />;

  if (wizard || !context.companies.length) {
    if (!wizard) return <>{notice && <div className="flash-message flash-success" role="status">{notice}</div>}{waiting}<Landing onStart={openWizard} staff={context.isPlatformStaff} onSale={!!context.onSale} /><JoinCompany onJoined={joined} /></>;
    return <CreateCompanyWizard initialProduct={requestedProduct} onSale={!!context.onSale} canCreateDirectly={!!context.canCreateDirectly} onCancel={() => setWizard(false)} onCreated={async (id, name) => { setWizard(false); setNotice(copy.wizard.created(name)); await load(id); }} onPurchased={async () => { setWizard(false); window.location.hash = 'company?checkout=success'; await load(); }} />;
  }

  return <section className="company-module" aria-labelledby="company-title">
    {notice && <div className="flash-message flash-success" role="status">{notice}<button aria-label={copy.close} onClick={() => setNotice('')}><Icon name="close" /></button></div>}
    <div className="company-topline">
      {context.companies.length > 1 ? <label className="company-switcher">{copy.switcher.label}<select aria-label={copy.switcher.choose} value={activeId} onChange={e => setActiveId(e.target.value)}>{context.companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label> : <span />}
      <div className="company-actions"><button className="button button-ghost" aria-expanded={joining} onClick={() => setJoining(j => !j)}>{copy.join.title}</button><button className="button button-ghost" onClick={openWizard}><Icon name="plus" />{copy.switcher.newCompany}</button></div>
    </div>
    {waiting}
    {joining && <JoinCompany onJoined={joined} />}
    {active && <CompanyHome key={active.id} checkout={checkout} summary={active} staff={context.isPlatformStaff} onChanged={() => load(active.id)} />}
  </section>;
}

/** Shown only while EmailGenZ has switched the module off (COMPANY_MODULE_ENABLED=false). */
function Unavailable({ onExit }: { onExit?: () => void }) {
  return <section className="panel company-panel" aria-labelledby="company-title" role="status">
    <h2 id="company-title">{copy.unavailable.title}</h2>
    <p>{copy.unavailable.body}</p>
    {onExit && <button className="button button-secondary" onClick={onExit}>{copy.backToWorkspace}</button>}
  </section>;
}

/** Companies bought but not yet confirmed by the payment provider. After returning from a successful payment the page
 *  checks a few times on its own; "Check again" asks the server to re-read the subscription from the provider. */
function PendingPurchases({ pending, checkout, onReady, onRecheck }: { pending: Pending[]; checkout?: string; onReady: (id: string, name: string) => void; onRecheck: () => void }) {
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState(checkout === 'cancelled' ? copy.pending.cancelled : '');
  const refresh = useCallback(async (p: Pending, quiet = false) => {
    if (!quiet) { setBusy(p.id); setMessage(''); }
    try {
      const r = await companyApi<{ status: string }>(`/company/purchases/${p.id}/refresh`, send('POST'));
      if (r.status === 'ACTIVATED') { onReady(p.id, p.name); return true; }
      if (!quiet) setMessage(copy.pending.stillWaiting);
    } catch (e) { if (!quiet) setMessage(errorText(e)); } finally { if (!quiet) setBusy(''); }
    return false;
  }, [onReady]);
  // At most five automatic checks per return from the payment page (the callback is read through a ref, so re-renders do not
  // restart the count).
  const recheck = useRef(onRecheck);
  recheck.current = onRecheck;
  useEffect(() => {
    if (checkout !== 'success') return;
    let stop = false, tries = 0, timer: ReturnType<typeof setTimeout>;
    const tick = () => { if (stop || tries++ >= 5) return; recheck.current(); timer = setTimeout(tick, 3000); };
    timer = setTimeout(tick, 2000);
    return () => { stop = true; clearTimeout(timer); };
  }, [checkout]);
  return <section className="panel company-panel company-pending" aria-labelledby="company-pending-title">
    <h2 id="company-pending-title">{copy.pending.title}</h2>
    {pending.map(p => <div key={p.id} className="company-pending-item">
      <p>{copy.pending.body(p.name)}</p>
      <button className="button button-secondary" disabled={!!busy} onClick={() => refresh(p)}>{busy === p.id ? copy.pending.refreshing : copy.pending.refresh}</button>
    </div>)}
    {message && <p className="muted" role="status">{message}</p>}
  </section>;
}

const LANDING_ROLES = ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER', 'EDITOR', 'ANALYST'] as const;

/** What every signed-in user without a company sees: the real Company & Team offer, its packages and the five roles.
 *  Seeing it grants nothing: a company and its Owner exist only after a confirmed payment. */
function Landing({ onStart, staff, onSale }: { onStart: () => void; staff: boolean; onSale: boolean }) {
  const [plans, setPlans] = useState<Plan[] | null>(null);
  useEffect(() => {
    let live = true;
    companyApi<{ plans: Plan[] }>('/billing/plans').then(r => { if (live) setPlans(r.plans.filter(p => p.company && !p.comingSoon)); }).catch(() => { if (live) setPlans([]); });
    return () => { live = false; };
  }, []);
  return <div className="company-landing">
    <section className="panel company-panel company-hero" aria-labelledby="company-title">
      <p className="eyebrow">{copy.landing.eyebrow}</p>
      <h2 id="company-title">{copy.landing.title}</h2>
      <p>{copy.landing.body}</p>
      <ul className="company-points">{copy.landing.points.map(point => <li key={point}><Icon name="check" /><span>{point}</span></li>)}</ul>
      <button className="button button-primary" onClick={onStart}>{copy.landing.start}</button>
      <p className="muted company-note">{onSale ? copy.landing.planNote : copy.landing.purchaseClosed}</p>
      {staff && <StaffGrants />}
    </section>
    <section className="panel company-panel" aria-labelledby="company-packages-title">
      <h2 id="company-packages-title">{copy.landing.packagesTitle}</h2>
      <p className="muted">{copy.landing.packagesIntro}</p>
      {!plans ? <p role="status">{copy.wizard.plansLoading}</p> : !plans.length ? <p className="muted">{copy.landing.packagesUnavailable}</p> :
        <div className="company-packages">{plans.map(p => { const price = planPrice(p); return <article key={p.product} className="company-package" aria-labelledby={`company-package-${p.product}`}>
          <h3 id={`company-package-${p.product}`}>{p.name}</h3>
          <p className="company-package-price">{price ? <><strong>{price.text}</strong> / {price.interval}</> : <span className="muted">{copy.landing.priceUnknown}</span>}</p>
          <p>{copy.wizard.planMembers(p.memberLimit ?? null)}</p>
          <p className="muted">{p.summary}</p>
        </article>; })}</div>}
    </section>
    <section className="panel company-panel" aria-labelledby="company-roles-title">
      <h2 id="company-roles-title">{copy.landing.rolesTitle}</h2>
      <dl className="company-roles">{LANDING_ROLES.map(r => <div key={r}><dt>{copy.roles[r]}</dt><dd>{copy.roleHelp[r]}</dd></div>)}</dl>
      <p className="muted">{copy.landing.privacyNote}</p>
    </section>
  </div>;
}

function planLine(p: Plan) { const price = planPrice(p); return price ? `${price.text} / ${price.interval}` : copy.landing.priceUnknown; }

function Field({ id, label, help, children }: { id: string; label: string; help?: string; children: React.ReactNode }) {
  return <div className="company-field"><label htmlFor={id}>{label}</label>{children}{help && <small id={id + '-help'}>{help}</small>}</div>;
}

export function CreateCompanyWizard({ onCancel, onCreated, onPurchased, onSale = false, canCreateDirectly = false, initialProduct = '' }: { onCancel: () => void; onCreated: (id: string, name: string) => void; onPurchased?: () => void; onSale?: boolean; canCreateDirectly?: boolean; initialProduct?: string }) {
  const [step, setStep] = useState(1);
  const [form, setForm] = useState({ name: '', legalName: '', website: '', postalAddress: '', defaultReplyTo: '' });
  const [product, setProduct] = useState(initialProduct);
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [accepted, setAccepted] = useState(false);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm(f => ({ ...f, [key]: e.target.value }));
  const total = copy.wizard.steps.length;
  const PLAN_STEP = 3;
  useEffect(() => {
    companyApi<{ plans: Plan[] }>('/billing/plans').then(r => {
      const list = r.plans.filter(p => p.company && !p.comingSoon);
      setPlans(list);
      // A plan chosen on the Plans & billing page is kept only if it is a Company plan on offer.
      setProduct(current => list.some(p => p.product === current) ? current : '');
    }).catch(e => { setPlans([]); setError(billingErrorText(e, 'company')); });
  }, []);
  const chosen = plans?.find(p => p.product === product) || null;
  const details = () => Object.fromEntries(Object.entries(form).filter(([, v]) => v.trim()));

  async function submit(e: FormEvent) {
    e.preventDefault(); setError('');
    if (step < total) { setStep(step + 1); return; }
    setBusy(true);
    try {
      // The company is created by the server only after the payment provider confirms the payment; the buyer then becomes its Owner.
      const result = await companyApi<PaddleSetup & { companyId?: string }>('/company/purchase', send('POST', { ...details(), product, acceptTerms: true, legalVersion: LEGAL_VERSION }));
      if (!result.transactionId) throw new Error(copy.wizard.payFailed);
      const outcome = await openPaddleCheckout(result);
      if (outcome === 'error') throw new Error(copy.wizard.payFailed);
      if (outcome === 'closed') { setError(copy.wizard.payClosed); setBusy(false); return; }
      setBusy(false);
      onPurchased?.();
    } catch (err) { setError(billingErrorText(err, 'company')); setBusy(false); }
  }
  async function createDirectly() {
    setBusy(true); setError('');
    try {
      const result = await companyApi<{ company: CompanySummary }>('/company', send('POST', details()));
      onCreated(result.company.id, result.company.name);
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  const blocked = busy || (step === 1 && !form.name.trim()) || (step === PLAN_STEP && !product) || (step === total && (!onSale || !product || !accepted));

  return <section className="panel company-panel company-wizard" aria-labelledby="company-wizard-title">
    <p className="eyebrow">{copy.wizard.stepOf(step, total)}</p>
    <h2 id="company-wizard-title">{copy.wizard.title}</h2>
    <ol className="company-steps" aria-label={copy.wizard.title}>{copy.wizard.steps.map((label, i) => <li key={label} aria-current={i + 1 === step ? 'step' : undefined} className={i + 1 < step ? 'done' : i + 1 === step ? 'current' : ''}>{label}</li>)}</ol>
    <form className="form-stack" onSubmit={submit} noValidate={step < total}>
      {step === 1 && <Field id="company-name" label={copy.wizard.nameLabel} help={copy.wizard.nameHelp}><input id="company-name" autoFocus required maxLength={80} value={form.name} onChange={set('name')} aria-describedby="company-name-help" /></Field>}
      {step === 2 && <>
        <Field id="company-legal" label={copy.wizard.legalNameLabel} help={copy.wizard.legalNameHelp}><input id="company-legal" maxLength={120} value={form.legalName} onChange={set('legalName')} aria-describedby="company-legal-help" /></Field>
        <Field id="company-website" label={copy.wizard.websiteLabel} help={copy.wizard.websiteHelp}><input id="company-website" type="url" maxLength={200} value={form.website} onChange={set('website')} aria-describedby="company-website-help" /></Field>
        <Field id="company-address" label={copy.wizard.addressLabel} help={copy.wizard.addressHelp}><textarea id="company-address" rows={3} maxLength={300} value={form.postalAddress} onChange={set('postalAddress')} aria-describedby="company-address-help" /></Field>
        <Field id="company-reply" label={copy.wizard.replyToLabel} help={copy.wizard.replyToHelp}><input id="company-reply" type="email" maxLength={254} value={form.defaultReplyTo} onChange={set('defaultReplyTo')} aria-describedby="company-reply-help" /></Field>
      </>}
      {step === PLAN_STEP && <fieldset className="company-plan-choice"><legend>{copy.wizard.planLabel}</legend><p className="muted">{copy.wizard.planIntro}</p>
        {!plans ? <p role="status">{copy.wizard.plansLoading}</p> : plans.map(p => <label key={p.product} className={`company-plan-option${product === p.product ? ' selected' : ''}`}>
          <input type="radio" name="company-plan" value={p.product} checked={product === p.product} onChange={() => setProduct(p.product)} />
          <span><strong>{p.name}</strong> — {planLine(p)}<br /><small>{copy.wizard.planMembers(p.memberLimit ?? null)}. {p.summary}</small></span>
        </label>)}
        {!onSale && <p className="muted" role="note">{copy.wizard.notOnSale}</p>}
      </fieldset>}
      {step === total && <div className="company-review"><p>{copy.wizard.reviewIntro}</p><dl>
        <dt>{copy.wizard.nameLabel}</dt><dd>{form.name}</dd>
        <dt>{copy.settings.legalName}</dt><dd>{form.legalName || form.name}</dd>
        <dt>{copy.settings.website}</dt><dd>{form.website || copy.wizard.notProvided}</dd>
        <dt>{copy.settings.address}</dt><dd>{form.postalAddress || copy.wizard.notProvided}</dd>
        <dt>{copy.settings.replyTo}</dt><dd>{form.defaultReplyTo || copy.wizard.notProvided}</dd>
        <dt>{copy.wizard.planChosen}</dt><dd>{chosen ? `${chosen.name} — ${planLine(chosen)}` : copy.wizard.notProvided}</dd>
      </dl>{!onSale && <p className="muted" role="note">{copy.wizard.notOnSale}</p>}
        {onSale && <label className="billing-terms"><input type="checkbox" checked={accepted} onChange={e => setAccepted(e.target.checked)} /> <span>{copy.wizard.acceptTerms}</span></label>}
        {onSale && <LegalLinks />}</div>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="company-actions">
        {step > 1 ? <button type="button" className="button button-secondary" onClick={() => { setError(''); setStep(step - 1); }}>{copy.wizard.back}</button> : <button type="button" className="button button-secondary" onClick={onCancel}>{copy.cancel}</button>}
        <button className="button button-primary" disabled={blocked}>{step < total ? copy.wizard.next : busy ? copy.wizard.paying : copy.wizard.pay}</button>
        {step === total && canCreateDirectly && <button type="button" className="button button-ghost" disabled={busy || !form.name.trim()} onClick={createDirectly}>{copy.wizard.staffCreate}</button>}
      </div>
    </form>
  </section>;
}

function AccessBadge({ access }: { access: CompanyAccess }) {
  const label = !access.active ? copy.access.none : access.source === 'PLAN' ? copy.access.plan : copy.access.preview;
  return <span className={`badge ${access.active ? 'badge-subscribed' : 'badge-pending'}`}>{label}</span>;
}

function CompanyHome({ summary, staff, onChanged, checkout }: { summary: CompanySummary; staff: boolean; onChanged: () => void; checkout?: string }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [contactList, setContactList] = useState('');
  const [view, setView] = useState<'overview' | 'campaigns' | 'contacts' | 'lists' | 'domains' | 'addresses' | 'people' | 'policy' | 'activity' | 'reports' | 'audit' | 'billing' | 'settings' | 'staff'>(checkout ? 'billing' : 'overview');
  const load = useCallback(async () => { setError(''); try { setDetail(await companyApi<Detail>(`/company/${summary.id}`)); } catch (e) { setError(errorText(e)); } }, [summary.id]);
  useEffect(() => { load(); }, [load]);
  if (error) return <LoadFailed message={error} onRetry={load} />;
  if (!detail) return <div className="company-loading" role="status">{copy.loading}</div>;
  const uses = roleUses(detail.me.role), admin = detail.me.isAdmin;
  type View = typeof view;
  // Two areas: day-to-day campaign sending, and company configuration (Owner and Administrators only).
  const sending: { id: View; label: string }[] = [{ id: 'overview', label: copy.nav.overview }, { id: 'campaigns', label: copy.nav.campaigns },
    ...(uses.contacts ? [{ id: 'contacts' as const, label: copy.nav.contacts }, { id: 'lists' as const, label: copy.nav.lists }] : []),
    { id: 'reports', label: copy.nav.reports },
    ...(!admin && uses.addresses ? [{ id: 'addresses' as const, label: copy.nav.myAddresses }] : [])];
  const configuration: { id: View; label: string }[] = [
    ...(admin ? [{ id: 'domains' as const, label: copy.nav.domains }, { id: 'addresses' as const, label: copy.nav.addresses }, { id: 'people' as const, label: copy.nav.people }, { id: 'policy' as const, label: copy.nav.policy }, { id: 'activity' as const, label: copy.nav.activity }, { id: 'audit' as const, label: copy.nav.audit }, { id: 'billing' as const, label: copy.nav.billing }] : []),
    { id: 'settings', label: copy.nav.settings }, ...(staff ? [{ id: 'staff' as const, label: copy.nav.staff }] : [])];
  const tab = (v: { id: View; label: string }) => <button key={v.id} className={view === v.id ? 'active' : ''} aria-current={view === v.id ? 'page' : undefined} onClick={() => setView(v.id)}>{v.label}</button>;
  return <>
    <header className="company-header">
      <div><h2 id="company-title">{detail.company.name}</h2><p className="muted">{copy.roles[detail.me.role]} · <AccessBadge access={detail.access} />{detail.access.active && detail.access.expiresAt ? <> · {copy.access.until(formatDate(detail.access.expiresAt))}</> : null}</p></div>
    </header>
    <nav className="company-tabs" aria-label={detail.company.name}>
      <div className="company-tab-group" role="group" aria-label={copy.nav.sendingGroup}><span className="company-tab-group-label" aria-hidden="true">{copy.nav.sendingGroup}</span>{sending.map(tab)}</div>
      <div className="company-tab-group" role="group" aria-label={copy.nav.configurationGroup}><span className="company-tab-group-label" aria-hidden="true">{copy.nav.configurationGroup}</span>{configuration.map(tab)}</div>
    </nav>
    {!uses.contacts && <p className="company-hint" role="note">{copy.roleNotes[detail.me.role]}</p>}
    {!detail.access.active && view !== 'staff' && view !== 'billing' && <div className="company-locked" role="note"><Icon name="shield" /><div><strong>{copy.locked.title}</strong><p>{detail.me.isAdmin ? copy.locked.body : copy.locked.employeeBody}</p>{detail.me.isAdmin && <p><button className="button button-secondary" onClick={() => setView('billing')}>View plans</button></p>}{detail.me.isAdmin && <p className="muted">{copy.locked.contact}</p>}</div></div>}
    {view === 'overview' && (detail.me.isAdmin ? <AdminOverview companyId={summary.id} /> : detail.access.active ? <EmployeeOverview companyId={summary.id} companyName={detail.company.name} onCampaigns={() => setView('campaigns')} /> : <Overview detail={detail} />)}
    {view === 'campaigns' && <CampaignsView key={summary.id} companyId={summary.id} isAdmin={detail.me.isAdmin} canUsePlan={detail.access.active} canCreate={uses.createCampaigns} onViewPlans={detail.me.isAdmin ? () => setView('billing') : null} />}
    {view === 'contacts' && uses.contacts && <ContactsView key={summary.id + contactList} companyId={summary.id} isAdmin={detail.me.isAdmin} canUsePlan={detail.access.active} initialList={contactList} />}
    {view === 'lists' && uses.contacts && <ListsView companyId={summary.id} canUsePlan={detail.access.active} isAdmin={detail.me.isAdmin} onOpenContacts={id => { setContactList(id); setView('contacts'); }} />}
    {view === 'domains' && detail.me.isAdmin && <DomainsView companyId={summary.id} canUsePlan={detail.access.active && detail.access.features.includes('company.domains')} />}
    {view === 'addresses' && uses.addresses && <AddressesView companyId={summary.id} isAdmin={detail.me.isAdmin} canUsePlan={detail.access.active && detail.access.features.includes('company.identities')} />}
    {view === 'people' && detail.me.isAdmin && <PeopleView companyId={summary.id} isOwner={detail.me.isOwner} canUsePlan={detail.access.active && detail.access.features.includes('company.employees')} />}
    {view === 'policy' && detail.me.isAdmin && <PolicyView companyId={summary.id} editable={detail.me.isAdmin} />}
    {view === 'activity' && detail.me.isAdmin && <ActivityView companyId={summary.id} />}
    {view === 'reports' && <ReportsView companyId={summary.id} canExport={uses.exportReports} />}
    {view === 'audit' && detail.me.isAdmin && <AuditView companyId={summary.id} />}
    {view === 'billing' && detail.me.isAdmin && <BillingView kind="company" id={summary.id} call={companyApi} checkout={checkout} seatsUsed={detail.counts?.seats ?? detail.counts?.members} />}
    {view === 'settings' && <Settings detail={detail} onSaved={async () => { await load(); onChanged(); }} />}
    {view === 'staff' && staff && <StaffGrants companyId={summary.id} onChanged={load} />}
  </>;
}

function Overview({ detail }: { detail: Detail }) {
  return <div className="company-grid">
    <section className="panel company-panel"><h3>{copy.overview.welcome(detail.company.name)}</h3><p>{detail.me.isAdmin ? copy.overview.adminIntro : copy.overview.employeeIntro}</p>
      {detail.me.isAdmin && <><h4>{copy.overview.checklistTitle}</h4><ol className="company-checklist">{copy.overview.checklist.map((item, i) => <li key={item.title} className={i === 0 ? 'done' : ''}><strong>{item.title}</strong><span>{item.detail}</span></li>)}</ol></>}
    </section>
    <section className="panel company-panel company-facts"><dl>
      <dt>{copy.overview.yourRole}</dt><dd>{copy.roles[detail.me.role]}</dd>
      {detail.counts && <><dt>{copy.overview.people}</dt><dd>{detail.counts.members}</dd><dt>{copy.overview.admins}</dt><dd>{detail.counts.admins}</dd><dt>{copy.overview.domains}</dt><dd>{detail.counts.domains}</dd></>}
      {detail.access.active && detail.access.maxDomains ? <><dt>{copy.access.preview}</dt><dd>{copy.access.domains(detail.access.maxDomains)}{detail.access.maxEmployees ? <><br />{copy.access.people(detail.access.maxEmployees)}</> : null}</dd></> : null}
    </dl></section>
  </div>;
}

function Settings({ detail, onSaved }: { detail: Detail; onSaved: () => void }) {
  const p = detail.profile;
  const [form, setForm] = useState({ name: detail.company.name, legalName: p?.legalName || '', website: p?.website || '', postalAddress: p?.postalAddress || '', defaultReplyTo: p?.defaultReplyTo || '' });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error?: string; ok?: string }>({});
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm(f => ({ ...f, [key]: e.target.value }));
  const editable = detail.me.isAdmin;
  async function save(e: FormEvent) {
    e.preventDefault(); setBusy(true); setMessage({});
    try { await companyApi(`/company/${detail.company.id}/profile`, send('PATCH', { ...form, version: p?.version })); setMessage({ ok: copy.saved }); onSaved(); }
    catch (err) { setMessage({ error: errorText(err) }); } finally { setBusy(false); }
  }
  return <section className="panel company-panel" aria-labelledby="company-settings-title">
    <h3 id="company-settings-title">{copy.settings.title}</h3><p className="muted">{editable ? copy.settings.intro : copy.settings.readOnly}</p>
    <form className="form-stack company-settings" onSubmit={save}>
      <Field id="cs-name" label={copy.settings.name}><input id="cs-name" required maxLength={80} value={form.name} onChange={set('name')} disabled={!editable} /></Field>
      <Field id="cs-legal" label={copy.settings.legalName}><input id="cs-legal" required maxLength={120} value={form.legalName} onChange={set('legalName')} disabled={!editable} /></Field>
      <Field id="cs-website" label={copy.settings.website} help={copy.wizard.websiteHelp}><input id="cs-website" type="url" maxLength={200} value={form.website} onChange={set('website')} disabled={!editable} aria-describedby="cs-website-help" /></Field>
      {editable && <>
        <Field id="cs-address" label={copy.settings.address} help={copy.wizard.addressHelp}><textarea id="cs-address" rows={3} maxLength={300} value={form.postalAddress} onChange={set('postalAddress')} aria-describedby="cs-address-help" /></Field>
        <Field id="cs-reply" label={copy.settings.replyTo} help={copy.wizard.replyToHelp}><input id="cs-reply" type="email" maxLength={254} value={form.defaultReplyTo} onChange={set('defaultReplyTo')} aria-describedby="cs-reply-help" /></Field>
      </>}
      {message.error && <p className="form-error" role="alert">{message.error}</p>}
      {message.ok && <p className="form-success" role="status">{message.ok}</p>}
      {editable && <div className="company-actions"><button className="button button-primary" disabled={busy}>{busy ? copy.saving : copy.save}</button></div>}
    </form>
  </section>;
}

function StaffGrants({ companyId, onChanged }: { companyId?: string; onChanged?: () => void }) {
  const [grants, setGrants] = useState<Grant[] | null>(null);
  const [form, setForm] = useState({ companyId: companyId || '', reason: '', days: '30' });
  const [ending, setEnding] = useState<{ id: string; reason: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error?: string; ok?: string }>({});
  const load = useCallback(async () => { try { setGrants((await companyApi<{ grants: Grant[] }>('/platform/company-grants' + (companyId ? `?companyId=${encodeURIComponent(companyId)}` : ''))).grants); } catch (e) { setMessage({ error: errorText(e) }); } }, [companyId]);
  useEffect(() => { load(); }, [load]);
  async function give(e: FormEvent) {
    e.preventDefault(); setBusy(true); setMessage({});
    try { await companyApi('/platform/company-grants', send('POST', { companyId: form.companyId.trim(), reason: form.reason, days: Number(form.days) })); setMessage({ ok: copy.staff.given }); setForm(f => ({ ...f, reason: '' })); await load(); onChanged?.(); }
    catch (err) { setMessage({ error: errorText(err) }); } finally { setBusy(false); }
  }
  async function end(e: FormEvent) {
    e.preventDefault(); if (!ending) return; setBusy(true); setMessage({});
    try { await companyApi(`/platform/company-grants/${ending.id}/revoke`, send('POST', { reason: ending.reason })); setEnding(null); setMessage({ ok: copy.staff.ended_notice }); await load(); onChanged?.(); }
    catch (err) { setMessage({ error: errorText(err) }); } finally { setBusy(false); }
  }
  return <section className="panel company-panel company-staff" aria-labelledby="company-staff-title">
    <h3 id="company-staff-title">{copy.staff.title}</h3><p className="muted">{copy.staff.intro}</p>
    <form className="form-stack" onSubmit={give}>
      {!companyId && <Field id="sg-company" label={copy.staff.companyId}><input id="sg-company" required value={form.companyId} onChange={e => setForm(f => ({ ...f, companyId: e.target.value }))} /></Field>}
      <Field id="sg-reason" label={copy.staff.reason} help={copy.staff.reasonHelp}><input id="sg-reason" required minLength={5} maxLength={500} value={form.reason} onChange={e => setForm(f => ({ ...f, reason: e.target.value }))} aria-describedby="sg-reason-help" /></Field>
      <Field id="sg-days" label={copy.staff.days}><input id="sg-days" type="number" min={1} max={90} required value={form.days} onChange={e => setForm(f => ({ ...f, days: e.target.value }))} /></Field>
      <div className="company-actions"><button className="button button-primary" disabled={busy}>{busy ? copy.staff.giving : copy.staff.give}</button></div>
    </form>
    {message.error && <p className="form-error" role="alert">{message.error}</p>}
    {message.ok && <p className="form-success" role="status">{message.ok}</p>}
    <h4>{copy.staff.list}</h4>
    {grants && !grants.length && <p className="muted">{copy.staff.none}</p>}
    {grants && grants.length > 0 && <ul className="company-grants">{grants.map(g => <li key={g.id}>
      <div><strong>{g.companyName}</strong> <span className={`badge ${g.active ? 'badge-subscribed' : 'badge-unsubscribed'}`}>{g.active ? copy.staff.active : copy.staff.ended}</span><br /><small>{g.reason} · {copy.staff.expires} {formatDate(g.expiresAt)}{g.revokeReason ? ` · ${g.revokeReason}` : ''}</small></div>
      {g.active && (ending?.id === g.id
        ? <form className="company-inline" onSubmit={end}><label htmlFor={'end-' + g.id} className="sr-only">{copy.staff.endReason}</label><input id={'end-' + g.id} required minLength={5} maxLength={500} placeholder={copy.staff.endReason} value={ending.reason} onChange={e => setEnding({ id: g.id, reason: e.target.value })} /><button className="button button-danger" disabled={busy}>{copy.staff.end}</button><button type="button" className="button button-ghost" onClick={() => setEnding(null)}>{copy.cancel}</button></form>
        : <button className="button button-secondary" onClick={() => setEnding({ id: g.id, reason: '' })}>{copy.staff.end}</button>)}
    </li>)}</ul>}
  </section>;
}
