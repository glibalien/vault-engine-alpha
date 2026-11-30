// Pure, Obsidian-free helpers for the "Refresh prices" window (#755): the shape of the
// Engine's `refresh-model-pricing` result and the words the window shows for it.

import type { ModelProvider } from '@vault/settings-registry';

/** A price as the tool reports it, in USD per million tokens. */
export interface WirePricing {
  input: number;
  output: number;
  cache_read?: number;
  cache_write?: number;
}

export type RefreshStatus = 'unchanged' | 'changed' | 'new_price' | 'no_listed_price' | 'failed';
export type RefreshAction = 'update' | 'mark_checked' | 'keep_manual' | 'none';

/** One model in a `refresh-model-pricing` result. */
export interface RefreshModelRow {
  title: string;
  provider: ModelProvider;
  model: string;
  price: WirePricing | null;
  price_source: string;
  price_checked: string | null;
  listed: WirePricing | null;
  listed_source: string | null;
  status: RefreshStatus;
  difference: Array<{ part: string; from: number | null; to: number | null }>;
  action: RefreshAction;
  reason?: string;
  /** Apply runs only: whether this model's note was written. */
  written?: boolean;
  /** Apply runs only: why a note that was to be written was not. */
  skipped?: string;
}

/** The `refresh-model-pricing` result (`data` of its envelope). */
export interface RefreshReport {
  dry_run: boolean;
  would_write?: number;
  written?: number;
  skipped_count?: number;
  operation_id?: string;
  counts: Partial<Record<RefreshStatus | 'keep_manual', number>>;
  models: RefreshModelRow[];
}

/** Where a price came from, as a reader would say it. */
export const SOURCE_LABELS: Record<string, string> = {
  'openrouter': "OpenRouter's list",
  'fireworks-page': 'the Fireworks model page',
  'static-table': "the suite's price table",
  'manual': 'set by hand',
};

const sourceLabel = (source: string): string => SOURCE_LABELS[source] ?? source;

const PART_LABELS: Record<string, string> = { input: 'input', output: 'output', cache_read: 'cache read', cache_write: 'cache write' };

const dollars = (n: number | null): string => (n === null ? 'none' : `$${n}`);

/** `$0.5 in · $1.5 out · $0.05 cache read`, or `no price`. */
export function priceText(price: WirePricing | null): string {
  if (!price) return 'no price';
  const parts = [`$${price.input} in`, `$${price.output} out`];
  if (price.cache_read !== undefined) parts.push(`$${price.cache_read} cache read`);
  if (price.cache_write !== undefined) parts.push(`$${price.cache_write} cache write`);
  return parts.join(' · ');
}

/** `input $0.4 → $0.5; cache read none → $0.05`. */
export function differenceText(difference: RefreshModelRow['difference']): string {
  return difference.map(d => `${PART_LABELS[d.part] ?? d.part} ${dollars(d.from)} → ${dollars(d.to)}`).join('; ');
}

/** Which part of the window a model is listed in. */
export type RefreshGroup = 'write' | 'kept' | 'none';

export function groupOf(row: RefreshModelRow): RefreshGroup {
  if (row.action === 'update' || row.action === 'mark_checked') return 'write';
  if (row.action === 'keep_manual') return 'kept';
  return 'none';
}

/** The window's checkbox, as the hand-set rows name it. */
export const OVERWRITE_LABEL = 'Also replace hand-set prices';

/** A group's heading. After a write, the first group is what was written. */
export function groupHeading(group: RefreshGroup, rows: readonly RefreshModelRow[], dryRun: boolean): string {
  if (group === 'write' && !dryRun) {
    const written = rows.filter(row => row.written === true).length;
    return written === rows.length ? `Prices written (${written})` : `Prices written (${written} of ${rows.length})`;
  }
  const label = group === 'write' ? 'Prices to write' : group === 'kept' ? 'Hand-set prices kept' : 'No listed price, or the lookup failed';
  return `${label} (${rows.length})`;
}

/** Why a hand-set price was kept, in the window's words: the Engine's reason names its
 *  `overwrite_manual` argument, which is the checkbox here. */
function keptReason(row: RefreshModelRow): string {
  if (!row.price) return `Its price fields don't read as a price. Tick “${OVERWRITE_LABEL}” to replace them.`;
  if (row.status === 'unchanged') return `Matches the listed price. Tick “${OVERWRITE_LABEL}” to record where it came from.`;
  return `Kept because it's hand-set. Tick “${OVERWRITE_LABEL}” to replace it.`;
}

/** The lines shown under a model's title: its price now, the listed one, what changes, and
 *  what a write does (or did) to it. */
export function rowLines(row: RefreshModelRow): string[] {
  const checked = row.price_checked ? `checked ${row.price_checked}` : 'never checked';
  const lines = [row.price ? `Now: ${priceText(row.price)} (${sourceLabel(row.price_source)}, ${checked})` : 'Now: no price'];
  if (row.listed) lines.push(`Listed: ${priceText(row.listed)} (${sourceLabel(row.listed_source ?? '')})`);
  if (row.difference.length > 0) lines.push(`Changes: ${differenceText(row.difference)}`);
  if (row.written === true) lines.push('Written.');
  else if (row.written === false) lines.push(`Not written: ${row.skipped ?? 'unknown reason'}`);
  else if (row.action === 'update') lines.push(row.price ? 'Will write the listed price.' : 'Will write the listed price into a note with none.');
  else if (row.action === 'mark_checked') lines.push("Already the listed price: will record today's check.");
  if (row.action === 'keep_manual') lines.push(keptReason(row));
  else if (row.reason) lines.push(row.reason);
  return lines;
}

/** One line over the list. */
export function summaryLine(report: RefreshReport): string {
  const n = report.models.length;
  const of = (g: RefreshGroup): number => report.models.filter(r => groupOf(r) === g).length;
  if (report.dry_run) {
    const parts = [`${of('write')} to write`];
    if (of('kept') > 0) parts.push(`${of('kept')} hand-set kept`);
    if (of('none') > 0) parts.push(`${of('none')} with no listed price or a failed lookup`);
    return `${n} model${n === 1 ? '' : 's'} checked: ${parts.join(', ')}.`;
  }
  const written = report.written ?? 0;
  const skipped = report.skipped_count ?? 0;
  return `Wrote ${written} model note${written === 1 ? '' : 's'}`
    + (skipped > 0 ? `; ${skipped} could not be written (see below).` : '.');
}

/** How many notes an apply would write, as the button says it. */
export function applyLabel(count: number): string {
  return count === 0 ? 'Nothing to write' : `Write ${count} price${count === 1 ? '' : 's'}`;
}
