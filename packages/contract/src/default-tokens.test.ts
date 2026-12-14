import { describe, expect, it } from 'vitest';
import { defaultToken, resolveDefaultToken, type DayTimeParts, type DefaultToken } from './default-tokens.js';

const AT: Record<DefaultToken, DayTimeParts> = {
  now: { YYYY: '2026', MM: '12', DD: '13', HH: '09', mm: '05', ss: '07' },
  ctime: { YYYY: '2026', MM: '01', DD: '02', HH: '03', mm: '04', ss: '05' },
  mtime: { YYYY: '2026', MM: '06', DD: '30', HH: '23', mm: '59', ss: '58' },
};
const read = (value: unknown) => resolveDefaultToken(value, token => AT[token]);

describe('resolveDefaultToken: a schema default as it is written into a note (#842)', () => {
  it('writes a date token as the day it stands for', () => {
    expect(read('$now')).toBe('2026-12-13');
    expect(read('$ctime')).toBe('2026-01-02');
    expect(read('$mtime')).toBe('2026-06-30');
  });

  it('follows the token\'s format', () => {
    expect(read('$now:YYYY-MM-DD')).toBe('2026-12-13');
    expect(read('$now:YYYY-MM-DDTHH:mm:ss')).toBe('2026-12-13T09:05:07');
    expect(read('$ctime:DD/MM/YYYY HH.mm')).toBe('02/01/2026 03.04');
    expect(read('$mtime:YYYYMMDD')).toBe('20260630');
    // Text in a format that is no part stays as it is.
    expect(read('$now:[week of] YYYY-MM-DD')).toBe('[week of] 2026-12-13');
  });

  it('writes anything else as it is', () => {
    for (const value of ['open', '', '$today', '$nowhere', 'now', '$Now', ' $now', 5, false, null, undefined]) expect(read(value)).toBe(value);
    const list = ['$now'];
    expect(read(list)).toBe(list);
  });

  it('asks for the time of the token it meets, and of no other', () => {
    const asked: DefaultToken[] = [];
    resolveDefaultToken('$mtime', (token) => { asked.push(token); return AT[token]; });
    resolveDefaultToken('open', (token) => { asked.push(token); return AT[token]; });
    expect(asked).toEqual(['mtime']);
  });

  it('says which token a default is', () => {
    expect([defaultToken('$now'), defaultToken('$ctime:YYYY'), defaultToken('$mtime'), defaultToken('open'), defaultToken(7)])
      .toEqual(['now', 'ctime', 'mtime', null, null]);
  });
});
