'use client';
import { useCallback, useEffect, useState } from 'react';
import { Icon } from '../ui/primitives';
import { BillingState, Invoice, Plan, PlanChangePreview, PRODUCT_NAMES, Subscription, billingErrorText, fmtDate, methodLine, money, planPrice, renewsOrEnds, safeLink, safeRedirect, subscriptionStatus } from './billing-core';
import { openPaddleCheckout, type PaddleSetup } from './paddle';
import { LEGAL_VERSION } from '../../lib/legal';

export type BillingCall = <T = any>(path: string, init?: RequestInit) => Promise<T>;
type Props = { kind: 'workspace' | 'company'; id: string; call: BillingCall; checkout?: string; seatsUsed?: number | null };

const post = (body?: unknown): RequestInit => ({ method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const METHODS = [['DOMAIN', 'Domain Sending'], ['MANAGED', 'Managed Sending'], ['GOOGLE', 'Google Sending']] as const;

/** Plans, subscriptions, sending-method sources and invoices for one workspace or company. Only the Owner changes anything. */
export function BillingView({ kind, id, call, checkout, seatsUsed }: Props) {
  const noun = kind === 'company' ? 'company' : 'workspace';
  const base = kind === 'company' ? `/company/${id}/billing` : `/workspaces/${id}/billing`;
  const [plans, setPlans] = useState<{ billingEnabled: boolean; plans: Plan[] } | null>(null);
  const [state, setState] = useState<BillingState | null>(null);
  const [invoices, setInvoices] = useState<Invoice[] | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [checkoutNote, setCheckoutNote] = useState(checkout || '');
  const [accepted, setAccepted] = useState(false);
  const [confirming, setConfirming] = useState<{ sub: Subscription; action: 'CANCEL' | 'CHANGE'; product?: string; preview?: PlanChangePreview } | null>(null);

  const load = useCallback(async () => {
    setLoadError(''); setForbidden(false);
    try {
      const catalogue = await call<{ billingEnabled: boolean; plans: Plan[] }>('/billing/plans');
      setPlans(catalogue);
      try {
        setState(await call<BillingState>(base));
        call<{ invoices: Invoice[] }>(`${base}/invoices`).then(r => setInvoices(r.invoices || [])).catch(() => setInvoices([]));
      } catch (e) {
        if ((e as { code?: string }).code === 'BILLING_VIEW_NOT_ALLOWED') { setForbidden(true); setState(null); } else throw e;
      }
    } catch (e) { setLoadError(billingErrorText(e, noun)); }
  }, [call, base, noun]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setCheckoutNote(checkout || ''); }, [checkout]);

  async function go(key: string, path: string, body?: unknown) {
    setBusy(key); setError(''); setNotice('');
    try {
      const result = await call<{ url?: string }>(`${base}${path}`, post(body));
      const target = safeRedirect(result.url);
      if (!target) throw new Error('Billing did not return a safe link. Please try again.');
      window.location.assign(target);
    } catch (e) { setError(billingErrorText(e, noun)); setBusy(''); }
  }
  async function sync() {
    setBusy('sync'); setError(''); setNotice('');
    try { await call(`${base}/sync`, post()); await load(); setNotice('Billing refreshed.'); }
    catch (e) { setError(billingErrorText(e, noun)); } finally { setBusy(''); }
  }
  /** Paddle overlay checkout. The plan becomes active only once the backend has verified the payment with Paddle. */
  async function buy(plan: Plan) {
    if (!accepted) { setError('Accept the Terms of Service and the Refund & Cancellation Policy to subscribe.'); return; }
    setBusy(`buy-${plan.product}`); setError(''); setNotice('');
    try {
      const setup = await call<PaddleSetup>(`${base}/checkout`, post({ product: plan.product, acceptTerms: true, legalVersion: LEGAL_VERSION }));
      const outcome = await openPaddleCheckout(setup);
      if (outcome !== 'completed') { setCheckoutNote('cancelled'); return; }
      setCheckoutNote('success');
      // The payment notification usually arrives within seconds; re-read a few times, then leave Refresh to the Owner.
      for (let i = 0; i < 5; i++) {
        await new Promise(r => setTimeout(r, 2000));
        try { await call(`${base}/sync`, post()); } catch { /* the notification will still update billing */ }
        const next = await call<BillingState>(base).catch(() => null);
        if (next) setState(next);
        if (next?.subscriptions.some(s => s.product === plan.product && s.paid)) { setCheckoutNote(''); setNotice(`${plan.name} is active.`); break; }
      }
    } catch (e) { setError(billingErrorText(e, noun)); } finally { setBusy(''); }
  }
  async function manage(sub: Subscription, action: 'CANCEL' | 'RESUME' | 'CHANGE', product?: string, confirmed = false) {
    setError(''); setNotice('');
    if (!confirmed && action !== 'RESUME') {
      if (action === 'CHANGE') {
        setBusy(`preview-${sub.id}`);
        try { setConfirming({ sub, action, product, preview: await call<PlanChangePreview>(`${base}/change-plan`, post({ subscriptionId: sub.id, product, preview: true })) }); }
        catch (e) { setError(billingErrorText(e, noun)); } finally { setBusy(''); }
      } else setConfirming({ sub, action });
      return;
    }
    setBusy(`${action}-${sub.id}`);
    try {
      if (action === 'CANCEL') await call(`${base}/cancel`, post({ subscriptionId: sub.id }));
      if (action === 'RESUME') await call(`${base}/resume`, post({ subscriptionId: sub.id }));
      if (action === 'CHANGE') await call(`${base}/change-plan`, post({ subscriptionId: sub.id, product }));
      setConfirming(null); await load();
      setNotice(action === 'CANCEL' ? `${sub.name} will end on ${fmtDate(sub.currentPeriodEnd)}. It stays active until then.` : action === 'RESUME' ? `${sub.name} will keep renewing.` : `Your plan is now ${PRODUCT_NAMES[product!] || product}.`);
    } catch (e) { setError(billingErrorText(e, noun)); } finally { setBusy(''); }
  }
  async function download(inv: Invoice) {
    setBusy(`pdf-${inv.id}`); setError('');
    try { const r = await call<{ url: string }>(`${base}/invoices/${inv.id}/pdf`); const url = safeLink(r.url); if (!url) throw new Error('The invoice is not available yet.'); window.open(url, '_blank', 'noopener'); }
    catch (e) { setError(billingErrorText(e, noun)); } finally { setBusy(''); }
  }

  if (loadError) return <section className="panel billing-panel" role="alert"><p>{loadError}</p><button className="button button-secondary" onClick={load}>Try again</button></section>;
  if (!plans) return <div className="billing-loading" role="status">Loading plans…</div>;

  const owner = !!state?.canManage;
  const visible = plans.plans.filter(p => kind === 'company' ? p.company : true).sort((a, b) => Number(a.company) - Number(b.company));
  const individual = visible.filter(p => !p.company), company = visible.filter(p => p.company);
  const enabled = plans.billingEnabled && (state?.billingEnabled ?? true);
  const live = (state?.subscriptions || []).filter(s => ['ACTIVE', 'TRIALING', 'PAST_DUE'].includes(s.status));
  const entitlements = state?.entitlements;
  const limit = entitlements?.company?.memberLimit;

  const card = (plan: Plan) => {
    const mine = live.find(s => s.product === plan.product);
    const methodKey = plan.product === 'GOOGLE' || plan.product === 'DOMAIN' || plan.product === 'MANAGED' ? plan.product : null;
    const sources = methodKey ? entitlements?.methods[methodKey]?.sources || [] : [];
    const viaOther = !mine && sources.length > 0 && !sources.some(s => s.kind === 'STANDALONE') ? methodLine(entitlements?.methods[methodKey!], plan.name) : null;
    const purchasable = !state?.purchasable || state.purchasable.includes(plan.product);
    const price = planPrice(plan);
    return <article key={plan.product} className={`panel billing-plan${plan.comingSoon ? ' billing-plan-soon' : ''}${mine ? ' is-current' : ''}`} aria-labelledby={`plan-${plan.product}`}>
      <header>
        <h4 id={`plan-${plan.product}`}>{plan.name}</h4>
        {plan.comingSoon ? <span className="badge badge-pending">Coming soon</span> : mine ? <span className={`badge ${mine.status === 'PAST_DUE' ? 'badge-unsubscribed' : 'badge-subscribed'}`}>{mine.status === 'PAST_DUE' ? 'Payment failed' : 'Current plan'}</span> : null}
      </header>
      <p className="billing-price">{plan.comingSoon && plan.amount === null ? <span className="muted">Pricing announced at launch</span> : !price ? <span className="muted">Price unavailable</span> : <><strong>{price.text}</strong><span> / {price.interval}</span></>}</p>
      <p className="billing-summary">{plan.summary}</p>
      {plan.includes.length > 0 && <ul className="billing-points" aria-label={`${plan.name} includes`}>{plan.includes.map(item => <li key={item}><Icon name="check" /><span>{item}</span></li>)}</ul>}
      {plan.bonus.length > 0 && <ul className="billing-points billing-bonus" aria-label={`${plan.name} also includes`}>{plan.bonus.map(item => <li key={item}><Icon name="check" /><span><strong>{item}</strong> — Included, so you never pay twice for it.</span></li>)}</ul>}
      {plan.memberLimit !== undefined && <p className="muted billing-members">{plan.memberLimit === null ? 'Unlimited members' : `Up to ${plan.memberLimit} members`}</p>}
      {viaOther && <p className="billing-note" role="note">{viaOther.sources.join(' and ')} already covers {plan.name}.</p>}
      <div className="billing-plan-action">
        {plan.comingSoon ? <p className="muted">Coming soon — not available to buy yet.</p>
          // A Company plan buys a new company. Offered here to the workspace Owner, like the other plans: Subscribe opens the
          // company purchase wizard with this plan chosen, which collects the company's name, then runs the same Paddle
          // checkout and error handling. Anyone can still buy from the Company workspace page, as before.
          : plan.company && kind === 'workspace' ? (!enabled ? <p className="muted">Billing is not turned on yet.</p>
            : !owner ? <p className="muted">Only the {noun} Owner can subscribe.</p>
            : !(plan.available || (state?.onSale && plan.amount !== null)) ? <p className="muted">Not available to buy right now.</p>
            : <><button className="button button-primary" disabled={!!busy} aria-label={`Subscribe to ${plan.name}`} onClick={() => { window.location.hash = `company?plan=${plan.product}`; }}>Subscribe</button>
              <p className="muted billing-company-hint">Creates a new company: you name it next, then pay. To add a plan to a company you already have, <a href="#company">open the Company workspace</a>.</p></>)
          : mine ? <p className="muted">{subscriptionStatus(mine).note || 'You are subscribed to this plan.'}</p>
          : plan.company && live.some(s => s.product === 'COMPANY_STANDARD' || s.product === 'COMPANY_UNLIMITED') ? <p className="muted">To switch Company plans, use Change plan under My subscriptions.</p>
          : !enabled ? <p className="muted">Billing is not turned on yet.</p>
          : !owner ? <p className="muted">Only the {noun} Owner can subscribe.</p>
          : !(plan.available || (state?.onSale && plan.amount !== null)) || !purchasable ? <p className="muted">Not available to buy right now.</p>
          : <button className="button button-primary" disabled={!!busy} aria-label={`Subscribe to ${plan.name}`} onClick={() => buy(plan)}>{busy === `buy-${plan.product}` ? 'Opening checkout…' : 'Subscribe'}</button>}
      </div>
    </article>;
  };

  return <section className="billing" aria-label="Plans and billing" aria-busy={!!busy}>
    {checkoutNote === 'success' && <div className="flash-message flash-success" role="status"><span>Thanks — your plan activates as soon as the payment is confirmed (usually a few seconds).{' '}<button className="button button-quiet" disabled={!!busy} onClick={() => { setCheckoutNote(''); sync(); }}>Refresh now</button></span><button aria-label="Dismiss message" onClick={() => setCheckoutNote('')}><Icon name="close" /></button></div>}
    {checkoutNote === 'cancelled' && <div className="flash-message" role="status"><span>Checkout was cancelled. You have not been charged.</span><button aria-label="Dismiss message" onClick={() => setCheckoutNote('')}><Icon name="close" /></button></div>}
    {error && <div className="flash-message flash-error" role="alert">{error}<button aria-label="Dismiss message" onClick={() => setError('')}><Icon name="close" /></button></div>}
    {notice && <div className="flash-message flash-success" role="status">{notice}<button aria-label="Dismiss message" onClick={() => setNotice('')}><Icon name="close" /></button></div>}
    <p className="billing-lede">You can explore everything in EmailGenZ without a subscription. A plan is only needed to actually send campaigns.</p>
    {!enabled && <div className="billing-note panel" role="note"><Icon name="shield" /><span>Billing is not turned on for this platform yet, so plans cannot be bought.</span></div>}
    {forbidden && <section className="panel billing-panel" role="note"><h3>Billing is limited to Owners and Admins</h3><p>Only the {noun} Owner or an Admin can view billing. Ask them if you need a plan.</p></section>}

    {state && <div className="billing-actions">
      {owner ? <>
        <button className="button button-secondary" disabled={!!busy || !state.hasBillingAccount} aria-describedby={!state.hasBillingAccount ? 'billing-manage-hint' : undefined} onClick={() => go('portal', '/portal')}>{busy === 'portal' ? 'Opening…' : 'Manage billing'}</button>
        <button className="button button-quiet" disabled={!!busy} onClick={sync}><Icon name="refresh" />{busy === 'sync' ? 'Refreshing…' : 'Refresh billing'}</button>
        {!state.hasBillingAccount && <small id="billing-manage-hint" className="muted">Manage billing is available after your first subscription.</small>}
      </> : <>
        <button className="button button-quiet" disabled={!!busy} onClick={load}><Icon name="refresh" />Refresh</button>
        <small className="muted">Only the {noun} Owner can subscribe, change or cancel plans. You can view billing here.</small>
      </>}
    </div>}

    {state && <section className="panel billing-panel" aria-labelledby="billing-methods-title">
      <h3 id="billing-methods-title">Your sending methods</h3>
      <ul className="billing-sources">{METHODS.map(([key, label]) => { const line = methodLine(entitlements?.methods[key], label); return <li key={key} className={line.active ? 'on' : ''}><Icon name={line.active ? 'check' : 'close'} /><span>{line.text}</span></li>; })}</ul>
      {kind === 'company' && <p className="muted billing-seats">{limit === null || limit === undefined ? (entitlements?.company?.active ? 'Members: unlimited.' : 'Members: no company plan is active.') : `Members: ${seatsUsed ?? '—'} of ${limit} used.`}</p>}
    </section>}

    <section className="panel billing-panel" aria-labelledby="billing-plans-title">
      <h3 id="billing-plans-title">Plans</h3>
      <p className="muted">Prices are monthly. Domain, Managed and Company plans include Google Sending, so you never pay twice for Google.</p>
      {owner && enabled && state?.onSale && <label className="billing-terms"><input type="checkbox" checked={accepted} onChange={e => setAccepted(e.target.checked)} /><span>I agree to the <a href="/legal/terms" target="_blank" rel="noopener">Terms of Service</a>, the <a href="/legal/refunds" target="_blank" rel="noopener">Refund &amp; Cancellation Policy</a> and the <a href="/legal/acceptable-use" target="_blank" rel="noopener">Acceptable Use Policy</a>. Plans renew monthly until cancelled. Payments are processed by Paddle.com, our Merchant of Record.</span></label>}
      {individual.length > 0 && <div className="billing-grid">{individual.map(card)}</div>}
      {company.length > 0 && <>{kind === 'workspace' && <h4 className="billing-subhead">Company plans</h4>}<div className="billing-grid">{company.map(card)}</div></>}
    </section>

    {state && <section className="panel billing-panel" aria-labelledby="billing-subs-title">
      <h3 id="billing-subs-title">My subscriptions</h3>
      {!state.subscriptions.length ? <p className="muted">You have no subscriptions yet. Choose a plan above when you are ready to send.</p> :
        <div className="table-wrap"><table className="data-table"><caption className="sr-only">Subscriptions</caption><thead><tr><th scope="col">Subscription</th><th scope="col">Status</th><th scope="col">Renews / ends</th><th scope="col">Included</th>{owner && <th scope="col">Actions</th>}</tr></thead>
          <tbody>{state.subscriptions.map(s => { const st = subscriptionStatus(s); return <tr key={s.id}>
            <td data-label="Subscription"><strong>{s.name || PRODUCT_NAMES[s.product]}</strong></td>
            <td data-label="Status"><span className={`badge ${st.tone === 'ok' ? 'badge-subscribed' : st.tone === 'warn' ? 'badge-unsubscribed' : 'badge-pending'}`}>{st.label}</span>{st.note && <small className="billing-cell-note">{st.note}</small>}</td>
            <td data-label="Renews / ends">{renewsOrEnds(s)}</td>
            <td data-label="Included">{s.includes.length ? s.includes.join(', ') : '—'}</td>
            {owner && <td data-label="Actions" className="billing-sub-actions">{(s.actions || []).map(action => action === 'CANCEL' ? <button key={action} className="button button-quiet" disabled={!!busy} onClick={() => manage(s, 'CANCEL')}>Cancel</button>
              : action === 'RESUME' ? <button key={action} className="button button-secondary" disabled={!!busy} onClick={() => manage(s, 'RESUME')}>{busy === `RESUME-${s.id}` ? 'Saving…' : 'Keep subscription'}</button>
              : <button key={action} className="button button-secondary" disabled={!!busy} onClick={() => manage(s, 'CHANGE', action.replace('CHANGE_TO_', ''))}>{busy === `preview-${s.id}` ? 'Checking price…' : `Change to ${PRODUCT_NAMES[action.replace('CHANGE_TO_', '')]}`}</button>)}{!(s.actions || []).length && '—'}</td>}</tr>; })}</tbody></table></div>}
      {confirming && <div className="billing-confirm panel" role="alertdialog" aria-labelledby="billing-confirm-title">
        <h4 id="billing-confirm-title">{confirming.action === 'CANCEL' ? `Cancel ${confirming.sub.name}?` : `Change to ${PRODUCT_NAMES[confirming.product!]}?`}</h4>
        {confirming.action === 'CANCEL'
          ? <p>Your plan stays active until {fmtDate(confirming.sub.currentPeriodEnd)}, then it ends and stops renewing. You will not be charged again. You can keep it any time before then.</p>
          : confirming.preview && <p>{confirming.preview.upgrade ? <>You will be charged <strong>{money(confirming.preview.chargeNow, confirming.preview.currency)}</strong> now for the rest of this period.</> : <>The change applies now; the difference is credited on your next bill.</>}{confirming.preview.nextAmount !== null && <> From {fmtDate(confirming.preview.nextBilledAt)} you pay {money(confirming.preview.nextAmount, confirming.preview.currency)} per month.</>}</p>}
        <div className="billing-confirm-actions">
          <button className={`button ${confirming.action === 'CANCEL' ? 'button-danger' : 'button-primary'}`} disabled={!!busy} onClick={() => manage(confirming.sub, confirming.action, confirming.product, true)}>{busy ? 'Saving…' : confirming.action === 'CANCEL' ? 'Cancel at period end' : 'Confirm change'}</button>
          <button className="button button-quiet" disabled={!!busy} onClick={() => setConfirming(null)}>Go back</button>
        </div>
      </div>}
    </section>}

    {state && invoices && <section className="panel billing-panel" aria-labelledby="billing-invoices-title">
      <h3 id="billing-invoices-title">Invoices</h3>
      {!invoices.length ? <p className="muted">No invoices yet.</p> :
        <div className="table-wrap"><table className="data-table"><caption className="sr-only">Invoices</caption><thead><tr><th scope="col">Invoice</th><th scope="col">Date</th><th scope="col">Amount</th><th scope="col">Status</th><th scope="col">PDF</th></tr></thead>
          <tbody>{invoices.map(inv => { const label = inv.number || inv.description || 'Payment'; return <tr key={inv.id}>
            <td data-label="Invoice">{label}{inv.number && inv.description ? <small className="billing-cell-note">{inv.description}</small> : null}</td>
            <td data-label="Date">{fmtDate(inv.created)}</td>
            <td data-label="Amount">{money(inv.amount, inv.currency)}</td>
            <td data-label="Status">{inv.status ? inv.status.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase()) : '—'}</td>
            <td data-label="PDF">{inv.invoiceAvailable ? <button className="button button-quiet" disabled={!!busy} aria-label={`Download ${label} as PDF`} onClick={() => download(inv)}>{busy === `pdf-${inv.id}` ? 'Opening…' : 'Download'}</button> : '—'}</td></tr>; })}</tbody></table></div>}
    </section>}
    <p className="billing-legal muted">Subscriptions renew monthly until cancelled. See the <a href="/legal/terms" target="_blank" rel="noopener">Terms of Service</a> and the <a href="/legal/refunds" target="_blank" rel="noopener">Refund &amp; Cancellation Policy</a>.</p>
  </section>;
}
