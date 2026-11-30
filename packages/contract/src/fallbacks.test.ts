import { describe, expect, it } from 'vitest';
import { classifyFailure, cleanFailureDetail, fallbackLine, groupFallbacks, settledUntil, type FallbackGroup } from './fallbacks.js';

const group = (over: Partial<Omit<FallbackGroup, 'line'>>): Omit<FallbackGroup, 'line'> => ({
  service: 'web-search', failed: 'exa', reason: 'HTTP 402', attention: true, count: 14,
  first_at: '2026-11-29T02:10:00.000Z', last_at: '2026-11-29T09:40:00.000Z',
  fell_back_to: { bing: 12, duckduckgo: 2 }, detail: null, ...over,
});

describe('classifyFailure', () => {
  it('marks a paid provider refusing the key or its credit as needing attention', () => {
    expect(classifyFailure('Exa search failed: HTTP 402', { paid: true })).toEqual({ reason: 'HTTP 402', attention: true });
    expect(classifyFailure('403 Key limit exceeded (daily limit)', { paid: true })).toEqual({ reason: 'HTTP 403', attention: true });
    expect(classifyFailure('Insufficient credits on this account', { paid: true })).toEqual({ reason: 'key or credit refused', attention: true });
  });

  it('only counts outages, rate limits and timeouts', () => {
    expect(classifyFailure('Exa search failed: HTTP 503', { paid: true })).toEqual({ reason: 'HTTP 503', attention: false });
    expect(classifyFailure('Exa search failed: HTTP 429', { paid: true })).toEqual({ reason: 'HTTP 429', attention: false });
    expect(classifyFailure('Exa search failed: The operation was aborted due to timeout', { paid: true })).toEqual({ reason: 'timeout', attention: false });
    expect(classifyFailure('SearXNG search failed: fetch failed', { paid: false })).toEqual({ reason: 'network error', attention: false });
    expect(classifyFailure('something odd', { paid: true })).toEqual({ reason: 'error', attention: false });
  });

  it('never asks for attention for a free service', () => {
    expect(classifyFailure('SearXNG search failed: HTTP 403', { paid: false })).toEqual({ reason: 'HTTP 403', attention: false });
    expect(classifyFailure('unauthorized', { paid: false })).toEqual({ reason: 'error', attention: false });
  });
});

describe('cleanFailureDetail', () => {
  it('drops addresses, collapses whitespace and caps the length', () => {
    expect(cleanFailureDetail('Key limit  exceeded.\nManage it at https://openrouter.ai/settings/keys/abc')).toBe('Key limit exceeded. Manage it at <url>');
    expect(cleanFailureDetail('x'.repeat(400))).toHaveLength(300);
  });
});

describe('fallbackLine', () => {
  it('says what failed, why, and what answered instead', () => {
    expect(fallbackLine(group({}))).toBe('Web search: Exa failed 14 times (HTTP 402). Instead: Bing 12, DuckDuckGo 2.');
    expect(fallbackLine(group({ failed: 'bing', reason: 'no results', count: 1, fell_back_to: { nothing: 1 } })))
      .toBe('Web search: Bing found no results once. Instead: no answer 1.');
    expect(fallbackLine(group({ failed: 'duckduckgo', reason: 'blocked', count: 3, fell_back_to: { bing: 3 } })))
      .toBe('Web search: DuckDuckGo refused the search 3 times. Instead: Bing 3.');
  });

  it('words each service in its own terms', () => {
    expect(fallbackLine(group({ service: 'memory-consolidation', failed: 'the consolidation model', reason: 'HTTP 403', count: 40, fell_back_to: { 'added without merging': 40 } })))
      .toBe('Memory merging: the consolidation model failed 40 times (HTTP 403). Those memories were added without merging; replay-memory-consolidation can merge them later.');
    expect(fallbackLine(group({ service: 'model-setting', failed: 'wikiPageModel "[[Gone Model]]"', reason: 'no enabled model matches', count: 3, fell_back_to: { 'the home model': 3 } })))
      .toBe('Model settings: wikiPageModel "[[Gone Model]]" matches no enabled model (seen 3 times). The home model was used instead.');
    expect(fallbackLine(group({ service: 'wiki-memories', failed: '"Harbor Lights"', reason: 'timeout', count: 1, fell_back_to: { 'built without memories': 1 } })))
      .toBe('Wiki builds: the memories for "Harbor Lights" could not be read once (timeout). The wiki was built without them.');
  });

  it('still says something for a service this version does not know', () => {
    expect(fallbackLine(group({ service: 'later-thing', failed: 'x', reason: 'error', count: 2, fell_back_to: { y: 2 } })))
      .toBe('later-thing: x failed 2 times (error). Used instead: y 2.');
  });
});

describe('groupFallbacks', () => {
  const kind = { service: 'web-search', failed: 'exa', reason: 'HTTP 402', attention: 1, count: 2,
    first_at: '2026-11-29T10:00:00.000Z', last_at: '2026-11-29T10:05:00.000Z', fallback: 'bing', detail: 'older' };

  it('joins a kind\'s fallbacks, keeps the latest detail, and puts attention first', () => {
    const { groups, group_count } = groupFallbacks([
      kind,
      { ...kind, fallback: 'duckduckgo', count: 1, first_at: '2026-11-29T09:00:00.000Z', last_at: '2026-11-29T11:00:00.000Z', detail: 'newer' },
      { ...kind, failed: 'bing', reason: 'blocked', attention: 0, count: 9, fallback: 'duckduckgo', detail: null },
    ]);
    expect(group_count).toBe(2);
    expect(groups[0]).toEqual({
      service: 'web-search', failed: 'exa', reason: 'HTTP 402', attention: true, count: 3,
      first_at: '2026-11-29T09:00:00.000Z', last_at: '2026-11-29T11:00:00.000Z',
      fell_back_to: { bing: 2, duckduckgo: 1 }, detail: 'newer',
      line: 'Web search: Exa failed 3 times (HTTP 402). Instead: Bing 2, DuckDuckGo 1.',
    });
    expect(groups[1]!.failed).toBe('bing');
    expect(groupFallbacks([kind, { ...kind, failed: 'bing' }], 1).groups).toHaveLength(1);
  });

  it('ends a settled report two coalescing windows before now', () => {
    expect(settledUntil(new Date('2026-11-29T12:00:00.000Z'))).toBe('2026-11-29T11:58:00.000Z');
  });
});

