// packages/engine/src/web/bing.ts
//
// Keyless backup: Bing's HTML results page (#539). Free and nothing to install, but it is a
// scrape: a change to the page's markup gives no results, and Bing may answer with a challenge
// instead. Either way the chain moves on to the next provider.
import { WebBlockedError, WebError } from './errors.js';
import type { WebSearchProvider, WebSearchResult } from './provider.js';
import {
  attribute,
  BLOCK_STATUSES,
  blocksStartingAt,
  BROWSER_HEADERS,
  firstResults,
  htmlText,
  httpUrl,
  SCRAPE_TIMEOUT_MS,
} from './result-page.js';

export const BING_ENDPOINT = 'https://www.bing.com/search';

/**
 * The real address behind a Bing result link. Result links go through `bing.com/ck/a`, whose
 * `u` parameter is `a1` followed by the address in URL-safe base64.
 */
export function bingTargetUrl(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href, 'https://www.bing.com');
  } catch {
    return null;
  }
  const isBing = url.hostname === 'bing.com' || url.hostname.endsWith('.bing.com');
  if (!isBing) return httpUrl(url.toString());
  if (url.pathname !== '/ck/a') return null;
  const encoded = url.searchParams.get('u');
  if (!encoded?.startsWith('a1')) return null;
  try {
    return httpUrl(Buffer.from(encoded.slice(2), 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

/** Results from a Bing results page; `blocked` when the page holds no result list at all. */
export function parseBingResults(html: string): { results: WebSearchResult[]; blocked: boolean } {
  const blocks = blocksStartingAt(html, /<li\s+class="b_algo\b/i);
  const results: WebSearchResult[] = [];
  for (const block of blocks) {
    const link = /<h2\b[^>]*>\s*<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(block);
    if (!link) continue;
    const url = bingTargetUrl(attribute(link[1] ?? '', 'href') ?? '');
    const title = htmlText(link[2] ?? '');
    if (!url || !title) continue;
    const caption = (/<p\b[^>]*class="[^"]*\bb_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(block)
      ?? /<div\b[^>]*class="[^"]*\bb_caption\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block))?.[1] ?? '';
    const snippet = htmlText(caption.replace(/<a\b[^>]*class="[^"]*\bb_algoReadMore\b[\s\S]*?<\/a>/gi, ' '));
    results.push({ title, url, snippet });
  }
  // A real "nothing found" page still has its result list; a challenge page has none.
  const blocked = results.length === 0 && !/\bid="b_results"/.test(html);
  return { results, blocked };
}

export class BingSearchProvider implements WebSearchProvider {
  readonly name = 'bing';
  readonly emptyFallsThrough = true;

  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async search(query: string, opts: { numResults: number; signal?: AbortSignal }): Promise<WebSearchResult[]> {
    const url = `${BING_ENDPOINT}?${new URLSearchParams({ q: query }).toString()}`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        headers: { ...BROWSER_HEADERS },
        redirect: 'follow',
        signal: opts.signal ?? AbortSignal.timeout(SCRAPE_TIMEOUT_MS),
      });
    } catch (err) {
      throw new WebError('UPSTREAM_ERROR', `Bing search failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (BLOCK_STATUSES.has(res.status)) throw new WebBlockedError(`Bing refused the search: HTTP ${res.status}`);
    if (!res.ok) throw new WebError('UPSTREAM_ERROR', `Bing search failed: HTTP ${res.status}`);
    const { results, blocked } = parseBingResults(await res.text());
    if (blocked) throw new WebBlockedError('Bing answered with a page that has no results list (a challenge page?)');
    return firstResults(results, opts.numResults);
  }
}
