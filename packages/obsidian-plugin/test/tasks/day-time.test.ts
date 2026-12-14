import { describe, expect, it } from 'vitest';
import { dayOf, partsIn, resolveDefault } from '../../src/tasks/day-time.js';

const NOW = new Date('2026-12-13T23:30:05Z');

describe('partsIn: the day and time in the vault\'s time zone (#814)', () => {
  it('reads the parts in the zone given, across midnight either way', () => {
    expect(partsIn(NOW, 'UTC')).toEqual({ YYYY: '2026', MM: '12', DD: '13', HH: '23', mm: '30', ss: '05' });
    expect(dayOf(partsIn(NOW, 'Europe/Paris'))).toBe('2026-12-14');          // already tomorrow
    expect(partsIn(NOW, 'Europe/Paris')).toMatchObject({ HH: '00', mm: '30' });
    expect(dayOf(partsIn(new Date('2026-12-13T03:00:00Z'), 'America/New_York'))).toBe('2026-12-12');   // still yesterday
  });

  it('writes midnight as 00, never 24', () => {
    expect(partsIn(new Date('2026-12-13T00:00:00Z'), 'UTC').HH).toBe('00');
  });

  it("uses the device's zone when none is configured or the name is not a zone", () => {
    const device = partsIn(NOW, null);
    expect(device.YYYY).toMatch(/^\d{4}$/);
    expect(partsIn(NOW, 'Not/AZone')).toEqual(device);
  });
});

describe("resolveDefault: a default's date tokens, read by the rule Engine reads them by (@vault/contract)", () => {
  const parts = partsIn(new Date('2024-03-15T10:30:09Z'), 'UTC');

  it('leaves anything that is no token as it is', () => {
    expect(resolveDefault(42, parts)).toBe(42);
    expect(resolveDefault(null, parts)).toBeNull();
    expect(resolveDefault(true, parts)).toBe(true);
    expect(resolveDefault(['a'], parts)).toEqual(['a']);
    expect(resolveDefault('open', parts)).toBe('open');
    expect(resolveDefault('$unknown', parts)).toBe('$unknown');
    expect(resolveDefault('ctime:YYYY', parts)).toBe('ctime:YYYY');
    expect(resolveDefault('$now and more', parts)).toBe('$now and more');
  });

  it('writes a token as the day by default, or in its format', () => {
    expect(resolveDefault('$now', parts)).toBe('2024-03-15');
    expect(resolveDefault('$now:YYYY-MM-DD', parts)).toBe('2024-03-15');
    expect(resolveDefault('$now:YYYY-MM-DDTHH:mm', parts)).toBe('2024-03-15T10:30');
    expect(resolveDefault('$now:YYYY-MM-DDTHH:mm:ss', parts)).toBe('2024-03-15T10:30:09');
    expect(resolveDefault('$now:MM/DD/YYYY', parts)).toBe('03/15/2024');
  });

  it('a new note was made and changed now: $ctime and $mtime are the same time', () => {
    expect(resolveDefault('$ctime', parts)).toBe('2024-03-15');
    expect(resolveDefault('$mtime:YYYY-MM-DDTHH:mm:ss', parts)).toBe('2024-03-15T10:30:09');
  });
});
