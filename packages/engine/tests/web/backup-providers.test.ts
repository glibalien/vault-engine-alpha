// packages/engine/tests/web/backup-providers.test.ts
//
// The keyless web-search backups (#539) read saved pages; no test touches the network.
// bing-results.html is a real Bing page trimmed to its result list; duckduckgo-challenge.html is
// the real page DuckDuckGo sent instead of results; duckduckgo-results.html is hand-written
// (no live results page could be fetched), see its header.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BingSearchProvider, bingTargetUrl, parseBingResults } from '../../src/web/bing.js';
import {
  DuckDuckGoSearchProvider,
  duckDuckGoTargetUrl,
  isDuckDuckGoChallenge,
  parseDuckDuckGoResults,
} from '../../src/web/duckduckgo.js';
import { SearxngSearchProvider, searxngSearchUrl } from '../../src/web/searxng.js';
import { decodeEntities, htmlText } from '../../src/web/result-page.js';
import { WebBlockedError, WebError } from '../../src/web/errors.js';
import { WebSearchChain } from '../../src/web/chain.js';

const fixture = (name: string) =>
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../fixtures/web', name), 'utf8');

function fakeFetch(respond: (url: string, init: RequestInit) => Response) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    return respond(url, init ?? {});
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const html = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html' } });

describe('result page text', () => {
  it('decodes entities once and drops inline tags without a space', () => {
    expect(decodeEntities('a &amp;lt; b &#0183;&#32;c &#x2014; &rsquo;')).toBe('a &lt; b · c — ’');
    expect(htmlText('<strong>SQLite WAL Mode</strong>: How <span>it</span>&nbsp;works')).toBe('SQLite WAL Mode: How it works');
    expect(htmlText('<p>one</p><p>two</p><script>x()</script>')).toBe('one two');
  });
});

