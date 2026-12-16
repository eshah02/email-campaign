'use client';
import { api } from '../../lib/api';
import { BillingView } from './billing-view';

/** "Plans & billing" for an individual workspace. Owners buy and manage; Admins view; others get a friendly explanation. */
export function BillingPage({ workspaceId, checkout }: { workspaceId: string; checkout?: string }) {
  return <BillingView kind="workspace" id={workspaceId} call={api} checkout={checkout} />;
}
