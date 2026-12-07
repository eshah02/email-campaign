import { HttpException } from '@nestjs/common';

const guidance:Record<string,string>={
  SENDER_CLASSIFICATION_REQUIRED:'This sender has not been classified as a personal or shared mailbox for its current address. A workspace Owner or Admin must classify it in Sending infrastructure before anyone can be authorized to send from it.',
  SENDER_NOT_AUTHORIZED_FOR_ACTOR:'You are not authorized to send as this sender identity. Ask a workspace Owner or Admin to grant you access to it in Sending infrastructure, or choose a sender you are authorized to use.',
  GOOGLE_CONNECTION_NOT_OWNED:'Only the person who connected this Google account can send through it. Ask them to send this campaign, or connect your own Google account.',
  RESEND_CONNECTION_TEST_REQUIRED:'Test the current Resend HTTPS connection in Sending infrastructure. Its domain UUID/name must match a verified sending domain; the key needs domain-read permission. Tests expire after 24 hours.',
  RESEND_CAMPAIGNS_DISABLED:'Resend HTTPS campaigns require explicit backend enablement and a signed Resend webhook configuration.',
  APPROVAL_REQUIRED:'Save the campaign, request approval in Review, then have an authorized reviewer approve this exact revision. Saving further edits requires new approval.',
  SAVE_NEW_REVISION_WITH_AUDIENCE:'Select an audience segment, save a new revision and approve it to freeze its audience rules.',
  SENDER_CONNECTION_REQUIRED:'Select a sender identity linked to a successfully tested connection in Sending infrastructure, then save and approve the campaign.',
  SENDER_IDENTIFICATION_REQUIRED:'Set the campaign From name and the selected sender identity postal address, then save and approve the campaign.',
  SENDER_CHANGED_SAVE_AND_REAPPROVE:'The sender changed after this revision was saved. Save a new revision and obtain approval again.',
  UNSUBSCRIBE_CONTENT_REQUIRED:'Add the unsubscribe block in Design, save the campaign and approve the new revision.',
  CAMPAIGN_CONTENT_INVALID:'Review and correct the campaign Design, then save and approve a valid new revision.',
  REPLY_TO_INVALID:'Correct the Reply-to address in Sender, then save and approve the new revision.',
  EXTERNAL_SENDING_DISABLED:'An administrator must review backend campaign-sending configuration and explicitly authorize external campaign sending in this workspace. Transactional signup emails do not enable campaign sending.',
  RELAY_TEST_REQUIRED:'Test the current SMTP connection successfully in Sending infrastructure; tests must be less than 24 hours old.',
  RELAY_CONFIGURATION_CHANGED:'The connection changed or was not tested at its current version. Test it and review sender confirmation before dispatch.',
  MAILBOX_CONFIRMATION_REQUIRED:'Request sender confirmation through the tested connection and confirm the message in that sender mailbox.',
  DOMAIN_NOT_OWNED:'Verify the selected sender domain ownership in Sending infrastructure.',
  DOMAIN_REVERIFY_REQUIRED:'Publish and verify the current EmailGenZ domain ownership challenge.',
  PROVIDER_SENDER_AUTHORIZATION_REQUIRED:'Authorize this sender domain with the SMTP provider and record its authorization reference and DKIM attestation.',
  DNS_RECHECK_REQUIRED:'Recheck sender domain DNS in Sending infrastructure; dispatch requires a check less than one hour old.',
  PROVIDER_AUTHENTICATION_REQUIRED:'The provider reports required sending records as unverified. Check the domain records and retest its connection; do not add an unrelated SPF record.',
  DNS_AUTHENTICATION_NEEDS_REVIEW:'Review the selected provider authentication evidence and published DMARC policy in Sending infrastructure. A generic From-domain SPF TXT probe is not required by every provider. DNS publication does not prove message alignment or delivery.',
  PUBLIC_HTTPS_UNSUBSCRIBE_ORIGIN_REQUIRED:'Configure SENDING_PUBLIC_BASE_URL as the public HTTPS EmailGenZ origin; unsubscribe links must be reachable.',
  PLATFORM_SUSPENDED:'A platform sending suspension must be reviewed by an authorized administrator before sending.',
  WORKSPACE_SUSPENDED:'Review workspace sending health and remediate the suspension before an administrator clears it.',
  PLATFORM_APPROVAL_REQUIRED:'This workspace is awaiting EmailGenZ approval before it can send campaigns through Resend.',
  DISPATCH_GATE_STOPPED:'A safety check stopped this message just before submission. Nothing was sent; it stays queued.',
  APPROVAL_INVALIDATED:'Approve the current revision again; the saved approval no longer matches.',
  APPROVER_AUTHORIZATION_REVOKED:'An active Owner, Admin or Campaign Manager must approve this revision.',
  DISPATCH_AUTHORIZATION_REVOKED:'An active Owner, Admin or Campaign Manager must dispatch this campaign.',
  SEPARATION_OF_DUTIES:'A different authorized contributor must approve this revision under workspace policy.',
  DAILY_SUBMISSION_LIMIT_REACHED:'Wait for the configured daily allowance to reset before resuming.',
  COMPANY_LIST_UNSCOPED:'This company campaign uses a recipient list that is not limited to one person’s contacts. Choose one of the company recipient lists and save the campaign again.',
  COMPANY_PLAN_REQUIRED:'This company needs a Company Plan or early access with sending included before it can send campaigns.',
  COMPANY_DAILY_LIMIT_REACHED:'The company has reached its daily sending limit. Resume after the limit resets.',
  COMPANY_MONTHLY_LIMIT_REACHED:'The company has reached its 30-day sending limit. Resume after the limit resets.',
  EMPLOYEE_DAILY_LIMIT_REACHED:'The person who sent this campaign has reached their daily sending limit. Resume after the limit resets.',
  EMPLOYEE_MONTHLY_LIMIT_REACHED:'The person who sent this campaign has reached their 30-day sending limit. Resume after the limit resets.',
};
export function dispatchIssues(codes:string[]){return [...new Set(codes)].map(code=>({code,message:guidance[code]||code.replaceAll('_',' ').toLowerCase()}));}
export function dispatchBlocked(codes:string[],action:'Dispatch'|'Resume'='Dispatch'):never{
  const errors=dispatchIssues(codes);
  throw new HttpException({code:'DISPATCH_BLOCKED',message:action+' blocked: '+errors.map(e=>e.code+': '+e.message).join('; '),errors},400);
}
