// Plain-language catalogue for the Domain Connection screens. Every check code produced by
// recordChecks() and every blocker code produced by setupReadiness() (sending/domain-setup-readiness.ts)
// has an entry here; a unit test parses the engine source to keep this list complete.
// Technical names (record types, host names) appear only in the record cards and the details panel.

export type Explanation = { title: string; detail: string; fix?: string };

export const CHECK_TEXT: Record<string, Explanation> = {
  OWNERSHIP_FOUND: { title: 'Ownership confirmed', detail: 'We found the ownership record, so we know your company controls this domain.' },
  NOT_CHECKED_YET: { title: 'Not checked yet', detail: 'Add the records below, then select “Check now”.', fix: 'Add the records, then check again.' },
  OWNERSHIP_NOT_VISIBLE: { title: 'Ownership record not found yet', detail: 'We could not see the ownership record yet. New records can take from a few minutes to a few hours to appear.', fix: 'Make sure the ownership record was saved exactly as shown, wait a little, then check again.' },
  DNS_LOOKUP_INCONCLUSIVE: { title: 'We could not check right now', detail: 'The check could not reach your domain’s settings. This does not mean anything is wrong with your records.', fix: 'Wait a few minutes and check again.' },
  PROVIDER_VERIFIED: { title: 'Record confirmed', detail: 'This record is set up correctly.' },
  PROVIDER_PENDING: { title: 'Waiting for this record', detail: 'This record has not been confirmed yet. It can take up to a few hours after you add it.', fix: 'Make sure the record was saved exactly as shown, then check again later.' },
  PROVIDER_TEMPORARY_FAILURE: { title: 'Temporary problem', detail: 'The check for this record had a temporary problem. Nothing needs to change yet.', fix: 'Check again in a few minutes.' },
  PROVIDER_FAILED: { title: 'Record is not correct', detail: 'This record was found but does not match what is needed.', fix: 'Compare the record at your domain provider with the value shown here, correct it, then check again.' },
  SPF_MULTIPLE: { title: 'Two conflicting records found', detail: 'Your domain has more than one record of this kind. Email providers ignore all of them when there is more than one.', fix: 'Combine them into a single record. The details panel shows a suggested combined value. Ask your IT person if you are unsure.' },
  SPF_MERGE_REQUIRED: { title: 'Combine with your existing record', detail: 'Your domain already has a record of this kind for another email service. Adding a second one would break both.', fix: 'Edit the existing record to include the new value instead of adding a new one. A suggested combined value is shown.' },
  DMARC_FOUND: { title: 'Email policy found', detail: 'Your domain has an email policy that tells inboxes how to treat your mail.' },
  DMARC_NOT_FOUND: { title: 'Email policy missing', detail: 'Your domain does not have an email policy yet. Inboxes trust mail more when one exists.', fix: 'Add the email policy record shown below, then check again.' },
  DMARC_INVALID: { title: 'Email policy has a mistake', detail: 'Your domain has an email policy, but it contains a mistake.', fix: 'Ask your IT person to correct the existing policy. Do not add a second policy and do not replace it with a weaker one.' },
  SPF_FOUND: { title: 'Sender permission record found', detail: 'Your domain lists which services may send its email.' },
  SPF_NOT_FOUND: { title: 'Sender permission record missing', detail: 'Your domain does not list which services may send its email.', fix: 'Add the record shown below, then check again.' },
  SPF_INVALID: { title: 'Sender permission record has a mistake', detail: 'The record that lists which services may send your email contains a mistake.', fix: 'Ask your IT person to correct it, then check again.' },
  DKIM_FOUND: { title: 'Signing key found', detail: 'Your domain publishes the key that proves your emails really come from you.' },
  DKIM_NOT_FOUND: { title: 'Signing key missing', detail: 'Your domain does not publish the key that proves your emails come from you.', fix: 'Add the record shown below, then check again.' },
  DKIM_INVALID: { title: 'Signing key has a mistake', detail: 'The signing key record contains a mistake.', fix: 'Ask your IT person to correct it, then check again.' },
};

