// packages/engine/src/mcp/tools/refresh-model-pricing.ts
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ok, fail } from './errors.js';
import type { ModelCatalog } from '../../settings/models.js';
import type { NoteWriterDeps } from '../../settings/note.js';
import {
  decideRefresh, holdsPriceFields, listedPrices, refreshTargets, toWirePricing, writeListedPrice,
  type PriceDifference, type RefreshAction, type RefreshStatus,
} from '../../settings/price-refresh.js';
import { createOperation, discardOperation, finalizeOperation } from '../../undo/operation.js';
import { calendarDate, wikiTimeZone } from '../../wiki/today.js';

export interface RefreshModelPricingDeps {
  catalog: ModelCatalog;
  noteDeps: NoteWriterDeps;
  onCatalogChange?: () => void;
  fetchImpl?: typeof fetch;
  /** The current time, for `price_checked`; injectable for tests. */
  now?: () => number;
}

interface EntryReport {
  title: string;
  provider: string;
  model: string;
  price: ReturnType<typeof toWirePricing>;
  price_source: string;
  price_checked: string | null;
  listed: ReturnType<typeof toWirePricing>;
  listed_source: string | null;
  status: RefreshStatus;
  difference: PriceDifference[];
  action: RefreshAction;
  reason?: string;
  written?: boolean;
  skipped?: string;
}

const DESCRIPTION =
  "Re-check the prices on Settings/Models notes against where each provider lists them, and record where each price came from. "
  + 'Dry run by default: each model shows its price, the listed price and the difference. With dry_run: false the listed price is written into the note '
  + '(price_input, price_output, price_cache_read, price_cache_write; a cache price the listing lacks is removed) with price_source and price_checked (today). '
  + "Sources: OpenRouter's model list (openrouter), the Fireworks model page (fireworks-page), and for Anthropic and OpenAI, which list no prices, the suite's static table (static-table). "
  + 'A note with no price_source counts as manual, and a manual price is replaced only with overwrite_manual: true; so are price fields that do not read as a price, whatever their source. '
  + 'Once replaced, the note names the provider as its source and every later refresh with dry_run: false updates it to whatever the provider lists, so read the dry run first; set price_source back to manual to keep a price as it is. A note with no price at all gets the listed one. '
  + 'A model with no listed price, or whose lookup failed, is left as it is, with the reason. Covers every enabled catalog model, or the one named by title (enabled or not). '
  + 'Needs no provider key. One run is one undo: the result\'s operation_id goes to undo-operations. Past ledger rows keep the prices they were recorded at.';

/**
 * Registered only when both `modelCatalog` and `settingsNoteDeps` exist (see registerAllTools),
 * beside `add-model`. Reads the catalog, looks the listed prices up (awaiting the network), then
 * reads the catalog again and decides and writes with no await in between, so a note edited
 * while prices were being fetched is decided on what it says now.
 */
