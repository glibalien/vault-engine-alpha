// packages/engine/src/settings/price-refresh.ts
//
// Re-checks the prices on Settings/Models notes against where each provider lists them
// (#569): OpenRouter's model list, the Fireworks model page, and the suite's static table
// for Anthropic and OpenAI, which list no prices. A note records where its price came from
// (`price_source`) and the day it was last checked (`price_checked`). A note without
// `price_source` reads as a manual price, which a refresh replaces only when asked.
import type Database from 'better-sqlite3';
import { isProviderPricedModel } from '@vault/pricing';
import type { ModelCatalogEntry, ModelEntryPricing, PriceSource } from '@vault/settings-registry';
import { createFieldMap } from '../fields/field-map.js';
import { reconstructValue } from '../pipeline/classify-value.js';
import { ContentHashMismatchError, StaleNodeError, executeMutation } from '../pipeline/execute.js';
import { PipelineError } from '../pipeline/types.js';
import type { SyncLogger } from '../sync/sync-logger.js';
import type { WriteLockManager } from '../sync/write-lock.js';
import { discoverOpenRouterModels, staticPricing } from './discovery.js';
import { fireworksPricingResolver } from './fireworks-pricing.js';
import type { ModelCatalog } from './models.js';

/** A price a provider lists, and the source it is recorded under. */
export type ListedSource = Exclude<PriceSource, 'manual'>;

export interface ListedPrice {
  pricing: ModelEntryPricing | null;
  source: ListedSource | null;
  /** Why there is no listed price. */
  reason?: string;
  /** The lookup failed (a fetch or a page that did not read), as against a provider listing none. */
  failed?: boolean;
}

/** The note fields a price is kept in, as the catalog reads them (`src/settings/models.ts`). */
const PRICE_FIELDS = {
  input: 'price_input',
  output: 'price_output',
  cacheRead: 'price_cache_read',
  cacheWrite: 'price_cache_write',
} as const satisfies Record<keyof Required<ModelEntryPricing>, string>;
type PriceKey = keyof typeof PRICE_FIELDS;
const PRICE_KEYS = Object.keys(PRICE_FIELDS) as PriceKey[];
const WRITTEN_FIELDS = [...Object.values(PRICE_FIELDS), 'price_source', 'price_checked'];

/** Wire names of the price parts, as `add-model`'s `pricing` argument spells them. */
const WIRE_NAMES: Record<PriceKey, string> = { input: 'input', output: 'output', cacheRead: 'cache_read', cacheWrite: 'cache_write' };

export type WirePricing = { input: number; output: number; cache_read?: number; cache_write?: number };

export function toWirePricing(pricing: ModelEntryPricing | null | undefined): WirePricing | null {
  if (!pricing) return null;
  return {
    input: pricing.input,
    output: pricing.output,
    ...(pricing.cacheRead !== undefined ? { cache_read: pricing.cacheRead } : {}),
    ...(pricing.cacheWrite !== undefined ? { cache_write: pricing.cacheWrite } : {}),
  };
}

/**
 * The listed price for each catalog entry, by title. OpenRouter's list is read once for all
 * its entries; each Fireworks model's page is read afresh (the resolver's cache is bypassed,
 * at most four at a time); Anthropic and OpenAI are priced from the static table. No provider
 * key is needed. A lookup that fails says why and lists nothing; the static table is never
 * used in place of a Fireworks page that failed.
 */
