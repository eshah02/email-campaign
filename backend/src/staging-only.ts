// Testing-only switches (R-13, D1). A switch is honoured only when it is exactly "true" AND the
// process can positively identify a non-production environment. It is refused in production even
// if the variable is set there by mistake: a Railway environment named "production…" is refused,
// and a NODE_ENV=production process without a Railway environment name is treated as production.
export type StagingSwitch = 'ALLOWED' | 'OFF' | 'PRODUCTION';

export function stagingOnlySwitch(name: string, env: NodeJS.ProcessEnv = process.env): StagingSwitch {
  if (env[name] !== 'true') return 'OFF';
  return productionLike(env) ? 'PRODUCTION' : 'ALLOWED';
}

export function productionLike(env: NodeJS.ProcessEnv = process.env): boolean {
  const railway = (env.RAILWAY_ENVIRONMENT_NAME || '').trim().toLowerCase();
  if (railway === 'production' || railway.startsWith('production')) return true;
  return env.NODE_ENV === 'production' && !railway;
}
