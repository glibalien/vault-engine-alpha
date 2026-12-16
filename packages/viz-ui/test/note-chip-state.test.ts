import { describe, expect, it } from 'vitest';
import { PLAIN_TYPE_ICON, noteChipAttributes, noteChipState, noteTypesByName, typeGlyph, type ChipDays } from '../src/note-chip-state.js';
import { DEFAULT_VIEW_VOCABULARY, type ViewVocabulary } from '../src/view-vocabulary.js';

const TYPES = noteTypesByName([
  { name: 'person', label: 'Person', icon: '👤' },
  { name: 'actor', label: 'Actor', icon: '🎭' },
  { name: 'project', label: 'Project', icon: '🎯' },
  { name: 'meeting', label: 'Meeting', icon: '📅' },
  { name: 'wiki', label: 'Wiki', icon: null },
]);
const DAYS: ChipDays = { today: '2026-12-15', timeZone: 'UTC', words: false };
const state = (types: string[], fields: Record<string, unknown> = {}, v: ViewVocabulary = DEFAULT_VIEW_VOCABULARY, days = DAYS) =>
  noteChipState({ types, fields }, v, TYPES, days);

describe('noteChipState: a chip for a note that is no task (#869)', () => {
  it("is the icon and name of the first of the note's types the vault defines", () => {
    expect(state(['person'])).toEqual({ icon: '👤', type: 'Person', detail: null });
    expect(state(['jotting', 'actor', 'person'])).toEqual({ icon: '🎭', type: 'Actor', detail: null });
  });

  it('is none for a note with no type, or only types the vault has no schema for', () => {
    expect(state([])).toBeNull();
    expect(state(['jotting'])).toBeNull();
  });

  it("shows a project's status by the vault map's names, and no other kind's", () => {
    expect(state(['project'], { status: 'in-progress' })?.detail).toBe('in-progress');
    expect(state(['project'])?.detail).toBeNull();
    expect(state(['person'], { status: 'in-progress' })?.detail).toBeNull();
    const named: ViewVocabulary = { ...DEFAULT_VIEW_VOCABULARY, projectStatusField: 'state' };
    expect(state(['project'], { status: 'open', state: 'won' }, named)?.detail).toBe('won');
    expect(state(['project'], { status: 'open' }, { ...named, projectStatusField: null })?.detail).toBeNull();
    expect(state(['project'], { status: 'open' }, { ...DEFAULT_VIEW_VOCABULARY, projectType: null })?.detail).toBeNull();
  });

  it("shows a meeting's day, written as a date or as a link to its daily note, however YAML reads that", () => {
    const day = (date: unknown) => state(['meeting'], { date })?.detail;
    for (const written of ['2026-12-14', '2026-12-14T09:30', '[[2026-12-14]]', '[[Daily Notes/2026-12-14|Monday]]', ['[[2026-12-14]]'],
      [['2026-12-14']], [[['2026-12-14']]]])
      expect(day(written), JSON.stringify(written)).toBe('Dec 14');
    expect(day('[[2025-12-14]]')).toBe('Dec 14, 2025');
    // A link to a note that names no day is no day, though a runtime would read one in it.
    for (const none of ['[[Kickoff 3]]', [['Kickoff 3']], '', null, undefined, 'TBD', []]) expect(day(none), JSON.stringify(none)).toBeNull();
  });

  it('writes Today for a meeting today only when the host asks for day words', () => {
    expect(state(['meeting'], { date: '[[2026-12-15]]' })?.detail).toBe('Dec 15');
    expect(state(['meeting'], { date: '[[2026-12-15]]' }, DEFAULT_VIEW_VOCABULARY, { ...DAYS, words: true })?.detail).toBe('Today');
  });
});

describe('typeGlyph', () => {
  it('draws a symbol as it is, and the plain glyph for none or for the name of an icon', () => {
    for (const icon of ['👤', '🏛️', '1️⃣', '👩‍💻', ' ★ ']) expect(typeGlyph(icon)).toBe(icon.trim());
    for (const icon of [null, '', '  ', 'lucide-user', 'book', '<b>']) expect(typeGlyph(icon)).toBe(PLAIN_TYPE_ICON);
    expect(state(['wiki'])?.icon).toBe(PLAIN_TYPE_ICON);
  });
});

describe('noteChipAttributes', () => {
  it('names the note, its type and the detail on hover, and leaves out a detail it has not got', () => {
    expect(noteChipAttributes('Projects/Project Alpha#Next', { icon: '🎯', type: 'Project', detail: 'open' }))
      .toEqual({ class: 'vz-note-chip', 'data-icon': '🎯', 'data-detail': 'open', title: 'Project Alpha: Project, open' });
    expect(noteChipAttributes('Avery', { icon: '👤', type: 'Person', detail: null }))
      .toEqual({ class: 'vz-note-chip', 'data-icon': '👤', title: 'Avery: Person' });
  });
});
