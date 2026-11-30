import { describe, expect, it } from 'vitest';
import {
  applyLabel, differenceText, groupHeading, groupOf, priceText, rowLines, summaryLine,
  type RefreshModelRow, type RefreshReport,
} from '../../src/models/refresh-format.js';

const row = (over: Partial<RefreshModelRow> = {}): RefreshModelRow => ({
  title: 'Fancy', provider: 'openrouter', model: 'vendor/fancy',
  price: { input: 0.4, output: 1.2 }, price_source: 'manual', price_checked: null,
  listed: { input: 0.5, output: 1.5, cache_read: 0.05 }, listed_source: 'openrouter',
  status: 'changed', difference: [{ part: 'input', from: 0.4, to: 0.5 }, { part: 'cache_read', from: null, to: 0.05 }],
  action: 'keep_manual', reason: 'the price is manual; pass overwrite_manual to replace it',
  ...over,
});

describe('refresh-format', () => {
  it('writes prices and differences in words', () => {
    expect(priceText(null)).toBe('no price');
    expect(priceText({ input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 })).toBe('$3 in · $15 out · $0.3 cache read · $3.75 cache write');
    expect(differenceText([{ part: 'input', from: 0.4, to: 0.5 }, { part: 'cache_write', from: 0.6, to: null }]))
      .toBe('input $0.4 → $0.5; cache write $0.6 → none');
  });

  it('groups models by what a write does to them', () => {
    expect(groupOf(row({ action: 'update' }))).toBe('write');
    expect(groupOf(row({ action: 'mark_checked' }))).toBe('write');
    expect(groupOf(row())).toBe('kept');
    expect(groupOf(row({ action: 'none' }))).toBe('none');
  });

  it("lists a model's price now, the listed one, what changes and why it is kept, in the window's words", () => {
    expect(rowLines(row())).toEqual([
      'Now: $0.4 in · $1.2 out (set by hand, never checked)',
      "Listed: $0.5 in · $1.5 out · $0.05 cache read (OpenRouter's list)",
      'Changes: input $0.4 → $0.5; cache read none → $0.05',
      "Kept because it's hand-set. Tick “Also replace hand-set prices” to replace it.",
    ]);
    expect(rowLines(row({ status: 'unchanged', difference: [] })).at(-1))
      .toBe('Matches the listed price. Tick “Also replace hand-set prices” to record where it came from.');
    expect(rowLines(row({ price: null })).at(-1))
      .toBe("Its price fields don't read as a price. Tick “Also replace hand-set prices” to replace them.");
    expect(rowLines(row({
      price: null, price_source: 'manual', difference: [], action: 'update', reason: undefined,
      listed: { input: 3, output: 15 }, listed_source: 'fireworks-page',
    }))).toEqual([
      'Now: no price',
      'Listed: $3 in · $15 out (the Fireworks model page)',
      'Will write the listed price into a note with none.',
    ]);
    expect(rowLines(row({ price_source: 'openrouter', price_checked: '2026-11-01', difference: [], action: 'mark_checked', reason: undefined })).at(-1))
      .toBe("Already the listed price: will record today's check.");
    expect(rowLines(row({ action: 'none', listed: null, listed_source: null, difference: [], reason: 'the model page answered HTTP 503' })))
      .toEqual(['Now: $0.4 in · $1.2 out (set by hand, never checked)', 'the model page answered HTTP 503']);
  });

  it('heads each group, and after a write says how many were written', () => {
    expect(groupHeading('write', [row({ action: 'update' })], true)).toBe('Prices to write (1)');
    expect(groupHeading('kept', [row(), row()], true)).toBe('Hand-set prices kept (2)');
    expect(groupHeading('none', [row({ action: 'none' })], false)).toBe('No listed price, or the lookup failed (1)');
    expect(groupHeading('write', [row({ written: true }), row({ written: true })], false)).toBe('Prices written (2)');
    expect(groupHeading('write', [row({ written: true }), row({ written: false })], false)).toBe('Prices written (1 of 2)');
  });

  it('says what happened to each model after a write', () => {
    expect(rowLines(row({ action: 'update', reason: undefined, written: true })).at(-1)).toBe('Written.');
    expect(rowLines(row({ action: 'update', reason: undefined, written: false, skipped: 'The note has an edit the Engine has not read yet.' })).at(-1))
      .toBe('Not written: The note has an edit the Engine has not read yet.');
  });

  it('sums up a dry run and a write', () => {
    const dry: RefreshReport = {
      dry_run: true, would_write: 1, counts: {},
      models: [row({ action: 'update' }), row(), row({ action: 'none' }), row({ action: 'none' })],
    };
    expect(summaryLine(dry)).toBe('4 models checked: 1 to write, 1 hand-set kept, 2 with no listed price or a failed lookup.');
    expect(summaryLine({ ...dry, models: [row({ action: 'update' })] })).toBe('1 model checked: 1 to write.');
    expect(summaryLine({ dry_run: false, written: 2, skipped_count: 1, counts: {}, models: [] }))
      .toBe('Wrote 2 model notes; 1 could not be written (see below).');
    expect(summaryLine({ dry_run: false, written: 1, skipped_count: 0, counts: {}, models: [] })).toBe('Wrote 1 model note.');
    expect(applyLabel(0)).toBe('Nothing to write');
    expect(applyLabel(1)).toBe('Write 1 price');
    expect(applyLabel(3)).toBe('Write 3 prices');
  });
});
