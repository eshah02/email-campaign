#!/usr/bin/env node
// Staging safety check. Compares the staging backend's variables with production's and
// fails if staging could deliver real email, reuse a production secret or origin, or let
// the public register. Prints rule results and variable NAMES only, never values.
//
//   node scripts/ops/staging-env-check.cjs --project <railway project id> [--staging staging] [--production production] [--service email-campaign] [--staging-service email-campaign-staging]
// The staging service defaults to email-campaign-staging (the staging environment has no service named email-campaign).
//   node scripts/ops/staging-env-check.cjs --staging-file s.json --production-file p.json   (tests)
//
// Variables are read with the Railway CLI into memory only.
'use strict';
const cp = require('node:child_process'), fs = require('node:fs'), path = require('node:path');

const OFF = v => v !== 'true';
const SIMULATED = (v, env) => v !== 'true' || env.STAGING_PROVIDER_SIMULATOR === 'true';
// Each rule: [variable, predicate(value), requirement text]
const SENDING_RULES = [
  ['CAMPAIGN_SENDING_SUSPENDED', v => v === 'true', 'must be "true" (global sending hold)'],
  ['ENABLE_CAMPAIGN_SENDING', OFF, 'must not be "true"'],
  // D1: allowed only while the staging provider simulator answers every provider call in process.
  ['ENABLE_RESEND_CAMPAIGNS', SIMULATED, 'must not be "true" unless STAGING_PROVIDER_SIMULATOR is "true"'],
  ['ENABLE_MANAGED_SENDING_ONBOARDING', SIMULATED, 'must not be "true" unless STAGING_PROVIDER_SIMULATOR is "true"'],
  ['GOOGLE_GMAIL_SENDING_ENABLED', OFF, 'must not be "true"'],
  ['GOOGLE_GMAIL_TEST_MODE', v => v !== 'false', 'must not be "false"'],
  ['SENDER_CONFIRMATION_DURING_SUSPENSION', OFF, 'must not be "true" (sends confirmation emails)'],
  ['ENABLE_SMTP_VERIFICATION', OFF, 'must not be "true" (probes external mail servers)'],
  ['VERIFY_SMTP_ENABLED', OFF, 'must not be "true" (probes external mail servers)'],
  ['ENABLE_ENGAGEMENT_TRACKING', OFF, 'must not be "true"'],
  ['ENABLE_POSTMASTER', OFF, 'must not be "true"'],
  ['AUTH_REGISTRATION_MODE', v => v !== 'open', 'must be "closed" or "allowlist" (no public sign-up)'],
];
const MUST_BE_ABSENT = [
  ['CAMPAIGN_RESEND_MANAGEMENT_KEY', 'managed-sending provider key: staging must not hold a key that can send or create domains'],
];
// Must differ from production whenever both define them (secrets and identities).
const MUST_DIFFER = ['DATABASE_URL', 'JWT_SECRET', 'SMTP_CREDENTIAL_KEYS', 'UNSUBSCRIBE_SIGNING_KEY', 'AUTH_EMAIL_KEYS', 'AUTH_MFA_KEYS', 'AUTH_EMAIL_API_KEY', 'GOOGLE_OAUTH_CLIENT_SECRET', 'POSTMASTER_OAUTH_CLIENT_SECRET', 'TRACKING_SIGNING_KEY', 'APP_ORIGIN', 'APP_URL', 'PUBLIC_APP_URL', 'CORS_ORIGIN', 'SENDING_PUBLIC_BASE_URL', 'API_PROXY_ORIGIN', 'TRACKING_PUBLIC_BASE_URL', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'APP_PUBLIC_URL'];
// Billing (Stripe). Staging may hold only a test-mode key, never live mode, the development override or Managed Sending.
const BILLING_RULES = [
  ['STRIPE_SECRET_KEY', v => v === undefined || /^(sk|rk)_test_/.test(v), 'must be a test-mode key (sk_test_ / rk_test_) when set'],
  ['BILLING_LIVE_MODE', OFF, 'must not be "true" (Stripe live mode)'],
  ['BILLING_ENFORCEMENT', v => v === undefined, 'must not be set (development-only override)'],
  ['MANAGED_SENDING_ENABLED', OFF, 'must not be "true" (Managed Sending is not approved)'],
];
const origin = v => { try { return new URL(v).origin; } catch { return null; } };
// Same value in both environments is expected for these (non-secret configuration).
const MAY_MATCH = /^(RAILWAY_|NODE_ENV$|PORT$|AUTH_EMAIL_MODE$|AUTH_EMAIL_ACTIVE_KEY_ID$|AUTH_MFA_ACTIVE_KEY_ID$|SMTP_ACTIVE_KEY_ID$|GOOGLE_OAUTH_CLIENT_ID$|Environment$)/;

