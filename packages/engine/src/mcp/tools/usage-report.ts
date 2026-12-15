import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { ok, type Issue } from './errors.js';
import { runUsageReport, type UsageGroupDim } from '../../usage/report.js';
import { readFallbacks } from '../../fallbacks/record.js';

/** Most fallback groups a report lists; `fallback_group_count` says how many there were. */
const FALLBACK_GROUPS_LIMIT = 50;

const DIMS = ['day', 'provider', 'model', 'service', 'purpose', 'conversation', 'experiment', 'variant',
  'sweep', 'run', 'source', 'stage', 'target', 'outcome', 'reported_model', 'cost_basis', 'key'] as const;

const paramsShape = {
  group_by: z.array(z.enum(DIMS)).default([])
    .describe('Composable grouping dimensions, e.g. ["day","provider"] for daily spend per provider or ["conversation"] for a per-conversation cost leaderboard. "key" is the paying API key\'s fingerprint (key_ref; null for rows recorded without one), so ["provider","key"] splits spend on a separate test key from the services\' own'),
  since: z.string().optional().describe('ISO 8601 lower bound (inclusive)'),
  until: z.string().optional().describe('ISO 8601 upper bound (inclusive)'),
  utc_offset_minutes: z.number().int().min(-840).max(840).default(0)
    .describe('Shift "day" bucketing to local days (e.g. -240 for EDT); default 0 = UTC days'),
  provider: z.string().optional(),
  service: z.string().optional(),
  model: z.string().optional(),
  purpose: z.string().optional(),
  experiment: z.string().optional(),
  conversation_id: z.string().optional(),
  sweep_ref: z.string().optional(),
  run_ref: z.string().optional(),
  source_ref: z.string().optional(),
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(1000).default(100),
  include_fallbacks: z.boolean().optional()
    .describe('List the silent fallbacks in the time range (a search provider passed over, a memory added without merging, a setting read as defaults). Default: listed when no filter but time is set'),
};

/** The filters that narrow a report to part of the spend; with none, it is the whole install's. */
const SPEND_FILTERS = ['provider', 'service', 'model', 'purpose', 'experiment', 'conversation_id', 'sweep_ref', 'run_ref', 'source_ref'] as const;

export function registerUsageReport(server: McpServer, db: Database.Database): void {
  server.tool(
    'usage-report',
    'Aggregate recorded spend by day/provider/model or sweep/run/source/stage/call outcome. The user may call this the Tally. With no filter but time (or include_fallbacks: true), also lists the silent fallbacks in range as fallbacks: what failed, why, what was used instead, how often, each with a plain line; attention: true marks one that will not fix itself (a paid provider refusing the key or its credit, a setting that could not be read), also warned as FALLBACKS_NEED_ATTENTION. Mention those to the user. Returns provider_reported_usd, estimated_usd, unpriced_events and incomplete_usage_events separately. confirmed_usd is what the provider log later confirmed for confirmed_events of these calls (Deepgram today), against confirmed_ledger_usd recorded for the same calls; cost_usd is unchanged by confirmation. cost_usd is a known subtotal combining actual charges and estimates, not a complete bill. Unknown events are not free. outcome is a call outcome, not proof of publication. Totals cover the full filtered range even when groups are limited; offset paginates groups. Warns with UNPRICED_MODELS for unavailable pricing. When no filter but time and provider openrouter is set, reconciliation compares OpenRouter-reported spend for its daily reading intervals in range (provider_usd) with the ledger total over the same hours, leaving out rows paid with another key (ledger_usd, gap_usd); the 5.5% OpenRouter credit-purchase fee is in neither.',
    paramsShape,
    async (params) => {
      const result = runUsageReport(db, {
        groupBy: params.group_by as UsageGroupDim[],
        since: params.since,
        until: params.until,
        utcOffsetMinutes: params.utc_offset_minutes,
        provider: params.provider,
        service: params.service,
        model: params.model,
        purpose: params.purpose,
        experiment: params.experiment,
        conversationId: params.conversation_id,
        limit: params.limit,
        offset: params.offset,
        sweepRef: params.sweep_ref,
        runRef: params.run_ref,
        sourceRef: params.source_ref,
      });
      const warnings: Issue[] = [];
      if (result.unpriced.length > 0) {
        const providerPriced = result.unpriced.filter((u) => u.provider_priced);
        warnings.push({
          code: 'UNPRICED_MODELS',
          severity: 'warning',
          message: `${result.unpriced.reduce((n, u) => n + u.events, 0)} event(s) in range have no pricing row — cost_usd totals undercount. Models: ${result.unpriced.map((u) => u.model ?? '(none)').join(', ')}`
            + (providerPriced.length > 0
              ? `. ${providerPriced.map((u) => u.model).join(', ')} has no rate of its own: those calls reported no provider charge and the ledger had too few charged calls to estimate them from (the Engine retries at its next start); a pricing row can't fix them.`
              : ''),
          details: { unpriced: result.unpriced },
        });
      }
      const listFallbacks = params.include_fallbacks ?? SPEND_FILTERS.every((key) => params[key] === undefined);
      const fallbacks = listFallbacks
        ? readFallbacks(db, { since: params.since, until: params.until }, FALLBACK_GROUPS_LIMIT)
        : null;
      const needAttention = fallbacks?.groups.filter((group) => group.attention) ?? [];
      if (needAttention.length > 0) {
        warnings.push({
          code: 'FALLBACKS_NEED_ATTENTION',
          severity: 'warning',
          message: `Needs attention: ${needAttention.map((group) => group.line).join(' ')}`,
          details: { services: [...new Set(needAttention.map((group) => group.service))] },
        });
      }
      return ok({
        groups: result.groups,
        ...(result.group_count !== undefined ? { group_count: result.group_count } : {}),
        totals: result.totals,
        ...(result.reconciliation ? { reconciliation: result.reconciliation } : {}),
        ...(fallbacks ? { fallbacks: fallbacks.groups, fallback_group_count: fallbacks.group_count } : {}),
      }, warnings);
    },
  );
}