export const BLOCKER_TEXT: Record<string, Explanation> = {
  DOMAIN_SUSPENDED: { title: 'Domain disconnected', detail: 'This domain is disconnected, so nobody can send from it.', fix: 'Reconnect the domain if your company still uses it.' },
  NEEDS_SUPPORT: { title: 'EmailGenZ support needs to help', detail: 'Something on our side needs attention before setup can continue. Your records are kept.', fix: 'Contact EmailGenZ support and mention this domain.' },
  OWNERSHIP_NOT_VERIFIED: { title: 'Ownership not confirmed yet', detail: 'We have not confirmed that your company controls this domain.', fix: 'Add the ownership record, then check again.' },
  OWNERSHIP_RECORD_MISMATCH: { title: 'Ownership record has the wrong value', detail: 'We found an ownership record, but its value does not match.', fix: 'Replace the value with the one shown here, then check again.' },
  OWNERSHIP_CHALLENGE_CHANGED: { title: 'Ownership record changed', detail: 'The ownership value for this domain was renewed.', fix: 'Update the ownership record to the current value, then check again.' },
  CHECK_STALE: { title: 'Time for a fresh check', detail: 'The last check was more than an hour ago.', fix: 'Select “Check now” to confirm everything is still in place.' },
  PROVIDER_RECORDS_PENDING: { title: 'Waiting for the email records', detail: 'The records that let us send on your behalf have not been confirmed yet.', fix: 'Add the email records shown below. Confirmation can take up to a few hours.' },
  DNS_LOOKUP_INCONCLUSIVE: CHECK_TEXT.DNS_LOOKUP_INCONCLUSIVE,
  DMARC_MISSING: CHECK_TEXT.DMARC_NOT_FOUND,
  DMARC_INVALID: CHECK_TEXT.DMARC_INVALID,
  CONNECTION_NOT_VERIFIED: { title: 'Final connection check pending', detail: 'We still need to finish connecting this domain to the EmailGenZ sending service.', fix: 'Select “Check now” after the records are confirmed.' },
  MAILBOX_NOT_CONFIRMED: { title: 'No confirmed company address yet', detail: 'Create a company address on this domain and confirm its mailbox before anyone can send.', fix: 'Go to Sender addresses after the domain is connected.' },
  METHOD_NOT_ENABLED: { title: 'Sending service not switched on', detail: 'EmailGenZ has not switched on the sending service for this environment yet.', fix: 'Contact EmailGenZ support.' },
  WORKSPACE_NOT_AUTHORIZED: { title: 'Company sending not allowed yet', detail: 'An admin must confirm that your company wants to send email through EmailGenZ.', fix: 'Select “Allow company sending”.' },
  SENDING_PAUSED_PLATFORM: { title: 'Sending is paused by EmailGenZ', detail: 'Sending is paused for safety. Your setup is kept and nothing is sent.', fix: 'No action needed. Sending resumes when EmailGenZ lifts the pause.' },
  SENDING_PAUSED_WORKSPACE: { title: 'Sending is paused for your company', detail: 'Sending was paused for your company. Your setup is kept.', fix: 'Contact EmailGenZ support to review the pause.' },
  PLATFORM_APPROVAL_REQUIRED: { title: 'Automatic sending approval', detail: 'EmailGenZ approves your company for sending automatically when a domain finishes setup and the company Owner has verified their email address.', fix: 'Finish connecting a domain. If this message stays after a domain is connected, contact EmailGenZ support.' },
};

