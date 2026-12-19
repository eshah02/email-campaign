import type { Metadata } from 'next';
import { PayTransaction } from '../../../components/billing/pay-transaction';

export const metadata: Metadata = { title: 'Complete payment — EmailGenZ', robots: { index: false } };

/** Paddle's default payment link: Paddle sends buyers here with ?_ptxn=<transaction id> (for example from an emailed invoice). */
export default function PayPage() {
  return <div className="legal-screen"><main className="legal-main"><PayTransaction /></main></div>;
}
