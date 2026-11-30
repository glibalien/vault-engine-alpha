// packages/engine/src/web/duckduckgo.ts
//
// Keyless backup: DuckDuckGo's HTML results page (#539), the page the Python `ddgs` library
// reads. DuckDuckGo often answers scripted requests with a challenge (HTTP 202 and an "anomaly"
// page) instead of results; that reads as a block, and the chain rests it for a while.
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

export const DUCKDUCKGO_ENDPOINT = 'https://html.duckduckgo.com/html/';

/**
 * The real address behind a DuckDuckGo result link: `//duckduckgo.com/l/?uddg=<address>`, or
 * the address itself. An ad's link (`duckduckgo.com/y.js`) has none.
 */
export function duckDuckGoTargetUrl(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href, 'https://duckduckgo.com');
  } catch {
    return null;
  }
  const isDuckDuckGo = url.hostname === 'duckduckgo.com' || url.hostname.endsWith('.duckduckgo.com');
  if (!isDuckDuckGo) return httpUrl(url.toString());
  if (url.pathname !== '/l/') return null;
  return httpUrl(url.searchParams.get('uddg') ?? undefined);
}

/** True for DuckDuckGo's challenge page ("anomaly"), whatever status it came with. */
export function isDuckDuckGoChallenge(html: string): boolean {
  return /anomaly-modal|class="anomaly|bots use DuckDuckGo too/i.test(html);
}

/** Results from a DuckDuckGo HTML results page, ads left out. */
export function parseDuckDuckGoResults(html: string): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  for (const block of blocksStartingAt(html, /<div\s+class="result\b/i)) {
    const opening = /^<div\s+class="([^"]*)"/i.exec(block)?.[1] ?? '';
    if (/\bresult--ad\b/.test(opening)) continue;
    const link = /<a\b([^>]*\bclass="[^"]*\bresult__a\b[^"]*"[^>]*)>([\s\S]*?)<\/a>/i.exec(block);
    if (!link) continue;
    const url = duckDuckGoTargetUrl(attribute(link[1] ?? '', 'href') ?? '');
    const title = htmlText(link[2] ?? '');
    if (!url || !title) continue;
    const snippet = /<(a|div)\b[^>]*\bclass="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/\1>/i.exec(block)?.[2] ?? '';
    results.push({ title, url, snippet: htmlText(snippet) });
  }
  return results;
}

export class DuckDuckGoSearchProvider implements WebSearchProvider {
  readonly name = 'duckduckgo';
  readonly emptyFallsThrough = true;

  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async search(query: string, opts: { numResults: number; signal?: AbortSignal }): Promise<WebSearchResult[]> {
    let res: Response;
    try {
      res = await this.fetchImpl(DUCKDUCKGO_ENDPOINT, {
        method: 'POST',
        headers: { ...BROWSER_HEADERS, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ q: query, b: '' }).toString(),
        redirect: 'follow',
        signal: opts.signal ?? AbortSignal.timeout(SCRAPE_TIMEOUT_MS),
      });
    } catch (err) {
      throw new WebError('UPSTREAM_ERROR', `DuckDuckGo search failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (BLOCK_STATUSES.has(res.status)) throw new WebBlockedError(`DuckDuckGo refused the search: HTTP ${res.status}`);
    if (!res.ok) throw new WebError('UPSTREAM_ERROR', `DuckDuckGo search failed: HTTP ${res.status}`);
    const html = await res.text();
    if (isDuckDuckGoChallenge(html)) throw new WebBlockedError('DuckDuckGo answered with its bot challenge');
    return firstResults(parseDuckDuckGoResults(html), opts.numResults);
  }
}