describe('Bing', () => {
  it('reads titles, real addresses and snippets from a saved results page', () => {
    const { results, blocked } = parseBingResults(fixture('bing-results.html'));
    expect(blocked).toBe(false);
    expect(results).toHaveLength(5);
    expect(results[0]).toEqual({
      title: 'Write-Ahead Logging - SQLite',
      url: 'https://sqlite.org/wal.html',
      snippet: expect.stringContaining('The persistence of WAL mode means'),
    });
    expect(results[1]?.title).toBe('SQLite WAL Mode: How Write-Ahead Logging Works and When to …');
    for (const result of results) {
      expect(result.url).toMatch(/^https:\/\//);
      expect(result.url).not.toContain('bing.com');
      expect(result.snippet.length).toBeGreaterThan(20);
    }
  });

  it('unwraps the ck/a redirect and keeps direct links', () => {
    const wrapped = 'https://www.bing.com/ck/a?!&&p=0&u=a1' + Buffer.from('https://example.org/a?b=1').toString('base64url') + '&ntb=1';
    expect(bingTargetUrl(wrapped)).toBe('https://example.org/a?b=1');
    expect(bingTargetUrl('https://example.org/direct')).toBe('https://example.org/direct');
    expect(bingTargetUrl('https://www.bing.com/images/search?q=x')).toBeNull();
    expect(bingTargetUrl('https://www.bing.com/ck/a?u=zz')).toBeNull();
    const notHttp = 'https://www.bing.com/ck/a?u=a1' + Buffer.from('javascript:alert(1)').toString('base64url');
    expect(bingTargetUrl(notHttp)).toBeNull();
  });

  it('calls a page with no result list a block, and a list with no results an empty answer', () => {
    expect(parseBingResults('<html><body>Verify you are human</body></html>').blocked).toBe(true);
    expect(parseBingResults('<ol id="b_results"><li class="b_no">No results</li></ol>')).toEqual({ results: [], blocked: false });
  });

  it('sends one GET with the query and caps the results', async () => {
    const { fetchImpl, calls } = fakeFetch(() => html(fixture('bing-results.html')));
    const results = await new BingSearchProvider(fetchImpl).search('sqlite wal mode', { numResults: 2 });
    expect(results).toHaveLength(2);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://www.bing.com/search?q=sqlite+wal+mode');
    expect((calls[0]?.init.headers as Record<string, string>)['user-agent']).toMatch(/Mozilla/);
  });

  it('reads a 429 or a challenge page as a block, and other failures as errors', async () => {
    await expect(new BingSearchProvider(fakeFetch(() => html('slow down', 429)).fetchImpl).search('q', { numResults: 5 }))
      .rejects.toBeInstanceOf(WebBlockedError);
    await expect(new BingSearchProvider(fakeFetch(() => html('<html>challenge</html>')).fetchImpl).search('q', { numResults: 5 }))
      .rejects.toBeInstanceOf(WebBlockedError);
    const down = new BingSearchProvider(fakeFetch(() => html('oops', 500)).fetchImpl).search('q', { numResults: 5 });
    await expect(down).rejects.toBeInstanceOf(WebError);
    await expect(down).rejects.not.toBeInstanceOf(WebBlockedError);
    const offline = (async () => { throw new Error('ECONNRESET'); }) as unknown as typeof fetch;
    await expect(new BingSearchProvider(offline).search('q', { numResults: 5 })).rejects.toMatchObject({
      errorCode: 'UPSTREAM_ERROR',
      message: expect.stringContaining('ECONNRESET'),
    });
  });
});

describe('DuckDuckGo', () => {
  it('reads results, leaving out ads and repeated addresses once capped', async () => {
    const parsed = parseDuckDuckGoResults(fixture('duckduckgo-results.html'));
    expect(parsed.map((r) => r.url)).toEqual([
      'https://sqlite.org/wal.html',
      'https://docs.example.org/guides/sqlite-wal?ref=ddg',
      'https://sqlite.org/wal.html',
      'https://www.example.net/wal-checkpoints',
    ]);
    expect(parsed[0]?.title).toBe('Write-Ahead Logging - SQLite');
    expect(parsed[0]?.snippet).toContain('a new "Write-Ahead Log" option');
    expect(parsed[1]).toMatchObject({ title: 'SQLite WAL mode: readers & writers', snippet: expect.stringContaining('— here\'s when') });

    const { fetchImpl } = fakeFetch(() => html(fixture('duckduckgo-results.html')));
    const results = await new DuckDuckGoSearchProvider(fetchImpl).search('sqlite wal mode', { numResults: 10 });
    expect(results.map((r) => r.url)).toEqual([
      'https://sqlite.org/wal.html',
      'https://docs.example.org/guides/sqlite-wal?ref=ddg',
      'https://www.example.net/wal-checkpoints',
    ]);
  });

  it('unwraps uddg links and drops ad links', () => {
    expect(duckDuckGoTargetUrl('//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fx&rut=0')).toBe('https://example.org/x');
    expect(duckDuckGoTargetUrl('https://duckduckgo.com/y.js?ad_domain=example.com')).toBeNull();
    expect(duckDuckGoTargetUrl('https://example.org/direct')).toBe('https://example.org/direct');
  });

  it('recognises its challenge page, from the real one', () => {
    expect(isDuckDuckGoChallenge(fixture('duckduckgo-challenge.html'))).toBe(true);
    expect(isDuckDuckGoChallenge(fixture('duckduckgo-results.html'))).toBe(false);
  });

  it('posts the query once and reads a 202 or a challenge page as a block', async () => {
    const { fetchImpl, calls } = fakeFetch(() => html(fixture('duckduckgo-challenge.html'), 202));
    await expect(new DuckDuckGoSearchProvider(fetchImpl).search('sqlite wal mode', { numResults: 5 }))
      .rejects.toBeInstanceOf(WebBlockedError);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://html.duckduckgo.com/html/');
    expect(calls[0]?.init.method).toBe('POST');
    expect(String(calls[0]?.init.body)).toBe('q=sqlite+wal+mode&b=');

    const challengeAt200 = fakeFetch(() => html(fixture('duckduckgo-challenge.html'), 200)).fetchImpl;
    await expect(new DuckDuckGoSearchProvider(challengeAt200).search('q', { numResults: 5 }))
      .rejects.toBeInstanceOf(WebBlockedError);
  });
});

describe('SearXNG', () => {
  it('builds the search endpoint from SEARXNG_URL', () => {
    expect(searxngSearchUrl('http://localhost:8888')?.toString()).toBe('http://localhost:8888/search');
    expect(searxngSearchUrl(' https://search.example.org/searx/ ')?.toString()).toBe('https://search.example.org/searx/search');
    expect(searxngSearchUrl('localhost:8888')).toBeNull();
    expect(searxngSearchUrl('ftp://example.org')).toBeNull();
  });

  it('asks for JSON and maps results, keeping a published date', async () => {
    const { fetchImpl, calls } = fakeFetch(() => new Response(JSON.stringify({
      results: [
        { url: 'https://example.org/a', title: ' A ', content: 'about a', publishedDate: '2026-11-01T00:00:00' },
        { url: 'javascript:void(0)', title: 'bad' },
        { url: 'https://example.org/b', title: 'B', content: null },
      ],
    }), { status: 200 }));
    const provider = new SearxngSearchProvider(searxngSearchUrl('http://localhost:8888')!, fetchImpl);
    const results = await provider.search('wal mode', { numResults: 5 });
    expect(calls[0]?.url).toBe('http://localhost:8888/search?q=wal+mode&format=json');
    expect(results).toEqual([
      { url: 'https://example.org/a', title: 'A', snippet: 'about a', published: '2026-11-01T00:00:00' },
      { url: 'https://example.org/b', title: 'B', snippet: '' },
    ]);
  });

  it('says what a 403 usually means, and treats it as a block', async () => {
    const provider = new SearxngSearchProvider(searxngSearchUrl('http://localhost:8888')!, fakeFetch(() => html('forbidden', 403)).fetchImpl);
    const failure = provider.search('q', { numResults: 5 });
    await expect(failure).rejects.toBeInstanceOf(WebBlockedError);
    await expect(failure).rejects.toMatchObject({ message: expect.stringContaining('search.formats') });
  });

  it('is rested by the chain after a 429, like the scrapers', async () => {
    const searx = fakeFetch(() => html('slow down', 429));
    const chain = new WebSearchChain([
      new SearxngSearchProvider(searxngSearchUrl('http://localhost:8888')!, searx.fetchImpl),
      { name: 'bing', emptyFallsThrough: true, async search() { return [{ title: 'B', url: 'https://b', snippet: '' }]; } },
    ], { log: () => {} });
    const first = await chain.search('q', { numResults: 5 });
    expect(first.passedOver).toEqual([{ provider: 'searxng', reason: 'SearXNG refused the search: HTTP 429' }]);
    const second = await chain.search('q', { numResults: 5 });
    expect(second.provider).toBe('bing');
    expect(second.passedOver[0]?.reason).toContain('resting after a block');
    expect(searx.calls).toHaveLength(1);
  });

  it('fails an ordinary server error without resting', async () => {
    const provider = new SearxngSearchProvider(searxngSearchUrl('http://localhost:8888')!, fakeFetch(() => html('oops', 500)).fetchImpl);
    const failure = provider.search('q', { numResults: 5 });
    await expect(failure).rejects.toBeInstanceOf(WebError);
    await expect(failure).rejects.not.toBeInstanceOf(WebBlockedError);
  });
});