export function registerRefreshModelPricing(server: McpServer, deps: RefreshModelPricingDeps): void {
  const { catalog, noteDeps, onCatalogChange } = deps;
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const now = deps.now ?? Date.now;

  server.tool(
    'refresh-model-pricing',
    DESCRIPTION,
    {
      title: z.string().optional().describe('One catalog model by its title (enabled or not); omit for every enabled model'),
      dry_run: z.boolean().optional().describe('Default true: report only. false writes the listed prices'),
      overwrite_manual: z.boolean().optional().describe('Also replace manual prices (a note with no price_source counts as manual). Default false'),
    },
    async ({ title, dry_run, overwrite_manual }) => {
      const dryRun = dry_run ?? true;
      const overwriteManual = overwrite_manual ?? false;
      const targets = refreshTargets(catalog, title);
      if (targets === null) return fail('NOT_FOUND', `no catalog model is titled "${title}" — get-settings {domain: "models"} lists them`);

      try {
        const listed = await listedPrices(targets, fetchImpl);

        // Read the catalog again: the lookups awaited the network, and a note may have changed.
        const current = new Map(catalog.entries().map(e => [e.title, e]));
        const checked = calendarDate(now(), wikiTimeZone(noteDeps.db));
        const reports: EntryReport[] = [];
        const toWrite: Array<{ report: EntryReport; path: string }> = [];
        for (const target of targets) {
          const entry = current.get(target.title);
          const path = catalog.pathOf(target.title);
          const listedPrice = listed.get(target.title)!;
          if (!entry || !path || entry.model !== target.model || entry.provider !== target.provider) {
            reports.push({
              ...baseReport(target, listedPrice), status: 'failed', difference: [], action: 'none',
              reason: 'The note changed while prices were being looked up. Run again.',
            });
            continue;
          }
          const decision = decideRefresh(entry, listedPrice, holdsPriceFields(noteDeps.db, path), overwriteManual);
          const report: EntryReport = {
            ...baseReport(entry, listedPrice),
            status: decision.status,
            difference: decision.difference,
            action: decision.action,
            ...(decision.reason !== undefined ? { reason: decision.reason } : {}),
          };
          reports.push(report);
          if (decision.action === 'update' || decision.action === 'mark_checked') toWrite.push({ report, path });
        }

        const counts = countsOf(reports);
        if (dryRun || toWrite.length === 0) {
          return ok({ dry_run: dryRun, ...(dryRun ? { would_write: toWrite.length } : { written: 0, skipped_count: 0 }), counts, models: reports });
        }

        const operationId = createOperation(noteDeps.db, {
          source_tool: 'refresh-model-pricing',
          description: `refresh-model-pricing: ${toWrite.length} model note${toWrite.length === 1 ? '' : 's'}`,
        });
        let written = 0;
        try {
          for (const { report, path } of toWrite) {
            const pricing = listed.get(report.title)!;
            const skipped = writeListedPrice(noteDeps, path, pricing.pricing!, pricing.source!, checked, operationId);
            if (skipped === null) {
              report.written = true;
              written++;
            } else {
              report.written = false;
              report.skipped = skipped;
            }
          }
        } finally {
          if (written > 0) finalizeOperation(noteDeps.db, operationId);
          else discardOperation(noteDeps.db, operationId);
        }
        if (written > 0) {
          // The tool-write seam invalidates too; this keeps the tool self-contained, as add-model does.
          catalog.invalidate();
          catalog.bumpVersion();
          onCatalogChange?.();
        }
        return ok({
          dry_run: false,
          ...(written > 0 ? { operation_id: operationId } : {}),
          written,
          skipped_count: toWrite.length - written,
          counts,
          models: reports,
        });
      } catch (err) {
        return fail('INTERNAL_ERROR', err instanceof Error ? err.message : String(err));
      }
    },
  );
}

function baseReport(
  entry: { title: string; provider: string; model: string; pricing?: Parameters<typeof toWirePricing>[0]; priceSource?: string; priceChecked?: string },
  listed: { pricing: Parameters<typeof toWirePricing>[0]; source: string | null },
): Pick<EntryReport, 'title' | 'provider' | 'model' | 'price' | 'price_source' | 'price_checked' | 'listed' | 'listed_source'> {
  return {
    title: entry.title,
    provider: entry.provider,
    model: entry.model,
    price: toWirePricing(entry.pricing),
    price_source: entry.priceSource ?? 'manual',
    price_checked: entry.priceChecked ?? null,
    listed: toWirePricing(listed.pricing),
    listed_source: listed.source,
  };
}

function countsOf(reports: readonly EntryReport[]): Record<RefreshStatus, number> & { keep_manual: number } {
  const counts = { unchanged: 0, changed: 0, new_price: 0, no_listed_price: 0, failed: 0, keep_manual: 0 };
  for (const report of reports) {
    counts[report.status]++;
    if (report.action === 'keep_manual') counts.keep_manual++;
  }
  return counts;
}
