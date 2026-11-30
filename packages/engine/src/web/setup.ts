// packages/engine/src/web/setup.ts
import { ExaSearchProvider, type WebSearchProvider } from './provider.js';
import { BingSearchProvider } from './bing.js';
import { DuckDuckGoSearchProvider } from './duckduckgo.js';
import { SearxngSearchProvider, searxngSearchUrl } from './searxng.js';
import { WebSearchChain, type WebSearchFallbackReport } from './chain.js';
import { classifyFailure, NO_FALLBACK, type FallbackEvent } from '@vault/contract';
import type { UsageRecorder } from '../usage/recorder.js';

/** The providers that bill a key: only their refusals need the owner's attention (#757). */
const PAID_PROVIDERS = new Set(['exa']);

/** A search's fallbacks as records (#757), one per provider that failed. */
export function webSearchFallbackEvents(report: WebSearchFallbackReport): FallbackEvent[] {
  return report.failures.map((failure) => {
    const { reason, attention } = failure.outcome === 'blocked' ? { reason: 'blocked', attention: false }
      : failure.outcome === 'empty' ? { reason: 'no results', attention: false }
        : classifyFailure(failure.message, { paid: PAID_PROVIDERS.has(failure.provider) });
    return {
      service: 'web-search', failed: failure.provider, fallback: report.servedBy ?? NO_FALLBACK,
      reason, attention, detail: failure.message,
    };
  });
}

export interface BuiltWebSearch {
  search: WebSearchChain;
}

/**
 * Build web-search's provider chain from env (#539). Exa comes first when EXA_API_KEY is set,
 * SearXNG next when SEARXNG_URL names an instance, then the keyless scrapers (Bing, DuckDuckGo),
 * so web-search exists on every install. Only Exa is paid; the backups are not recorded in the
 * spend ledger, which holds paid calls. `recordFallback` receives each provider that failed a
 * search (#757).
 */
export function buildWebSearch(
  env: Record<string, string | undefined>,
  usageRecorder?: UsageRecorder,
  fetchImpl: typeof fetch = fetch,
  recordFallback?: (event: FallbackEvent) => void,
): BuiltWebSearch {
  const providers: WebSearchProvider[] = [];
  const key = env.EXA_API_KEY;
  if (key && key.trim()) providers.push(new ExaSearchProvider(key, fetchImpl, usageRecorder));
  const searxng = env.SEARXNG_URL?.trim();
  if (searxng) {
    const endpoint = searxngSearchUrl(searxng);
    if (endpoint) providers.push(new SearxngSearchProvider(endpoint, fetchImpl));
    else console.warn('[web-search] SEARXNG_URL is not an http(s) address; SearXNG left out');
  }
  providers.push(new BingSearchProvider(fetchImpl), new DuckDuckGoSearchProvider(fetchImpl));
  const onFallback = recordFallback
    ? (report: WebSearchFallbackReport) => { for (const event of webSearchFallbackEvents(report)) recordFallback(event); }
    : undefined;
  return { search: new WebSearchChain(providers, onFallback ? { onFallback } : {}) };
}
