import { ConsoleLogger } from '@nestjs/common';

const codes = new Set(['EADDRINUSE','EACCES','ECONNREFUSED','ETIMEDOUT','ENOTFOUND','ENOENT','CONFIG_JWT_SECRET','CONFIG_DATABASE_URL','CONFIG_PROXY_HOPS']);
export function startupError(error: unknown) {
  let code: string | undefined;
  try {
    const value = error as {code?:unknown;errorCode?:unknown};
    const candidate = value?.code ?? value?.errorCode;
    if (typeof candidate === 'string' && (codes.has(candidate) || /^P\d{4}$/.test(candidate))) code = candidate;
  } catch { /* Never evaluate/serialize arbitrary exception data. */ }
  return {event:'BACKEND_STARTUP_FAILED',code:code || 'UNCLASSIFIED'};
}
export class SafeStartupLogger extends ConsoleLogger {
  error(message: unknown, ...parameters: unknown[]) {
    const safe = [message,...parameters].map(startupError).find(value=>value.code!=='UNCLASSIFIED') || startupError(undefined);
    console.error(JSON.stringify({...safe,event:'BACKEND_FRAMEWORK_ERROR'}));
  }
}
