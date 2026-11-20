import { Injectable } from '@nestjs/common';
import type { SendMailOptions } from 'nodemailer';
import { GmailAdapter } from '../google/gmail-adapter';
import { SendingSetupService } from './sending-setup.service';
@Injectable()
export class ProviderRouter {
    constructor(readonly gmail: GmailAdapter, readonly setup: SendingSetupService) { }
    deliver(relay: any, message: SendMailOptions, gate: () => Promise<void>) { return relay.mode === 'RESEND' ? this.setup.resend.deliver(relay,message,gate) : relay.mode === 'GMAIL' ? this.gmail.deliver(relay, message, gate) : this.setup.adapter.deliver(relay, message, gate); }
}
