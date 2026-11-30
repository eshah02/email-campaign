import { Controller, Get, Head, Injectable, Res } from '@nestjs/common';
import type { Response } from 'express';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from './database';

// Readiness, separate from liveness (/api/health). It answers "can this instance serve
// requests?": the database responds within 2 seconds and has every migration this build ships.
// The response carries no versions, names, hosts or error text.

export type Readiness = { ok: boolean; database: 'ok' | 'unavailable'; schema: 'current' | 'behind' | 'unknown' };

export const READY_CACHE_MS = 5000;
export const READY_TIMEOUT_MS = 2000;

/** Migration folders shipped with this build (prisma/migrations next to dist/). */
export function shippedMigrations(dir = join(__dirname, '..', 'prisma', 'migrations')): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory() && /^\d{14}_/.test(d.name)).map(d => d.name).sort();
  } catch {
    return [];
  }
}

type Query = (sql: string) => Promise<Array<{ migration_name: string }>>;

/** Pure evaluation: every shipped migration must be applied (extra newer ones are fine). */
export function evaluate(expected: string[], applied: string[] | null): Readiness {
  if (applied === null) return { ok: false, database: 'unavailable', schema: 'unknown' };
  if (!expected.length) return { ok: false, database: 'ok', schema: 'unknown' };
  const have = new Set(applied);
  const current = expected.every(m => have.has(m));
  return { ok: current, database: 'ok', schema: current ? 'current' : 'behind' };
}

@Injectable()
export class ReadinessService {
  private cached: { at: number; value: Readiness } | null = null;
  private inflight: Promise<Readiness> | null = null;
  /** Overridable in tests. */
  expected: string[] = shippedMigrations();
  now: () => number = Date.now;

  constructor(private readonly db: Database) {}

  async check(): Promise<Readiness> {
    if (this.cached && this.now() - this.cached.at < READY_CACHE_MS) return this.cached.value;
    // Concurrent probes share one database round trip.
    this.inflight ??= this.probe().then(value => { this.cached = { at: this.now(), value }; return value; }).finally(() => { this.inflight = null; });
    return this.inflight;
  }

  private async probe(): Promise<Readiness> {
    let applied: string[] | null;
    try {
      applied = await withTimeout(this.db.$transaction(async tx => {
        await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '${READY_TIMEOUT_MS}ms'`);
        const rows = await (tx.$queryRawUnsafe as Query)(
          'SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
        );
        return rows.map(r => r.migration_name);
      }, { timeout: READY_TIMEOUT_MS + 1000 }), READY_TIMEOUT_MS + 500);
    } catch {
      applied = null; // error details are deliberately not exposed
    }
    return evaluate(this.expected, applied);
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([p, new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); })]).finally(() => clearTimeout(timer));
}

@Controller('health')
export class ReadinessController {
  constructor(private readonly readiness: ReadinessService) {}

  @Get('ready')
  async ready(@Res() res: Response) {
    const r = await this.readiness.check();
    res.status(r.ok ? 200 : 503).json(r);
  }

  @Head('ready')
  async readyHead(@Res() res: Response) {
    const r = await this.readiness.check();
    res.status(r.ok ? 200 : 503).end();
  }
}
