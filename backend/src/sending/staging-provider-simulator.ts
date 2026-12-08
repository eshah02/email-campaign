import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { absoluteRecordName, dnsTxt } from './domain-dns';
import { sharedWebhook } from './managed-webhook-secret';
import { managedWebhookEndpoint } from './managed-webhook-recovery';
import { resendEvents } from './resend-campaign';
import { domainName } from './security';
import { providerSimulator } from './provider-simulator-switch';

// D1: staging-only email-provider simulator (STAGING_PROVIDER_SIMULATOR=true, refused in production).
//
// It stands in for the managed email provider so a moderator's test domain can reach *Connected* in
// staging with NO provider account and NO provider key. While it is active:
// - no request to the provider leaves this process: every call made through the provider clients is
//   answered here, and anything it does not recognise is refused;
// - every email send through the managed (Resend) provider (campaigns and sender confirmations) is refused
//   with HTTP 403. It does NOT cover SMTP relays or Gmail (security review L2): in staging those stay off through
//   their own flags and CAMPAIGN_SENDING_SUSPENDED=true, which staging-env-check asserts. With the simulator, managed-provider
//   mail cannot be delivered even if every sending hold were lifted;
// - the provider's SPF/DKIM records are checked against PUBLIC DNS: the domain only becomes verified
//   after the moderator publishes the records shown on the domain screen. Ownership and DMARC are
//   checked by the application's normal DNS checks, exactly as in production.
// State lives in the application database (bindings and the recorded shared webhook), so a restart
// does not lose it. Provider domain ids are derived from the domain name.

const PROVIDER_ORIGIN = 'https://api.resend.com';

export function simulatedDomainId(domain: string) {
  const h = createHash('sha256').update('emailgenz-staging-simulator:domain:' + domain).digest('hex').split('');
  h[12] = '4'; h[16] = ((parseInt(h[16], 16) & 3) | 8).toString(16);
  const s = h.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20, 32)}`;
}

/** The records a moderator publishes for a simulated domain. The SPF record authorizes no sender. */
export function simulatedRecords(domain: string) {
  const dkim = createHash('sha256').update('emailgenz-staging-simulator:dkim:' + domain).digest('base64');
  return [
    { record: 'SPF', type: 'TXT', name: 'send', value: 'v=spf1 -all', ttl: 'Auto' },
    { record: 'DKIM', type: 'TXT', name: 'resend._domainkey', value: 'p=' + dkim, ttl: 'Auto' },
  ];
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const normalize = (v: string) => v.replace(/^"|"$/g, '').replace(/\s+/g, '');

export class StagingProviderSimulator {
  resolveTxt: (name: string) => Promise<string[]> = dnsTxt;
  constructor(readonly db: any) {}

  private async view(domain: string) {
    const records = await Promise.all(simulatedRecords(domain).map(async r => {
      let status = 'pending';
      try {
        const found = await this.resolveTxt(absoluteRecordName(r.name, domain));
        if (found.some(v => normalize(v) === normalize(r.value))) status = 'verified';
      } catch { status = 'temporary_failure'; }
      return { ...r, status };
    }));
    const verified = records.every(r => r.status === 'verified');
    return { object: 'domain', id: simulatedDomainId(domain), name: domain, status: verified ? 'verified' : 'pending', capabilities: { sending: 'enabled', receiving: 'disabled' }, records, created_at: new Date(0).toISOString() };
  }

  fetch: typeof fetch = async (input: any, init: any = {}) => {
    let url: URL;
    try { url = new URL(typeof input === 'string' ? input : input?.url ?? String(input)); } catch { return json(400, { name: 'staging_simulator', message: 'Invalid request' }); }
    // Never forwarded anywhere: a request to any other host is refused.
    if (url.origin !== PROVIDER_ORIGIN) return json(400, { name: 'staging_simulator', message: 'Only provider requests are simulated' });
    const method = String(init.method || 'GET').toUpperCase(), p = url.pathname;
    let body: any = null;
    if (typeof init.body === 'string') { try { body = JSON.parse(init.body); } catch { return json(422, { name: 'validation_error', message: 'Invalid JSON' }); } }
    if (p === '/emails' || p.startsWith('/emails/')) return json(403, { name: 'staging_simulator', message: 'The staging provider simulator never sends email.' });
    if (p === '/domains' && method === 'GET') return json(200, { data: [], has_more: false });
    if (p === '/domains' && method === 'POST') {
      let name: string;
      try { name = domainName(body?.name); } catch { return json(422, { name: 'validation_error', message: 'Invalid domain' }); }
      return json(200, await this.view(name));
    }
    const domain = p.match(/^\/domains\/([a-f0-9-]{36})(\/verify)?$/);
    if (domain) {
      const binding = await this.db.managedSendingDomain.findFirst({ where: { providerDomainId: domain[1] }, select: { domain: true } });
      if (!binding || simulatedDomainId(binding.domain) !== domain[1]) return json(404, { name: 'not_found', message: 'Domain not found' });
      if (domain[2] && method === 'POST') return json(200, { object: 'domain', id: domain[1] });
      if (!domain[2] && method === 'GET') return json(200, await this.view(binding.domain));
    }
    if (p === '/api-keys' && method === 'POST') return json(200, { id: randomUUID(), token: 're_staging_sim_' + randomBytes(18).toString('hex') });
    if (p === '/webhooks' && method === 'GET') return json(200, { data: [], has_more: false });
    if (p === '/webhooks' && method === 'POST') {
      if (typeof body?.endpoint !== 'string' || !Array.isArray(body?.events)) return json(422, { name: 'validation_error', message: 'Invalid webhook' });
      return json(200, { id: randomUUID(), signing_secret: 'whsec_' + randomBytes(32).toString('base64'), endpoint: body.endpoint, events: body.events, status: 'enabled' });
    }
    const hook = p.match(/^\/webhooks\/([a-f0-9-]{36})$/);
    if (hook && method === 'GET') {
      let known: any = null;
      try { known = await sharedWebhook(this.db); } catch { known = null; }
      if (!known || known.webhookId !== hook[1] || !known.secrets?.[0]) return json(404, { name: 'not_found', message: 'Webhook not found' });
      return json(200, { object: 'webhook', id: hook[1], endpoint: managedWebhookEndpoint(), events: resendEvents, status: 'enabled', signing_secret: known.secrets[0] });
    }
    return json(404, { name: 'not_found', message: 'Not simulated' });
  };
}

/** Installs the simulator into the given provider clients when the staging-only switch allows it. */
export function installProviderSimulator(db: any, clients: Array<{ fetcher: typeof fetch }>, env: NodeJS.ProcessEnv = process.env, log: (line: string) => void = l => console.warn(l)) {
  const mode = providerSimulator(env);
  if (mode === 'PRODUCTION') { log(JSON.stringify({ event: 'staging_provider_simulator_refused', reason: 'production environment' })); return null; }
  if (mode !== 'ALLOWED') return null;
  const simulator = new StagingProviderSimulator(db);
  for (const c of clients) c.fetcher = simulator.fetch;
  log(JSON.stringify({ event: 'staging_provider_simulator_active', providerRequests: 'answered in process', emailSends: 'refused' }));
  return simulator;
}