export type SimpleStatus = 'CONNECTED' | 'CHECK_DUE' | 'WAITING' | 'ACTION_NEEDED' | 'NOT_STARTED' | 'NEEDS_SUPPORT' | 'DISCONNECTED';
export const STATUS_TEXT: Record<SimpleStatus, Explanation> = {
  CONNECTED: { title: 'Connected', detail: 'This domain is ready. You can create company addresses on it.' },
  CHECK_DUE: { title: 'Connected, check due', detail: 'This domain was connected. Run a fresh check to confirm it is still set up.' },
  WAITING: { title: 'Waiting for your changes', detail: 'We are waiting for the records you added to appear. This can take up to a few hours.' },
  ACTION_NEEDED: { title: 'Needs attention', detail: 'Something needs to be fixed before this domain can be used.' },
  NOT_STARTED: { title: 'Add the records', detail: 'Add the records below at your domain provider, then select “Check now”.' },
  NEEDS_SUPPORT: { title: 'Waiting for EmailGenZ support', detail: 'Our team needs to help before setup can continue.' },
  DISCONNECTED: { title: 'Disconnected', detail: 'Nobody can send from this domain.' },
};

/** Reduces the engine's stage to the few states an admin needs. */
export function simpleStatus(input: { disabled: boolean; stage: string; domainAuthenticated: boolean; lastCheckedAt: string | Date | null }): SimpleStatus {
  if (input.disabled || input.stage === 'SUSPENDED') return 'DISCONNECTED';
  if (input.stage === 'NEEDS_SUPPORT') return 'NEEDS_SUPPORT';
  if (input.domainAuthenticated || ['READY_TO_SEND', 'AUTHENTICATED_SENDING_PAUSED', 'AUTHENTICATED_NEEDS_SENDER'].includes(input.stage)) return 'CONNECTED';
  if (input.stage === 'NEEDS_FRESH_CHECK') return 'CHECK_DUE';
  if (input.stage === 'WAITING_FOR_DNS') return 'WAITING';
  if (!input.lastCheckedAt) return 'NOT_STARTED';
  return 'ACTION_NEEDED';
}
/** A domain can carry company addresses once it has been connected (a due re-check does not undo that). */
export const usableStatus = (s: SimpleStatus) => s === 'CONNECTED' || s === 'CHECK_DUE';

export const PURPOSE_TEXT: Record<string, string> = {
  ownership: 'Proves your company owns this domain',
  SPF: 'Allows EmailGenZ to send email for your domain',
  DKIM: 'Signs your emails so inboxes know they are genuine',
  'Email authentication': 'Helps inboxes trust email from your domain',
  dmarc: 'Tells inboxes how to treat email from your domain. Add it only if your domain does not already have one.',
};

export const explainCheck = (code: string): Explanation => CHECK_TEXT[code] || { title: 'Status unknown', detail: 'We could not describe this result.', fix: 'Check again, or contact EmailGenZ support if it stays this way.' };
export const explainBlocker = (code: string): Explanation => BLOCKER_TEXT[code] || explainCheck(code);

/** Copyable text an admin can send to the person who manages the domain. No secrets: these records are public by design. */
export function itInstructions(domain: string, records: { type: string; host: string; relativeHost: string; value: string; priority: number | null; purposeText: string }[], provider: { name: string; url: string | null }) {
  const lines = [
    `Hello,`,
    ``,
    `We are connecting ${domain} to EmailGenZ so our company can send email campaigns from it.`,
    `Please add the following records at ${provider.name === 'Your DNS provider' ? 'our domain provider' : provider.name}${provider.url ? ` (${provider.url})` : ''}.`,
    `Some providers want the full host name and some want only the part before ${domain}; both are listed.`,
    ``,
  ];
  records.forEach((r, i) => {
    lines.push(`${i + 1}. ${r.purposeText}`);
    lines.push(`   Type: ${r.type}`);
    lines.push(`   Host (full): ${r.host}`);
    lines.push(`   Host (short): ${r.relativeHost}`);
    lines.push(`   Value: ${r.value}`);
    if (r.priority !== null) lines.push(`   Priority: ${r.priority}`);
    lines.push('');
  });
  lines.push('Important: if the domain already has a record that starts with "v=spf1" or a record at _dmarc, please edit the existing record instead of adding a second one.');
  lines.push('');
  lines.push('Thank you!');
  return lines.join('\n');
}