export async function listedPrices(
  entries: readonly ModelCatalogEntry[],
  fetchImpl: typeof fetch,
): Promise<Map<string, ListedPrice>> {
  const listed = new Map<string, ListedPrice>();
  const routed = entries.filter(e => isProviderPricedModel(e.model));
  for (const entry of routed) {
    listed.set(entry.title, { pricing: null, source: null, reason: 'the provider prices each call by the model it routes to, so the model has no price of its own' });
  }
  const rest = entries.filter(e => !isProviderPricedModel(e.model));

  const openRouter = rest.filter(e => e.provider === 'openrouter');
  if (openRouter.length > 0) {
    try {
      const byId = new Map((await discoverOpenRouterModels(fetchImpl)).map(m => [m.model, m]));
      for (const entry of openRouter) {
        const found = byId.get(entry.model);
        listed.set(entry.title, !found
          ? { pricing: null, source: null, reason: "OpenRouter's model list does not have this model id" }
          : found.pricing
            ? { pricing: found.pricing, source: 'openrouter' }
            : { pricing: null, source: null, reason: 'OpenRouter lists no price for this model' });
      }
    } catch (err) {
      const reason = `OpenRouter's model list could not be read (${err instanceof Error ? err.message : String(err)})`;
      for (const entry of openRouter) listed.set(entry.title, { pricing: null, source: null, reason, failed: true });
    }
  }

  const resolver = fireworksPricingResolver(fetchImpl);
  await Promise.all(rest.filter(e => e.provider === 'fireworks').map(async entry => {
    const lookup = await resolver.lookup(entry.model, true);
    listed.set(entry.title, lookup.source === 'fireworks-page'
      ? { pricing: lookup.pricing, source: 'fireworks-page' }
      : { pricing: null, source: null, reason: lookup.pageFailure ?? 'the model page gave no price', failed: true });
  }));

  for (const entry of rest.filter(e => e.provider === 'anthropic' || e.provider === 'openai')) {
    const pricing = staticPricing(entry.model);
    listed.set(entry.title, pricing
      ? { pricing, source: 'static-table' }
      : { pricing: null, source: null, reason: `${entry.provider === 'anthropic' ? 'Anthropic' : 'OpenAI'} lists no prices, and the static price table has no row for this model id` });
  }
  return listed;
}

export interface PriceDifference {
  part: string;
  from: number | null;
  to: number | null;
}

/** The parts where `listed` differs from `current`, a part one side lacks included. */
export function priceDifference(current: ModelEntryPricing | null | undefined, listed: ModelEntryPricing): PriceDifference[] {
  const out: PriceDifference[] = [];
  for (const key of PRICE_KEYS) {
    const from = current?.[key] ?? null;
    const to = listed[key] ?? null;
    if (from !== to) out.push({ part: WIRE_NAMES[key], from, to });
  }
  return out;
}

/** What a refresh does to one note. */
export type RefreshAction =
  /** Writes the listed price, its source and today's day. */
  | 'update'
  /** The price is already the listed one: writes today's day (and the source, when it differs). */
  | 'mark_checked'
  /** The note's price is manual and stays; `overwrite_manual` replaces it. */
  | 'keep_manual'
  /** Nothing to write: no listed price, or the lookup failed. */
  | 'none';

export type RefreshStatus = 'unchanged' | 'changed' | 'new_price' | 'no_listed_price' | 'failed';

export interface RefreshDecision {
  status: RefreshStatus;
  action: RefreshAction;
  difference: PriceDifference[];
  reason?: string;
}

/**
 * Decide one note. `holdsPriceText` is whether the note has any price field at all, read or
 * not: a price that fails validation is still someone's text, so it is kept like a manual one
 * whatever source the note names (an edit can leave `price_source: openrouter` beside it).
 */
export function decideRefresh(
  entry: ModelCatalogEntry,
  listed: ListedPrice,
  holdsPriceText: boolean,
  overwriteManual: boolean,
): RefreshDecision {
  if (!listed.pricing || !listed.source) {
    return {
      status: listed.failed ? 'failed' : 'no_listed_price',
      action: 'none',
      difference: [],
      ...(listed.reason !== undefined ? { reason: listed.reason } : {}),
    };
  }
  const difference = priceDifference(entry.pricing, listed.pricing);
  const status: RefreshStatus = entry.pricing === undefined && !holdsPriceText
    ? 'new_price'
    : difference.length === 0 ? 'unchanged' : 'changed';
  const manual = (entry.priceSource ?? 'manual') === 'manual';
  const unreadable = entry.pricing === undefined && holdsPriceText;
  if ((unreadable || (manual && holdsPriceText)) && !overwriteManual) {
    return {
      status,
      action: 'keep_manual',
      difference,
      reason: entry.pricing === undefined
        ? "the note's price fields do not read as a price (get-settings lists the issue); pass overwrite_manual to replace them"
        : status === 'unchanged'
          ? 'the manual price matches the listed one; pass overwrite_manual to record its source'
          : 'the price is manual (a note with no price_source counts as manual); pass overwrite_manual to replace it',
    };
  }
  return { status, action: status === 'unchanged' ? 'mark_checked' : 'update', difference };
}

