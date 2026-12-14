import { HttpException } from '@nestjs/common';
import { companyCopy } from './copy';

// Input validation for the company API. Messages are plain English (see copy.ts).
export function bad(message: string, status = 400, code?: string): never { throw new HttpException(code ? { message, code } : { message }, status); }

export function body(value: unknown, allowed: string[]): Record<string, any> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) bad(companyCopy.invalidRequest);
  const b = value as Record<string, any>;
  if (Object.keys(b).some(k => !allowed.includes(k))) bad(companyCopy.invalidRequest);
  return b;
}

/** Trimmed text without control characters. Returns fallback when undefined. */
export function text(value: unknown, message: string, max: number, opts: { required?: boolean; fallback?: string } = {}): string {
  if (value === undefined || value === null) { if (opts.required) bad(message); return opts.fallback ?? ''; }
  if (typeof value !== 'string' || value.length > max * 2 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) bad(message);
  const v = (value as string).trim();
  if (v.length > max || (opts.required && !v)) bad(message);
  return v;
}

export function website(value: unknown): string {
  const v = text(value, companyCopy.invalidWebsite, 200);
  if (!v) return '';
  let url: URL;
  try { url = new URL(v); } catch { bad(companyCopy.invalidWebsite); }
  if (!['http:', 'https:'].includes(url!.protocol) || !url!.hostname.includes('.')) bad(companyCopy.invalidWebsite);
  return url!.toString().replace(/\/$/, '');
}

export function optionalEmail(value: unknown, message: string): string {
  const v = text(value, message, 254);
  if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) bad(message);
  return v.toLowerCase();
}

export function whole(value: unknown, message: string, min: number, max: number, fallback: number | null): number | null {
  if (value === undefined) return fallback;
  if (value === null) return null;
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) bad(message);
  return value as number;
}

export function flag(value: unknown, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') bad(companyCopy.invalidRequest);
  return value as boolean;
}

export function version(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) < 1) bad(companyCopy.changedElsewhere, 409, 'VERSION_REQUIRED');
  return value as number;
}

export function uuid(value: unknown, message: string, status = 404): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) bad(message, status);
  return value as string;
}
