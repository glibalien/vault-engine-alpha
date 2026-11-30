// packages/engine/src/web/searxng.ts
//
// Optional backup: a SearXNG instance the operator runs (#539), named by SEARXNG_URL. SearXNG
// combines many engines behind a JSON API, so when it is set it is tried before the scrapers.
// Its settings.yml must allow the json format (`search.formats: [html, json]`), or it answers 403.
import { WebBlockedError, WebError } from './errors.js';
import type { WebSearchProvider, WebSearchResult } from './provider.js';
import { BLOCK_STATUSES, firstResults, httpUrl } from './result-page.js';

const SEARXNG_TIMEOUT_MS = 10_000;

/** The instance's search endpoint, or null when SEARXNG_URL is not an http(s) address. */
export function searxngSearchUrl(base: string): URL | null {
  const root = httpUrl(base.trim());
  if (!root) return null;
  const url = new URL(root);
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/search`;
  url.search = '';
  url.hash = '';
  return url;
}

export class SearxngSearchProvider implements WebSearchProvider {
  readonly name = 'searxng';
  readonly emptyFallsThrough = true;

  constructor(
    private readonly endpoint: URL,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async search(query: string, opts: { numResults: number; signal?: AbortSignal }): Promise<WebSearchResult[]> {
    const url = new URL(this.endpoint);
    url.searchParams.set('q', query);
    url.searchParams.set('format', 'json');
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        headers: { accept: 'application/json' },
        signal: opts.signal ?? AbortSignal.timeout(SEARXNG_TIMEOUT_MS),
      });
    } catch (err) {
      throw new WebError('UPSTREAM_ERROR', `SearXNG search failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    // A refusal rests SearXNG like the scrapers (#539), so a rate-limited instance is not asked
    // again on every search. 403 most often means the json format is off, so say so.
    if (BLOCK_STATUSES.has(res.status)) {
      throw new WebBlockedError(res.status === 403
        ? 'SearXNG search failed: HTTP 403 (does its settings.yml list json under search.formats?)'
        : `SearXNG refused the search: HTTP ${res.status}`);
    }
    if (!res.ok) throw new WebError('UPSTREAM_ERROR', `SearXNG search failed: HTTP ${res.status}`);
    let body: { results?: Array<{ url?: unknown; title?: unknown; content?: unknown; publishedDate?: unknown }> };
    try {
      body = (await res.json()) as typeof body;
    } catch {
      throw new WebError('UPSTREAM_ERROR', 'SearXNG search failed: the answer was not JSON');
    }
    const results: WebSearchResult[] = [];
    for (const item of body.results ?? []) {
      const address = httpUrl(typeof item.url === 'string' ? item.url : undefined);
      if (!address) continue;
      const result: WebSearchResult = {
        title: typeof item.title === 'string' ? item.title.trim() : '',
        url: address,
        snippet: typeof item.content === 'string' ? item.content.trim() : '',
      };
      if (typeof item.publishedDate === 'string' && item.publishedDate) result.published = item.publishedDate;
      results.push(result);
    }
    return firstResults(results, opts.numResults);
  }
}
