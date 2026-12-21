'use client';
import { useEffect, useState } from 'react';
import { openPaddleCheckout, type PaddleSetup } from './paddle';

const TXN = /^txn_[a-z0-9]{26}$/;
type State = 'loading' | 'invalid' | 'unavailable' | 'open' | 'completed' | 'closed' | 'error';
const TEXT: Record<State, string> = {
  loading: 'Opening secure payment…',
  invalid: 'This payment link is not valid. Open Billing in EmailGenZ to see your invoices and plans.',
  unavailable: 'Payments are not available right now. Please try again later.',
  open: 'Complete the payment in the secure checkout window.',
  completed: 'Thank you. Your payment was received; your plan updates in EmailGenZ within a few moments.',
  closed: 'The payment was not completed. You can reopen the checkout or return to EmailGenZ.',
  error: 'The checkout could not be opened. Please try again.',
};

/** Opens the Paddle checkout for the transaction named in the link. It grants nothing by itself: access changes only
 *  after the backend has verified the payment with Paddle. */
export function PayTransaction() {
  const [state, setState] = useState<State>('loading');
  const [txn, setTxn] = useState('');
  async function open(transactionId: string) {
    setState('loading');
    try {
      const res = await fetch('/api/billing/client-config', { credentials: 'same-origin' });
      const config = res.ok ? await res.json() as { available?: boolean } & Omit<PaddleSetup, 'transactionId'> : null;
      if (!config?.available || !config.clientToken || !config.environment) { setState('unavailable'); return; }
      setState('open');
      const outcome = await openPaddleCheckout({ transactionId, environment: config.environment, clientToken: config.clientToken });
      setState(outcome);
    } catch { setState('error'); }
  }
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('_ptxn') || '';
    if (!TXN.test(id)) { setState('invalid'); return; }
    setTxn(id); void open(id);
  }, []);
  return <section className="legal-article" aria-labelledby="pay-title">
    <h1 id="pay-title">Complete payment</h1>
    <p role="status">{TEXT[state]}</p>
    <p>{(state === 'closed' || state === 'error') && txn && <><button type="button" className="button button-primary" onClick={() => open(txn)}>Reopen checkout</button>{' '}</>}
      <a className="button button-secondary" href="/#billing">Return to EmailGenZ</a></p>
  </section>;
}
