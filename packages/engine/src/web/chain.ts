// packages/engine/src/web/chain.ts
//
// web-search's providers in order (#539): Exa when a key is set, then SearXNG when SEARXNG_URL is
// set, then Bing and DuckDuckGo, which need nothing. Any error from one moves on to the next; so
// does an empty answer from a backup (`emptyFallsThrough`). A backup that answers with a block is
// rested for `restMs` so a backend that is refusing us is not asked on every call.
import { WebBlockedError, WebError } from './errors.js';
import type { PassedOverProvider, WebSearch, WebSearchProvider, WebSearchResponse } from './provider.js';

export const BLOCK_REST_MS = 15 * 60_000;

/** A provider that was asked and gave no usable answer. A provider skipped while resting is none. */
export interface WebSearchAttemptFailure {
  provider: string;
  outcome: 'error' | 'blocked' | 'empty';
  message: string;
}

/** What a search fell back from, for the fallback record (#757). `servedBy` is the provider whose
 *  answer had results, or null when none had any. A backup's empty answer always counts: a reader
 *  that a page change broke finds nothing on every search without raising an error. */
export interface WebSearchFallbackReport {
  servedBy: string | null;
  failures: WebSearchAttemptFailure[];
}

export interface WebSearchChainOptions {
  now?: () => number;
  restMs?: number;
  /** Where a fallback is logged; never given the query. */
  log?: (message: string) => void;
  /** Told of every search some provider failed, never the query (#757). Its errors are ignored. */
  onFallback?: (report: WebSearchFallbackReport) => void;
}

export class WebSearchChain implements WebSearch {
  private readonly restingUntil = new Map<string, number>();

  constructor(
    private readonly chain: readonly WebSearchProvider[],
    private readonly opts: WebSearchChainOptions = {},
  ) {
    if (chain.length === 0) throw new Error('a web search chain needs at least one provider');
  }

  get providers(): string[] {
    return this.chain.map((provider) => provider.name);
  }

  async search(query: string, opts: { numResults: number }): Promise<WebSearchResponse> {
    const now = this.opts.now ?? Date.now;
    const passedOver: PassedOverProvider[] = [];
    const failures: WebSearchAttemptFailure[] = [];
    let firstEmpty: PassedOverProvider | undefined;
    for (const provider of this.chain) {
      const until = this.restingUntil.get(provider.name);
      if (until !== undefined && until > now()) {
        passedOver.push({ provider: provider.name, reason: `resting after a block until ${new Date(until).toISOString()}` });
        continue;
      }
      try {
        const results = await provider.search(query, { numResults: opts.numResults });
        if (results.length === 0 && provider.emptyFallsThrough) {
          const empty = { provider: provider.name, reason: 'no results' };
          firstEmpty ??= empty;
          passedOver.push(empty);
          failures.push({ provider: provider.name, outcome: 'empty', message: 'no results' });
          continue;
        }
        this.restingUntil.delete(provider.name);
        this.report({ servedBy: provider.name, failures });
        return this.answer({ provider: provider.name, results, passedOver });
      } catch (err) {
        const blocked = err instanceof WebBlockedError;
        if (blocked) this.restingUntil.set(provider.name, now() + (this.opts.restMs ?? BLOCK_REST_MS));
        const message = err instanceof Error ? err.message : String(err);
        passedOver.push({ provider: provider.name, reason: message });
        failures.push({ provider: provider.name, outcome: blocked ? 'blocked' : 'error', message });
      }
    }
    // No provider found anything: served by none for the record, whoever answered empty.
    this.report({ servedBy: null, failures });
    // At least one provider did answer: an empty result, as before.
    if (firstEmpty) {
      const answered = firstEmpty;
      return this.answer({ provider: answered.provider, results: [], passedOver: passedOver.filter((p) => p !== answered) });
    }
    const reasons = passedOver.map((p) => `${p.provider}: ${p.reason}`).join('; ');
    this.log(`[web-search] every provider failed (${reasons})`);
    throw new WebError('UPSTREAM_ERROR', `Web search failed. ${reasons}`);
  }

  private report(report: WebSearchFallbackReport): void {
    if (report.failures.length === 0 || !this.opts.onFallback) return;
    try {
      this.opts.onFallback(report);
    } catch {
      // The record is best-effort; a search never fails for it.
    }
  }

  private answer(response: WebSearchResponse): WebSearchResponse {
    if (response.passedOver.length > 0) {
      const reasons = response.passedOver.map((p) => `${p.provider}: ${p.reason}`).join('; ');
      this.log(`[web-search] served by ${response.provider} (${reasons})`);
    }
    return response;
  }

  private log(message: string): void {
    (this.opts.log ?? console.warn)(message);
  }
}
