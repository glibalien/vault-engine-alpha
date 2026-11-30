// packages/engine/tests/web/provider.test.ts
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ExaSearchProvider } from '../../src/web/provider.js';
import { buildWebSearch } from '../../src/web/setup.js';
import type { FallbackEvent } from '@vault/contract';
import { WebError } from '../../src/web/errors.js';

describe('ExaSearchProvider', () => {
  it('posts to Exa and maps results', async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
      requests.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify({ results: [{ title: 'T', url: 'https://x', text: 'snippet text', publishedDate: '2026-01-01' }] }), { status: 200 });
    }) as typeof fetch;
    const provider = new ExaSearchProvider('exa-key', fakeFetch);
    const results = await provider.search('vault engines', { numResults: 5 });
    expect(results[0]).toEqual({ title: 'T', url: 'https://x', snippet: 'snippet text', published: '2026-01-01' });
    expect(requests[0]?.url).toBe('https://api.exa.ai/search');
    expect((requests[0]?.init.headers as Record<string, string>)['x-api-key']).toBe('exa-key');
    expect(JSON.parse(String(requests[0]?.init.body)).numResults).toBe(5);
  });

  it('omits published when Exa returns none', async () => {
    const fakeFetch = (async () => new Response(JSON.stringify({ results: [{ title: 'T', url: 'https://x', text: 's' }] }), { status: 200 })) as typeof fetch;
    const results = await new ExaSearchProvider('k', fakeFetch).search('q', { numResults: 3 });
    expect('published' in results[0]!).toBe(false);
  });

  it('maps a non-200 Exa response to UPSTREAM_ERROR', async () => {
    const fakeFetch = (async () => new Response('sad', { status: 500 })) as typeof fetch;
    await expect(new ExaSearchProvider('k', fakeFetch).search('q', { numResults: 5 })).rejects.toMatchObject({ errorCode: 'UPSTREAM_ERROR' });
  });

  it('maps a network error to UPSTREAM_ERROR', async () => {
    const fakeFetch = (async () => { throw new Error('boom'); }) as typeof fetch;
    const promise = new ExaSearchProvider('k', fakeFetch).search('q', { numResults: 5 });
    await expect(promise).rejects.toBeInstanceOf(WebError);
    await expect(new ExaSearchProvider('k', fakeFetch).search('q', { numResults: 5 })).rejects.toMatchObject({ errorCode: 'UPSTREAM_ERROR' });
  });
});

describe('buildWebSearch', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('builds the keyless backups alone without EXA_API_KEY (#539)', () => {
    expect(buildWebSearch({}).search.providers).toEqual(['bing', 'duckduckgo']);
    expect(buildWebSearch({ EXA_API_KEY: '   ' }).search.providers).toEqual(['bing', 'duckduckgo']);
  });

  it('puts Exa first with EXA_API_KEY, then SearXNG when SEARXNG_URL is set', () => {
    expect(buildWebSearch({ EXA_API_KEY: 'exa-key' }).search.providers).toEqual(['exa', 'bing', 'duckduckgo']);
    expect(buildWebSearch({ EXA_API_KEY: 'exa-key', SEARXNG_URL: 'http://localhost:8888' }).search.providers)
      .toEqual(['exa', 'searxng', 'bing', 'duckduckgo']);
    expect(buildWebSearch({ SEARXNG_URL: 'http://localhost:8888' }).search.providers).toEqual(['searxng', 'bing', 'duckduckgo']);
  });

  it('leaves out a SEARXNG_URL that is not an http(s) address, with a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(buildWebSearch({ SEARXNG_URL: 'localhost:8888' }).search.providers).toEqual(['bing', 'duckduckgo']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('SEARXNG_URL'));
  });

  it('answers from Exa exactly as before when Exa works', async () => {
    const urls: string[] = [];
    const fakeFetch = (async (url: string | URL) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ results: [{ title: 'T', url: 'https://x', text: 's', publishedDate: '2026-01-01' }] }), { status: 200 });
    }) as typeof fetch;
    const out = await buildWebSearch({ EXA_API_KEY: 'k' }, undefined, fakeFetch).search.search('q', { numResults: 5 });
    expect(out).toEqual({ provider: 'exa', results: [{ title: 'T', url: 'https://x', snippet: 's', published: '2026-01-01' }], passedOver: [] });
    expect(urls).toEqual(['https://api.exa.ai/search']);
  });

  it('falls through an Exa failure to Bing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bingPage = '<ol id="b_results"><li class="b_algo"><h2><a href="https://example.org/a">A</a></h2>'
      + '<div class="b_caption"><p class="b_lineclamp2">About A</p></div></li></ol>';
    const fakeFetch = (async (url: string | URL) => String(url).startsWith('https://api.exa.ai')
      ? new Response('no credits', { status: 402 })
      : new Response(bingPage, { status: 200 })) as typeof fetch;
    const recorded: FallbackEvent[] = [];
    const out = await buildWebSearch({ EXA_API_KEY: 'k' }, undefined, fakeFetch, (e) => recorded.push(e)).search.search('q', { numResults: 5 });
    expect(out).toEqual({
      provider: 'bing',
      results: [{ title: 'A', url: 'https://example.org/a', snippet: 'About A' }],
      passedOver: [{ provider: 'exa', reason: 'Exa search failed: HTTP 402' }],
    });
    // Recorded for the owner, as a dead key or no credit (#757).
    expect(recorded).toEqual([{ service: 'web-search', failed: 'exa', fallback: 'bing', reason: 'HTTP 402', attention: true,
      detail: 'Exa search failed: HTTP 402' }]);
  });
});