function evaluate(staging, production) {
  const results = [];
  const add = (rule, status, detail) => results.push({ rule, status, detail });
  const env = staging.RAILWAY_ENVIRONMENT_NAME;
  add('target is not the production environment', env && env !== 'production' ? 'PASS' : 'FAIL', env ? `RAILWAY_ENVIRONMENT_NAME is "${env === 'production' ? 'production' : 'non-production'}"` : 'RAILWAY_ENVIRONMENT_NAME missing');
  for (const [name, ok, req] of SENDING_RULES) {
    const v = staging[name];
    add(`${name} ${req}`, ok(v, staging) ? 'PASS' : 'FAIL', v === undefined ? 'not set' : 'set');
  }
  for (const [name, why] of MUST_BE_ABSENT) add(`${name} absent`, staging[name] ? 'FAIL' : 'PASS', why);
  for (const [name, ok, req] of BILLING_RULES) {
    const v = staging[name];
    add(`${name} ${req}`, ok(v) ? 'PASS' : 'FAIL', v === undefined ? 'not set' : 'set');
  }
  // Stripe sends buyers back to APP_PUBLIC_URL and posts webhooks there: it must be the staging frontend (APP_ORIGIN).
  if (staging.APP_PUBLIC_URL !== undefined) {
    const same = !!origin(staging.APP_PUBLIC_URL) && origin(staging.APP_PUBLIC_URL) === origin(staging.APP_ORIGIN);
    add('APP_PUBLIC_URL is the staging frontend (same origin as APP_ORIGIN)', same ? 'PASS' : 'FAIL', 'compared in memory');
  }
  add('DATABASE_URL set (own staging database)', staging.DATABASE_URL ? 'PASS' : 'FAIL', '');
  for (const name of MUST_DIFFER) {
    if (staging[name] === undefined || production[name] === undefined) continue;
    add(`${name} differs from production`, staging[name] !== production[name] ? 'PASS' : 'FAIL', 'compared in memory');
  }
  // Catch-all: any other long value copied verbatim from production is treated as a copied secret.
  const copied = Object.keys(staging).filter(k => !MUST_DIFFER.includes(k) && !MAY_MATCH.test(k) && production[k] !== undefined && staging[k] === production[k] && String(staging[k]).length >= 16);
  add('no other long value copied from production', copied.length ? 'FAIL' : 'PASS', copied.length ? 'copied: ' + copied.join(', ') : '');
  // R-13: staff sender confirmation (no email) is testing-only; production must never enable it.
  add('production COMPANY_STAFF_SENDER_CONFIRMATION is not "true" (testing-only feature)', production.COMPANY_STAFF_SENDER_CONFIRMATION === 'true' ? 'FAIL' : 'PASS', production.COMPANY_STAFF_SENDER_CONFIRMATION === undefined ? 'not set' : 'set');
  // D1: the provider simulator is testing-only; production must never enable it.
  add('production STAGING_PROVIDER_SIMULATOR is not "true" (testing-only feature)', production.STAGING_PROVIDER_SIMULATOR === 'true' ? 'FAIL' : 'PASS', production.STAGING_PROVIDER_SIMULATOR === undefined ? 'not set' : 'set');
  if (staging.AUTH_EMAIL_DELIVERY_ENABLED === 'true') add('account emails are delivered (verification/reset) — use a staging-only sender and API key', 'WARN', 'AUTH_EMAIL_DELIVERY_ENABLED is true');
  if (staging.NODE_ENV !== 'production') add('NODE_ENV should be "production" so staging matches production behaviour', 'WARN', '');
  return results;
}

function railwayCli() {
  if (process.env.RAILWAY_CLI) return process.env.RAILWAY_CLI;
  const probe = cp.spawnSync('railway', ['--version'], { encoding: 'utf8', windowsHide: true });
  if (probe.status === 0) return 'railway';
  const root = cp.execSync('npm root -g', { encoding: 'utf8', windowsHide: true }).trim();
  const exe = path.join(root, '@railway/cli/bin', process.platform === 'win32' ? 'railway.exe' : 'railway');
  if (fs.existsSync(exe)) return exe;
  throw Error('Railway CLI not found (set RAILWAY_CLI)');
}

function readRailway(cli, project, environment, service) {
  const r = cp.spawnSync(cli, ['variable', 'list', '-p', project, '-e', environment, '-s', service, '--json'], { encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 ** 2 });
  if (r.status !== 0) throw Error(`Could not read ${environment} variables (exit ${r.status}); output withheld`);
  try { return JSON.parse(r.stdout); } catch { throw Error(`Unexpected Railway output for ${environment}; output withheld`); }
}

function main(argv) {
  const o = { staging: 'staging', production: 'production', service: 'email-campaign', stagingService: 'email-campaign-staging' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[++i];
    if (a === '--project') o.project = v; else if (a === '--staging') o.staging = v; else if (a === '--production') o.production = v;
    else if (a === '--service') o.service = v; else if (a === '--staging-service') o.stagingService = v; else if (a === '--staging-file') o.stagingFile = v; else if (a === '--production-file') o.productionFile = v;
    else throw Error(`Unknown argument ${a}`);
  }
  if (o.staging === o.production) throw Error('staging and production must be different environments');
  let staging, production;
  if (o.stagingFile) { staging = JSON.parse(fs.readFileSync(o.stagingFile, 'utf8')); production = JSON.parse(fs.readFileSync(o.productionFile, 'utf8')); }
  else { if (!o.project) throw Error('--project is required'); const cli = railwayCli(); staging = readRailway(cli, o.project, o.staging, o.stagingService); production = readRailway(cli, o.project, o.production, o.service); }
  const results = evaluate(staging, production);
  for (const r of results) console.log(`${r.status.padEnd(4)} ${r.rule}${r.detail ? ' — ' + r.detail : ''}`);
  const failed = results.filter(r => r.status === 'FAIL').length;
  console.log(`\n${failed ? 'UNSAFE' : 'SAFE'}: ${results.filter(r => r.status === 'PASS').length} passed, ${failed} failed, ${results.filter(r => r.status === 'WARN').length} warnings`);
  return failed ? 1 : 0;
}

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (e) { console.error('ERROR ' + e.message); process.exitCode = 2; }
}
module.exports = { evaluate, SENDING_RULES, BILLING_RULES, MUST_DIFFER, railwayCli, readRailway };
