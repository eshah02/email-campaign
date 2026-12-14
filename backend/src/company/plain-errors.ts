import { CallHandler, ExecutionContext, HttpException, Injectable, NestInterceptor } from '@nestjs/common';
import { catchError, type Observable } from 'rxjs';
import { companyCopy } from './copy';

// A7 copy review: the company module reuses the individual product's engines. Their refusal messages
// were written for workspaces and technical users. This safety net, applied only to the company
// controller, rewrites any refusal that still uses that wording. Company messages pass through.
const REWRITES: [RegExp, string][] = [
  [/suspended sending for this workspace/i, 'EmailGenZ has paused sending for your company to protect delivery. Please contact EmailGenZ support.'],
  [/domain is disabled/i, 'This domain is disconnected. Reconnect it in Domains first.'],
  [/no longer assigned to you/i, 'This address is no longer assigned to you. Ask a company admin.'],
  [/not an active member of this workspace|Only an active member of this workspace/i, 'This person is not an active member of your company.'],
  [/belongs to a member of this workspace|workspace member'?s|another workspace member/i, 'This address looks like one person’s own mailbox. Create it as that person’s personal address instead.'],
  [/domain ownership first|owned and verified by this workspace|Authorized domains must belong/i, 'Connect this domain in Domains first.'],
  [/authorize external sending/i, 'A company admin must allow company sending in Domains.'],
  [/workspace administrator|workspace Owner or Admin|Owner, Admin or Campaign Manager/i, companyCopy.adminOnly],
  [/Confirm this sender mailbox|mailbox before granting/i, 'Confirm this address before giving anyone access to it.'],
  [/Separation of duties|different reviewer/i, 'Someone else must approve this campaign.'],
  [/Explain the requested changes/i, 'Explain what needs to change.'],
  [/Only a draft or a campaign needing changes can enter review/i, 'Only a draft, or a campaign with requested changes, can be sent for approval.'],
  [/not awaiting review|No pending review/i, 'This campaign is not waiting for approval.'],
  [/cannot be cancelled from this state/i, 'This campaign can no longer be cancelled.'],
  [/Restore this cancelled campaign|historical campaigns are read-only/i, 'This campaign can no longer be changed.'],
  [/active dispatch job|No active dispatch job|Only paused jobs can resume/i, 'This is not possible while the campaign is sending. Pause or cancel it first, or reload the page.'],
  [/not ready to schedule/i, 'This campaign is not ready to schedule. Check the address, the list and the message.'],
  [/schedule time has passed|future (time|schedule)|Save a future schedule/i, 'Choose a time in the future.'],
  [/has no active schedule/i, 'This campaign is not scheduled.'],
  [/Approve the current revision before scheduling/i, companyCopy.needsApprovalFirst],
  [/legacy campaign/i, companyCopy.campaignChanged],
  [/Provide a name and bounded description/i, 'Enter a list name of up to 100 characters.'],
  [/Segment exceeds|Invalid rule|Unsupported field|nonempty AND\/OR|Invalid owner|Invalid tags/i, companyCopy.listInvalid],
  // Contact file import (the shared file reader's messages).
  [/Choose a CSV or XLSX file|File is not an XLSX workbook/i, 'Choose a CSV file or an Excel (.xlsx) file.'],
  [/file over 5 MB|between 1 byte and 5 MB/i, 'The file is empty or larger than 5 MB.'],
  [/CSV must be UTF-8|CSV contains binary data/i, 'This file could not be read as text. In your spreadsheet program, choose “Save as” and pick “CSV UTF-8”.'],
  [/Maximum 10,000 rows|1–10,000 rows|row or column limits/i, 'A file needs a heading row and between 1 and 10,000 people. Split larger files.'],
  [/Maximum 100 columns|column headers/i, 'Every column needs its own heading (up to 100 columns).'],
  [/more columns than the header/i, 'A row has more columns than the heading row. Check for extra commas.'],
  [/Malformed CSV quoting|Unterminated quoted field|Cell exceeds/i, 'This file is not a valid CSV file. Check for stray quotation marks, or save it again from your spreadsheet program.'],
  [/Formula cells/i, 'The file contains formulas. Copy the cells and paste them as values, then try again.'],
  [/XLSX|workbook/i, 'This Excel file could not be read. It may be password-protected or damaged. Save it again, or save it as CSV.'],
  [/cannot contain line breaks/i, 'The subject and sender name must be on one line.'],
  [/(template|personalization|merge) (token|field)|Unsupported token|Unknown token/i, 'Only these personal details can be inserted: {{first_name}}, {{last_name}}, {{company}}, {{email}}.'],
];
const JARGON = /\b(workspace|revision|dispatch|relay|SMTP|Resend|idempotency|segment|DTO|uuid|Prisma)\b|[A-Z]{3,}_[A-Z_]{3,}/i;

export function plainMessage(message: string): string | null {
  for (const [re, text] of REWRITES) if (re.test(message)) return text;
  return JARGON.test(message) ? 'This could not be completed. Please try again, or ask a company admin.' : null;
}

@Injectable()
export class CompanyPlainErrors implements NestInterceptor {
  intercept(_ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(catchError((e: unknown) => {
      if (e instanceof HttpException && e.getStatus() < 500) {
        const r: any = e.getResponse();
        const message = typeof r === 'string' ? r : String(r?.message ?? '');
        const plain = plainMessage(message);
        if (plain) throw new HttpException({ ...(typeof r === 'object' ? r : {}), message: plain, errors: undefined }, e.getStatus());
      }
      throw e;
    }));
  }
}
