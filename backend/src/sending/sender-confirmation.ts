// Sender mailbox confirmation is the ONLY delivery that may bypass the
// environment-level campaign suspension (CAMPAIGN_SENDING_SUSPENDED), and only
// when an operator explicitly sets SENDER_CONFIRMATION_DURING_SUSPENSION=true.
// The bypass is limited to managed/API Resend connections, which submit a
// single self-addressed message (see ResendCampaignAdapter.confirm).
//
// Campaign, automation, experiment and scheduled dispatch never use this
// module: SendingService.problems() reads CAMPAIGN_SENDING_SUSPENDED directly.
// The database platform kill switch and workspace suspension always block.

type Env = Record<string, string | undefined>;

export function senderConfirmationOptIn(mode: string, env: Env = process.env) {
  return mode === 'RESEND' && env.SENDER_CONFIRMATION_DURING_SUSPENSION === 'true';
}

export function confirmationSuspension(input: { mode: string; platformControlSuspended: boolean; workspaceSuspended: boolean }, env: Env = process.env): string | null {
  if (input.platformControlSuspended) return 'Sending is paused platform-wide. Mailbox confirmation is unavailable.';
  if (input.workspaceSuspended) return 'Sending is paused for this workspace. Mailbox confirmation is unavailable.';
  if (env.CAMPAIGN_SENDING_SUSPENDED === 'true' && !senderConfirmationOptIn(input.mode, env)) return 'Campaign sending is suspended, and mailbox confirmation during the suspension has not been enabled by the platform administrator.';
  return null;
}

export type SenderConfirmationInput = {
  sender: { disabledAt: Date | null };
  domain: { domain: string; status: string; disabledAt: Date | null } | null;
  relay: { mode: string; enabled: boolean; status: string; version: number; testedVersion: number | null; allowedDomains: string[]; providerReference: string } | null;
  settings: { configured: boolean; smtpEnabled: boolean; suspended: boolean; platformControlSuspended: boolean; platformApproved?: boolean };
};

// Availability shown in the UI. It mirrors requestConfirmation(), which
// re-checks every condition itself at request time and again at delivery.
export function senderConfirmationBlock(i: SenderConfirmationInput, env: Env = process.env): string | null {
  const { relay, domain } = i;
  if (i.sender.disabledAt) return 'This sender identity is disabled.';
  if (!relay || relay.mode === 'GMAIL' || !domain || domain.status !== 'VERIFIED' || domain.disabledAt) return 'A verified owned domain and configured connection are required.';
  if (!relay.enabled || relay.testedVersion !== relay.version || !['CONNECTED', 'LOCAL_CAPTURE'].includes(relay.status)) return 'Test this connection successfully first.';
  if (['SMTP', 'RESEND'].includes(relay.mode) && (!i.settings.configured || !relay.allowedDomains.includes(domain.domain) || !relay.providerReference)) return 'External sending and provider authorization must be explicitly configured by the platform administrator.';
  if (!i.settings.configured) return 'Sending has not been configured by the platform administrator.';
  if (!i.settings.smtpEnabled) return 'Your workspace administrator must authorize external sending.';
  if (relay.mode === 'RESEND' && !i.settings.platformApproved) return 'This workspace is not approved to send through EmailGenZ yet. Approval is automatic once a domain completes setup in Domain Sending and the workspace Owner’s email address is verified. If EmailGenZ withdrew approval, contact support.';
  const suspension = confirmationSuspension({ mode: relay.mode, platformControlSuspended: i.settings.platformControlSuspended, workspaceSuspended: i.settings.suspended }, env);
  if (suspension) return suspension;
  if (relay.mode === 'RESEND' && env.ENABLE_RESEND_CAMPAIGNS !== 'true') return 'Resend sending has not been activated by the platform administrator.';
  return null;
}
