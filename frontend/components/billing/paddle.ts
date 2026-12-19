'use client';
// Paddle.js (Paddle Billing v2) overlay checkout. The script is loaded only when a checkout is opened, from Paddle's
// CDN. Paddle.Initialize may run only once per page, so one event handler is registered and each checkout swaps in
// its own listener. Opening a checkout grants nothing: access starts only when the backend has verified the payment
// with Paddle (notification or Refresh).

export type PaddleSetup = { transactionId: string; environment: 'sandbox' | 'production' | null; clientToken: string | null };
export type CheckoutOutcome = 'completed' | 'closed' | 'error';

type PaddleEvent = { name?: string };
type PaddleGlobal = {
  Environment: { set: (env: string) => void };
  Initialize: (options: { token: string; eventCallback?: (event: PaddleEvent) => void }) => void;
  Checkout: { open: (options: Record<string, unknown>) => void; close: () => void };
};
declare global { interface Window { Paddle?: PaddleGlobal } }

export const PADDLE_SCRIPT = 'https://cdn.paddle.com/paddle/v2/paddle.js';
let loading: Promise<PaddleGlobal> | null = null;
let initialisedWith: string | null = null;
let listener: ((event: PaddleEvent) => void) | null = null;

function load(): Promise<PaddleGlobal> {
  if (window.Paddle) return Promise.resolve(window.Paddle);
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = PADDLE_SCRIPT; script.async = true;
    script.onload = () => window.Paddle ? resolve(window.Paddle) : reject(new Error('Checkout could not be loaded.'));
    script.onerror = () => { loading = null; reject(new Error('Checkout could not be loaded. Check your connection and try again.')); };
    document.head.appendChild(script);
  });
  return loading;
}

/** Opens the Paddle overlay for a transaction created by the backend; resolves when the buyer finishes or closes it. */
export async function openPaddleCheckout(setup: PaddleSetup): Promise<CheckoutOutcome> {
  if (!setup.transactionId || !setup.clientToken || !setup.environment) throw new Error('Checkout is not available right now. Please try again later.');
  const paddle = await load();
  if (initialisedWith === null) {
    if (setup.environment === 'sandbox') paddle.Environment.set('sandbox');
    paddle.Initialize({ token: setup.clientToken, eventCallback: event => listener?.(event) });
    initialisedWith = setup.clientToken;
  } else if (initialisedWith !== setup.clientToken) throw new Error('Reload the page to start a new checkout.');
  return new Promise(resolve => {
    // Resolved once: on completion (Paddle then shows its own success screen) or when the buyer closes the overlay.
    // Payment errors are shown inside the overlay, where the buyer can retry or close it.
    let done = false;
    const finish = (outcome: CheckoutOutcome) => { if (!done) { done = true; resolve(outcome); } };
    listener = event => {
      if (event.name === 'checkout.completed') finish('completed');
      if (event.name === 'checkout.closed') { listener = null; finish('closed'); }
    };
    paddle.Checkout.open({ transactionId: setup.transactionId, settings: { displayMode: 'overlay', variant: 'one-page', showAddDiscounts: false } });
  });
}
