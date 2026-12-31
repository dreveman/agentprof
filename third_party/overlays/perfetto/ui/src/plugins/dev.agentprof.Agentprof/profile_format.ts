// SPDX-License-Identifier: Apache-2.0
// Text for recorded values. Missing measurements read "Not recorded", never 0.
import type {SqlValue} from '../../trace_processor/query_result';

export type Row = Record<string, SqlValue>;

export function number(value: SqlValue | undefined): number {return Number(value ?? 0);}

export function value(v: SqlValue | undefined): string {
  return v === null || v === undefined ? 'Not recorded' : String(v);
}

export function numericOrUndefined(v: SqlValue | undefined): number | undefined {
  if (v === null || v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

export function duration(v: SqlValue | undefined): string {
  if (v === null || v === undefined) return 'Not recorded';
  const ms = Number(v);
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms.toFixed(1)} ms`;
}

export function formatBytes(v: SqlValue | undefined): string {
  if (v === null || v === undefined) return 'Not recorded';
  const n = Number(v);
  if (!Number.isFinite(n)) return 'Not recorded';
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MiB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${Math.round(n)} B`;
}

export function formatPct(v: SqlValue | undefined): string {
  if (v === null || v === undefined) return 'Not recorded';
  const n = Number(v);
  return Number.isFinite(n) ? `${n.toFixed(1)}%` : 'Not recorded';
}

export function tokens(v: SqlValue | undefined): string {
  return v === null || v === undefined ? 'Not recorded' : Number(v).toLocaleString('en-US');
}

export function formatCostUsd(v: SqlValue | undefined): string {
  if (v === null || v === undefined) return 'Not recorded';
  const n = Number(v);
  if (!Number.isFinite(n)) return 'Not recorded';
  const abs = Math.abs(n);
  if (abs === 0) return '$0.00';
  const sign = n < 0 ? '−' : '';
  if (abs < 0.0001) return `${sign}<$0.0001`;
  if (abs < 0.01) return `${sign}$${abs.toFixed(4)}`;
  if (abs < 1) return `${sign}$${abs.toFixed(3)}`;
  return `${sign}$${abs.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
}

export function sessionExcerpt(prompt: SqlValue | undefined, session: SqlValue | undefined): string {
  if (typeof prompt !== 'string' || !prompt.trim()) {
    const id = value(session);
    return id.length > 16 ? `${id.slice(0, 16).trimEnd()}...` : id;
  }
  const line = prompt.split(/\r?\n/).map(text => text.trim()
    .replace(/^#{1,6}\s+|^(?:[-*]|\d+[.)])\s+/, ''))
    .find(text => text.length > 0 && !/^(?:task|instructions|context|goal|request):?$/i.test(text));
  if (!line) return sessionExcerpt(null, session);
  const sentence = line.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? line;
  const start = sentence.slice(0, 96);
  const boundary = start.lastIndexOf(' ');
  const excerpt = sentence.length > 96 && boundary > 60 ? start.slice(0, boundary) : start;
  const shortened = sentence.length > excerpt.length || prompt.trim().length > sentence.length;
  return shortened ? `${excerpt.replace(/[\s.!?]+$/, '')}...` : excerpt;
}
