// packages/engine/src/web/result-page.ts
//
// Reading a search engine's results page (#539). The keyless backups scrape HTML, so these
// helpers stay small and forgiving: a page that changes its markup gives no results, and the
// chain then asks the next provider.
import { SNIPPET_MAX_CHARS, type WebSearchResult } from './provider.js';

/** What a scraper sends: a common desktop browser's headers. One request per call. */
export const BROWSER_HEADERS: Readonly<Record<string, string>> = {
  'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-language': 'en-US,en;q=0.9',
};

export const SCRAPE_TIMEOUT_MS = 10_000;

/** HTTP answers that mean a backup is refusing or rate-limiting scripted traffic, not that it failed. */
export const BLOCK_STATUSES: ReadonlySet<number> = new Set([202, 403, 429]);

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  hellip: '…', mdash: '—', ndash: '–', middot: '·', bull: '•',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»',
  copy: '©', reg: '®', trade: '™',
};

/** Decode HTML character references in one pass, so `&amp;lt;` stays `&lt;`. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, ref: string) => {
    if (ref.startsWith('#')) {
      const hex = ref[1] === 'x' || ref[1] === 'X';
      const code = Number.parseInt(ref.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[ref.toLowerCase()] ?? whole;
  });
}

/**
 * The text an HTML fragment shows: tags dropped, entities decoded, white space folded. Inline
 * formatting tags go without a trace (`<b>WAL</b>:` reads `WAL:`); any other tag parts words.
 */
export function htmlText(fragment: string): string {
  const withoutTags = fragment
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/?(?:b|strong|em|i|u|mark|small|sup|sub|wbr)\b[^>]*>/gi, '')
    .replace(/<[^>]*>/g, ' ');
  return decodeEntities(withoutTags).replace(/\s+/g, ' ').trim();
}

/** An attribute's value from an opening tag's attribute text, entities decoded. */
export function attribute(attrs: string, name: string): string | undefined {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(attrs);
  if (!match) return undefined;
  return decodeEntities(match[1] ?? match[2] ?? match[3] ?? '');
}

/** The address when it is an absolute http(s) URL, else null. */
export function httpUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

/** At most `n` results, the first of each address kept, snippets capped as Exa's are. */
export function firstResults(results: readonly WebSearchResult[], n: number): WebSearchResult[] {
  const seen = new Set<string>();
  const kept: WebSearchResult[] = [];
  for (const result of results) {
    if (seen.has(result.url)) continue;
    seen.add(result.url);
    kept.push({ ...result, snippet: result.snippet.slice(0, SNIPPET_MAX_CHARS) });
    if (kept.length >= n) break;
  }
  return kept;
}

/** Split a page into the blocks that start where `start` matches, each running to the next. */
export function blocksStartingAt(html: string, start: RegExp): string[] {
  const flags = start.flags.includes('g') ? start.flags : `${start.flags}g`;
  const pattern = new RegExp(start.source, flags);
  const starts: number[] = [];
  for (let match = pattern.exec(html); match !== null; match = pattern.exec(html)) {
    starts.push(match.index);
    if (match[0].length === 0) pattern.lastIndex++;
  }
  return starts.map((at, i) => html.slice(at, starts[i + 1] ?? html.length));
}
