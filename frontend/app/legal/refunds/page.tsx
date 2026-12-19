import type { Metadata } from 'next';
import { ContactLine, LegalPage } from '../../../components/legal/legal-layout';
import { LEGAL_FACTS } from '../../../lib/legal';

export const metadata: Metadata = { title: 'Refund & Cancellation Policy — EmailGenZ' };

export default function Refunds() {
  const days = LEGAL_FACTS.refundWindowDays;
  return <LegalPage slug="refunds" title="Refund & Cancellation Policy" summary="How to cancel an EmailGenZ subscription, what happens to your access, and how refunds are handled.">
    <h2>1. Subscriptions</h2>
    <p>Paid plans are monthly subscriptions, billed in advance, that renew automatically at the end of each billing period. The price and what is included are shown before you pay.</p>

    <h2>2. Cancelling</h2>
    <ul>
      <li>You can cancel at any time from the Billing page in your workspace. Only the workspace Owner (or, for Company &amp; Team plans, the company Owner) can manage billing.</li>
      <li>Cancellation stops future renewals. Your paid features stay available until the end of the period you have already paid for, then the plan ends and its limits no longer apply.</li>
      <li>Cancelling does not delete your workspace, contacts or campaigns.</li>
    </ul>

    <h2>3. Refunds</h2>
    <p>Orders are processed by our reseller Paddle.com, the Merchant of Record, which issues any refund to the original payment method.</p>
    {days === null
      ? <p>We have not published a refund window beyond your statutory rights. To ask for a refund, contact <ContactLine /> or Paddle through the link on your receipt, with your order details.</p>
      : <p>If you are not satisfied with your first purchase of a plan, you can request a full refund within {days} days of that payment by contacting <ContactLine /> or Paddle through the link on your receipt.</p>}
    <p>If you are a consumer and the law of your country gives you a right to withdraw from or cancel a purchase, nothing in this policy limits that right.</p>

    <h2>4. Failed payments</h2>
    <p>If a renewal payment fails, the payment provider will retry and ask you to update your payment method. Until payment succeeds, paid features may be limited. If payment does not succeed, the subscription ends.</p>

    <h2>5. Changing plans</h2>
    <p>When you move to a different plan, the price difference for the current period is calculated and shown before you confirm.</p>

    <h2>6. Contact</h2>
    <p>Billing questions: <ContactLine />.</p>
  </LegalPage>;
}