export interface PriceWriteDeps {
  db: Database.Database;
  writeLock: WriteLockManager;
  vaultPath: string;
  syncLogger?: SyncLogger;
}

/** Whether the note holds any price field, valid or not. */
export function holdsPriceFields(db: Database.Database, filePath: string): boolean {
  const row = db.prepare(
    `SELECT 1 FROM node_fields f JOIN nodes n ON n.id = f.node_id
     WHERE n.file_path = ? AND f.field_name IN (${PRICE_KEYS.map(() => '?').join(', ')}) LIMIT 1`,
  ).get(filePath, ...Object.values(PRICE_FIELDS));
  return row !== undefined;
}

/**
 * Write a listed price into a model note under `operationId`: the four price fields as listed
 * (a cache price the listing lacks is removed), `price_source` and `price_checked`. Every
 * other field, the body and the types stay as stored. An edit the Engine has not read yet is
 * never written over. Returns null on success, else why the note was left as it was.
 */
export function writeListedPrice(
  deps: PriceWriteDeps,
  filePath: string,
  pricing: ModelEntryPricing,
  source: ListedSource,
  checked: string,
  operationId: string,
): string | null {
  const { db } = deps;
  const row = db.prepare('SELECT id, title, body, content_hash FROM nodes WHERE file_path = ?')
    .get(filePath) as { id: string; title: string | null; body: string | null; content_hash: string | null } | undefined;
  if (!row) return 'The note no longer exists.';
  const fields = createFieldMap<unknown>();
  const stored = db.prepare('SELECT field_name, value_text, value_number, value_date, value_json FROM node_fields WHERE node_id = ?')
    .all(row.id) as Array<{ field_name: string; value_text: string | null; value_number: number | null; value_date: string | null; value_json: string | null }>;
  for (const field of stored) fields[field.field_name] = reconstructValue(field);
  for (const key of PRICE_KEYS) {
    const value = pricing[key];
    if (value === undefined) delete fields[PRICE_FIELDS[key]];
    else fields[PRICE_FIELDS[key]] = value;
  }
  fields['price_source'] = source;
  fields['price_checked'] = checked;
  const types = (db.prepare('SELECT schema_type FROM node_types WHERE node_id = ? ORDER BY sort_order, schema_type')
    .all(row.id) as Array<{ schema_type: string }>).map(t => t.schema_type);
  try {
    executeMutation(db, deps.writeLock, deps.vaultPath, {
      source: 'tool',
      node_id: row.id,
      file_path: filePath,
      title: row.title ?? '',
      types,
      fields,
      touchedFields: WRITTEN_FIELDS,
      body: row.body ?? '',
      ...(row.content_hash === null ? {} : { expectedDiskContentHash: row.content_hash }),
    }, deps.syncLogger, { operation_id: operationId });
    return null;
  } catch (error) {
    if (error instanceof ContentHashMismatchError) return 'The note has an edit the Engine has not read yet. Run again in a few seconds.';
    if (error instanceof StaleNodeError) return 'The note changed while the refresh was writing.';
    if (error instanceof PipelineError) {
      const first = error.validation?.issues.find(issue => issue.severity === 'error');
      return first ? `The note does not pass validation (${first.field ?? 'a field'}: ${first.message}), so it was not rewritten.` : error.message;
    }
    return error instanceof Error ? error.message : String(error);
  }
}

/** The entries a refresh covers: the one titled (enabled or not), else every enabled entry. */
export function refreshTargets(catalog: ModelCatalog, title: string | undefined): ModelCatalogEntry[] | null {
  const entries = catalog.entries();
  if (title === undefined) return entries.filter(e => e.enabled);
  const hit = entries.find(e => e.title === title);
  return hit ? [hit] : null;
}
