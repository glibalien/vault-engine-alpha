// packages/engine/tests/web/chain.test.ts
import { describe, it, expect } from 'vitest';
import { WebSearchChain, type WebSearchFallbackReport } from '../../src/web/chain.js';
import { webSearchFallbackEvents } from '../../src/web/setup.js';
import { WebBlockedError, WebError } from '../../src/web/errors.js';
import type { WebSearchProvider, WebSearchResult } from '../../src/web/provider.js';

const hit = (url: string): WebSearchResult => ({ title: url, url, snippet: '' });

function provider(
  name: string,
  answer: () => WebSearchResult[] | Error,
  opts: { emptyFallsThrough?: boolean } = {},
): WebSearchProvider & { calls: number } {
  const p = {
    name,
    calls: 0,
    ...(opts.emptyFallsThrough ? { emptyFallsThrough: true } : {}),
    async search() {
      p.calls++;
      const out = answer();
      if (out instanceof Error) throw out;
      return out;
    },
  };
  return p;
}

const quiet = { log: () => {} };

describe('WebSearchChain', () => {
  it('returns the first provider\'s answer and asks no other', async () => {
    const exa = provider('exa', () => [hit('https://a')]);
    const bing = provider('bing', () => [hit('https://b')], { emptyFallsThrough: true });
    const out = await new WebSearchChain([exa, bing], quiet).search('q', { numResults: 5 });
    expect(out).toEqual({ provider: 'exa', results: [hit('https://a')], passedOver: [] });
    expect(bing.calls).toBe(0);
  });

  it('falls through any Exa failure to the backup, naming what it passed over', async () => {
    const logs: string[] = [];
    const exa = provider('exa', () => new WebError('UPSTREAM_ERROR', 'Exa search failed: HTTP 402'));
    const bing = provider('bing', () => [hit('https://b')], { emptyFallsThrough: true });
    const out = await new WebSearchChain([exa, bing], { log: (m) => logs.push(m) }).search('secret words', { numResults: 5 });
    expect(out.provider).toBe('bing');
    expect(out.passedOver).toEqual([{ provider: 'exa', reason: 'Exa search failed: HTTP 402' }]);
    expect(logs).toEqual(['[web-search] served by bing (exa: Exa search failed: HTTP 402)']);
    expect(logs.join(' ')).not.toContain('secret words');
  });

  it('keeps Exa\'s empty answer final, as before', async () => {
    const exa = provider('exa', () => []);
    const bing = provider('bing', () => [hit('https://b')], { emptyFallsThrough: true });
    const out = await new WebSearchChain([exa, bing], quiet).search('q', { numResults: 5 });
    expect(out).toEqual({ provider: 'exa', results: [], passedOver: [] });
    expect(bing.calls).toBe(0);
  });

  it('moves past a backup\'s empty answer, and returns empty when nobody found anything', async () => {
    const bing = provider('bing', () => [], { emptyFallsThrough: true });
    const ddg = provider('duckduckgo', () => [hit('https://d')], { emptyFallsThrough: true });
    expect((await new WebSearchChain([bing, ddg], quiet).search('q', { numResults: 5 })).provider).toBe('duckduckgo');

    const ddgBlocked = provider('duckduckgo', () => new WebBlockedError('DuckDuckGo answered with its bot challenge'), { emptyFallsThrough: true });
    const out = await new WebSearchChain([bing, ddgBlocked], quiet).search('q', { numResults: 5 });
    expect(out).toEqual({
      provider: 'bing',
      results: [],
      passedOver: [{ provider: 'duckduckgo', reason: 'DuckDuckGo answered with its bot challenge' }],
    });
  });

  it('fails with every reason when every provider fails', async () => {
    const chain = new WebSearchChain([
      provider('exa', () => new WebError('UPSTREAM_ERROR', 'Exa search failed: HTTP 500')),
      provider('bing', () => new Error('socket hang up')),
    ], quiet);
    const failure = chain.search('q', { numResults: 5 });
    await expect(failure).rejects.toBeInstanceOf(WebError);
    await expect(failure).rejects.toMatchObject({
      errorCode: 'UPSTREAM_ERROR',
      message: 'Web search failed. exa: Exa search failed: HTTP 500; bing: socket hang up',
    });
  });

  it('rests a blocked backup, then asks it again once the rest is over', async () => {
    let now = 1_000_000;
    let blocked = true;
    const ddg = provider('duckduckgo', () => (blocked ? new WebBlockedError('blocked') : [hit('https://d')]), { emptyFallsThrough: true });
    const bing = provider('bing', () => [hit('https://b')], { emptyFallsThrough: true });
    const chain = new WebSearchChain([ddg, bing], { ...quiet, now: () => now, restMs: 60_000 });

    expect((await chain.search('q', { numResults: 5 })).provider).toBe('bing');
    expect(ddg.calls).toBe(1);

    now += 30_000;
    const resting = await chain.search('q', { numResults: 5 });
    expect(ddg.calls).toBe(1);
    expect(resting.passedOver[0]).toMatchObject({ provider: 'duckduckgo', reason: expect.stringContaining('resting after a block') });

    now += 31_000;
    blocked = false;
    expect((await chain.search('q', { numResults: 5 })).provider).toBe('duckduckgo');
    expect(ddg.calls).toBe(2);
  });

  it('never rests a provider for an ordinary failure', async () => {
    let fail = true;
    const exa = provider('exa', () => (fail ? new WebError('UPSTREAM_ERROR', 'timeout') : [hit('https://a')]));
    const bing = provider('bing', () => [hit('https://b')], { emptyFallsThrough: true });
    const chain = new WebSearchChain([exa, bing], quiet);
    await chain.search('q', { numResults: 5 });
    fail = false;
    expect((await chain.search('q', { numResults: 5 })).provider).toBe('exa');
  });

  it('lists its providers in order and refuses an empty chain', () => {
    expect(new WebSearchChain([provider('exa', () => []), provider('bing', () => [])]).providers).toEqual(['exa', 'bing']);
    expect(() => new WebSearchChain([])).toThrow();
  });

  describe('the fallback report (#757)', () => {
    const reporting = (chain: WebSearchProvider[], extra: Record<string, unknown> = {}) => {
      const reports: WebSearchFallbackReport[] = [];
      return { reports, chain: new WebSearchChain(chain, { ...quiet, ...extra, onFallback: (r) => reports.push(r) }) };
    };

    it('says who failed and who answered, and nothing when the first provider answers', async () => {
      const exa = provider('exa', () => new WebError('UPSTREAM_ERROR', 'Exa search failed: HTTP 402'));
      const bing = provider('bing', () => [], { emptyFallsThrough: true });
      const ddg = provider('duckduckgo', () => [hit('https://d')], { emptyFallsThrough: true });
      const { reports, chain } = reporting([exa, bing, ddg]);
      await chain.search('secret words', { numResults: 5 });
      expect(reports).toEqual([{ servedBy: 'duckduckgo', failures: [
        { provider: 'exa', outcome: 'error', message: 'Exa search failed: HTTP 402' },
        { provider: 'bing', outcome: 'empty', message: 'no results' },
      ] }]);
      expect(JSON.stringify(reports)).not.toContain('secret words');

      const ok = reporting([provider('exa', () => [hit('https://a')])]);
      await ok.chain.search('q', { numResults: 5 });
      expect(ok.reports).toEqual([]);
    });

    it('counts every empty answer when nobody found anything, served by none, and so a total failure', async () => {
      // A reader broken by a page change finds nothing on every search, so it must show (side agent, #757).
      const empty = provider('bing', () => [], { emptyFallsThrough: true });
      const blocked = provider('duckduckgo', () => new WebBlockedError('DuckDuckGo answered with its bot challenge'), { emptyFallsThrough: true });
      const nothing = reporting([empty, blocked]);
      const out = await nothing.chain.search('q', { numResults: 5 });
      expect(out.provider).toBe('bing');
      expect(nothing.reports).toEqual([{ servedBy: null, failures: [
        { provider: 'bing', outcome: 'empty', message: 'no results' },
        { provider: 'duckduckgo', outcome: 'blocked', message: 'DuckDuckGo answered with its bot challenge' },
      ] }]);
      expect(webSearchFallbackEvents(nothing.reports[0]!).map((e) => [e.failed, e.reason, e.fallback])).toEqual([
        ['bing', 'no results', 'nothing'], ['duckduckgo', 'blocked', 'nothing'],
      ]);

      const dead = reporting([provider('exa', () => new Error('fetch failed')), provider('bing', () => new Error('socket hang up'))]);
      await expect(dead.chain.search('q', { numResults: 5 })).rejects.toBeInstanceOf(WebError);
      expect(dead.reports).toEqual([{ servedBy: null, failures: [
        { provider: 'exa', outcome: 'error', message: 'fetch failed' },
        { provider: 'bing', outcome: 'error', message: 'socket hang up' },
      ] }]);
    });

    it('reports no failure for a provider skipped while resting', async () => {
      let now = 0;
      const ddg = provider('duckduckgo', () => new WebBlockedError('blocked'), { emptyFallsThrough: true });
      const bing = provider('bing', () => [hit('https://b')], { emptyFallsThrough: true });
      const { reports, chain } = reporting([ddg, bing], { now: () => now });
      await chain.search('q', { numResults: 5 });
      now += 1000;
      await chain.search('q', { numResults: 5 });
      expect(reports).toHaveLength(1);
    });

    it('never fails a search for a report that throws', async () => {
      const chain = new WebSearchChain([
        provider('exa', () => new Error('boom')), provider('bing', () => [hit('https://b')], { emptyFallsThrough: true }),
      ], { ...quiet, onFallback: () => { throw new Error('disk full'); } });
      expect((await chain.search('q', { numResults: 5 })).provider).toBe('bing');
    });

    it('becomes records that ask for attention only for Exa refusing the key or credit', () => {
      expect(webSearchFallbackEvents({ servedBy: 'bing', failures: [
        { provider: 'exa', outcome: 'error', message: 'Exa search failed: HTTP 402' },
        { provider: 'exa', outcome: 'error', message: 'Exa search failed: HTTP 503' },
        { provider: 'searxng', outcome: 'blocked', message: 'SearXNG search failed: HTTP 403 (does its settings.yml list json under search.formats?)' },
        { provider: 'duckduckgo', outcome: 'empty', message: 'no results' },
      ] })).toEqual([
        { service: 'web-search', failed: 'exa', fallback: 'bing', reason: 'HTTP 402', attention: true, detail: 'Exa search failed: HTTP 402' },
        { service: 'web-search', failed: 'exa', fallback: 'bing', reason: 'HTTP 503', attention: false, detail: 'Exa search failed: HTTP 503' },
        { service: 'web-search', failed: 'searxng', fallback: 'bing', reason: 'blocked', attention: false,
          detail: 'SearXNG search failed: HTTP 403 (does its settings.yml list json under search.formats?)' },
        { service: 'web-search', failed: 'duckduckgo', fallback: 'bing', reason: 'no results', attention: false, detail: 'no results' },
      ]);
      expect(webSearchFallbackEvents({ servedBy: null, failures: [{ provider: 'bing', outcome: 'error', message: 'fetch failed' }] }))
        .toEqual([{ service: 'web-search', failed: 'bing', fallback: 'nothing', reason: 'network error', attention: false, detail: 'fetch failed' }]);
    });
  });
});
