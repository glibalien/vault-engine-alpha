import { describe, expect, it } from 'vitest';
import { changedSinceReadPhrase, type ChangedInput } from '../src/changed-since-read.js';
import { wikiSummaryLine } from '../src/core.js';

const note = (label: string, comparison: ChangedInput['comparison'] = 'changed'): ChangedInput => ({ kind: 'node', id: label, label, comparison });
const memory = (id: string): ChangedInput => ({ kind: 'memory', id, label: null, comparison: 'changed' });

describe('what changed after a build read it (#821)', () => {
  it('says nothing when nothing changed, or the Engine sent no list', () => {
    expect(changedSinceReadPhrase(undefined)).toBeNull();
    expect(changedSinceReadPhrase({ total: 0, items: [] })).toBeNull();
  });

  it('names one note', () => {
    expect(changedSinceReadPhrase({ total: 1, items: [note('Kickoff notes')] }))
      .toBe('built from what it read when it started: "Kickoff notes" changed after it read it, and the next build picks it up');
  });

  it('names three notes, counts the rest, and says which were deleted', () => {
    const items = [note('A'), note('B', 'missing'), note('C'), note('D'), note('E')];
    expect(changedSinceReadPhrase({ total: 5, items }))
      .toBe('built from what it read when it started: "A", "B" (deleted), "C" and 2 more changed after it read them, and the next build picks them up');
  });

  it('counts memories, and inputs past the listed ones', () => {
    expect(changedSinceReadPhrase({ total: 2, items: [memory('1'), memory('2')] }))
      .toBe('built from what it read when it started: 2 memories changed after it read them, and the next build picks them up');
    // The Engine lists at most 20 and counts the rest.
    expect(changedSinceReadPhrase({ total: 25, items: [note('A'), memory('9')] }))
      .toBe('built from what it read when it started: "A", 23 more and a memory changed after it read them, and the next build picks them up');
    expect(changedSinceReadPhrase({ total: 3, items: [] }))
      .toBe('built from what it read when it started: 3 notes changed after it read them, and the next build picks them up');
  });

  it('puts it on the journal line of a written build', () => {
    expect(wikiSummaryLine('Proj A', { project: 'Proj A', outcome: 'written', dryRun: false,
      topology: [{ action: 'refreshed', node_id: 'p1', title: 'Proj A — Risks' } as never],
      changedSinceRead: { total: 1, items: [note('Kickoff notes')] } }))
      .toBe('Proj A — written (1 refreshed); built from what it read when it started: "Kickoff notes" changed after it read it, and the next build picks it up');
    expect(wikiSummaryLine('Proj A', { project: 'Proj A', outcome: 'written', dryRun: false }))
      .toBe('Proj A — written');
  });
});
