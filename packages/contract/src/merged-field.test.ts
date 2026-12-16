import { describe, expect, it } from 'vitest';
import { choicesStandTogether, requiredByTypes } from './merged-field.js';

describe('requiredByTypes', () => {
  it('is as the vault defines the field when no type says otherwise', () => {
    for (const byDefault of [true, false]) {
      expect(requiredByTypes(byDefault, [])).toBe(byDefault);
      expect(requiredByTypes(byDefault, [null, null])).toBe(byDefault);
    }
  });

  it('is what the types that say something agree on, beside types that say nothing', () => {
    expect(requiredByTypes(false, [true, null])).toBe(true);
    expect(requiredByTypes(true, [null, false, false])).toBe(false);
  });

  it('is as the vault defines it when the types disagree', () => {
    expect(requiredByTypes(false, [true, false])).toBe(false);
    expect(requiredByTypes(true, [false, null, true])).toBe(true);
  });
});

describe('choicesStandTogether', () => {
  it('holds for choices one of the types lists all of, and not for a mix of two types\' own', () => {
    const perType = [['a', 'b', 'shared'], ['c', 'd', 'shared']];
    for (const choices of [[], ['a'], ['b', 'a'], ['c', 'shared']]) expect(choicesStandTogether(choices, perType)).toBe(true);
    for (const choices of [['a', 'c'], ['shared', 'a', 'd'], ['x']]) expect(choicesStandTogether(choices, perType)).toBe(false);
  });
});
