import { describe, expect, it } from 'vitest';
import { isUnreadSaveRefusal, retryUnreadSave, UNREAD_SAVE_WAITS_MS } from './unread-save.js';

class Refusal extends Error {
  constructor(readonly code: string, readonly details?: unknown) {
    super(code);
  }
}

const unread = () => new Refusal('CONTENT_HASH_MISMATCH', { unread_file_change: true, file_path: 'Tasks/A.md' });

describe('isUnreadSaveRefusal (#856)', () => {
  it('is the content-hash refusal that says the Engine has not read the file', () => {
    expect(isUnreadSaveRefusal({ code: 'CONTENT_HASH_MISMATCH', details: { unread_file_change: true } })).toBe(true);
    expect(isUnreadSaveRefusal(unread())).toBe(true);
  });

  it('is not a content-hash refusal about a note that moved on, nor any other failure', () => {
    expect(isUnreadSaveRefusal({ code: 'CONTENT_HASH_MISMATCH', details: { current_content_hash: 'abc' } })).toBe(false);
    expect(isUnreadSaveRefusal({ code: 'CONTENT_HASH_MISMATCH' })).toBe(false);
    expect(isUnreadSaveRefusal({ code: 'STALE_NODE', details: { unread_file_change: true } })).toBe(false);
    expect(isUnreadSaveRefusal({ code: 'CONTENT_HASH_MISMATCH', details: { unread_file_change: 'yes' } })).toBe(false);
    expect(isUnreadSaveRefusal(undefined)).toBe(false);
    expect(isUnreadSaveRefusal(null)).toBe(false);
  });
});

describe('retryUnreadSave (#856)', () => {
  it('sends the call again after each wait while the Engine has not read the save, then returns its answer', async () => {
    const waits: number[] = [];
    let sends = 0;
    const result = await retryUnreadSave(async () => {
      sends += 1;
      if (sends < 3) throw unread();
      return 'written';
    }, async (ms) => { waits.push(ms); });
    expect(result).toBe('written');
    expect(sends).toBe(3);
    expect(waits).toEqual(UNREAD_SAVE_WAITS_MS.slice(0, 2));
  });

  it('gives up after the last wait and throws the Engine\'s own refusal', async () => {
    const waits: number[] = [];
    let sends = 0;
    const last = unread();
    await expect(retryUnreadSave(async () => {
      sends += 1;
      throw sends === UNREAD_SAVE_WAITS_MS.length + 1 ? last : unread();
    }, async (ms) => { waits.push(ms); })).rejects.toBe(last);
    expect(sends).toBe(UNREAD_SAVE_WAITS_MS.length + 1);
    expect(waits).toEqual([...UNREAD_SAVE_WAITS_MS]);
  });

  it('throws any other failure at once, without waiting', async () => {
    const waits: number[] = [];
    let sends = 0;
    const stale = new Refusal('STALE_NODE');
    await expect(retryUnreadSave(async () => { sends += 1; throw stale; }, async (ms) => { waits.push(ms); })).rejects.toBe(stale);
    await expect(retryUnreadSave(async () => { sends += 1; throw 'not an object'; }, async (ms) => { waits.push(ms); })).rejects.toBe('not an object');
    expect(sends).toBe(2);
    expect(waits).toEqual([]);
  });

  it('waits 6 s in all, past the Engine\'s 5 s at the latest', () => {
    expect(UNREAD_SAVE_WAITS_MS.reduce((a, b) => a + b, 0)).toBe(6000);
  });
});
