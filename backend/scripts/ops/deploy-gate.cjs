#!/usr/bin/env node
// Deployment gate. Production deploys are triggered manually by commit SHA, so run this
// FIRST and deploy only when it exits 0:
//
//   node scripts/ops/deploy-gate.cjs --sha <40-hex commit>
//
// Passes only if (1) the commit is on origin/main and (2) every required CI job succeeded
// for that exact commit on GitHub. Pending, failed, cancelled, skipped or missing => blocked.
// GITHUB_TOKEN (read-only, "Checks: read" + "Contents: read") is needed while the repository is private.
'use strict';
const cp = require('node:child_process');

const REPO = process.env.GITHUB_REPOSITORY || 'eshah02/email-campaign';
const REQUIRED = ['Backend', 'Frontend', 'Database', 'PostgreSQL integration'];

function decide(runs, required = REQUIRED) {
  const results = required.map(name => {
    const matching = runs.filter(r => r.name === name).sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)));
    const latest = matching[0];
    if (!latest) return { name, ok: false, state: 'missing' };
    if (latest.status !== 'completed') return { name, ok: false, state: latest.status };
    return { name, ok: latest.conclusion === 'success', state: latest.conclusion };
  });
  return { ok: results.every(r => r.ok), results };
}

async function checkRuns(sha) {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'emailgenz-deploy-gate', 'X-GitHub-Api-Version': '2022-11-28' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(`https://api.github.com/repos/${REPO}/commits/${sha}/check-runs?per_page=100`, { headers, redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (res.status === 404) throw Error('GitHub returned 404 (private repository needs GITHUB_TOKEN, or the commit was never pushed)');
  if (!res.ok) throw Error(`GitHub API error ${res.status}`);
  return (await res.json()).check_runs || [];
}

async function main(argv) {
  const i = argv.indexOf('--sha'), sha = i >= 0 ? argv[i + 1] : '';
  if (!/^[0-9a-f]{40}$/.test(sha || '')) throw Error('--sha <full 40-character commit hash> is required');
  const git = (...a) => cp.spawnSync('git', a, { encoding: 'utf8' });
  if (git('cat-file', '-e', `${sha}^{commit}`).status !== 0) throw Error('Commit not found locally; run git fetch origin');
  const onMain = git('merge-base', '--is-ancestor', sha, 'origin/main').status === 0;
  console.log(`${onMain ? 'PASS' : 'FAIL'} commit is on origin/main (fetched copy)`);
  const decision = decide(await checkRuns(sha));
  for (const r of decision.results) console.log(`${r.ok ? 'PASS' : 'FAIL'} CI job "${r.name}": ${r.state}`);
  const ok = onMain && decision.ok;
  console.log(ok ? '\nDEPLOY ALLOWED for ' + sha : '\nDEPLOY BLOCKED: fix the failures above before deploying');
  return ok ? 0 : 1;
}

if (require.main === module) main(process.argv.slice(2)).then(c => { process.exitCode = c; }).catch(e => { console.error('BLOCKED: ' + e.message); process.exitCode = 2; });
module.exports = { decide, REQUIRED };
