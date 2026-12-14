import { describe, expect, it } from 'vitest';
import { DEFAULT_VIEW_VOCABULARY } from '@vault/viz-ui';
import { linkCandidates, MAX_CANDIDATES } from '../../src/tasks/candidates.js';
import { fakeVault } from './fake-vault.js';

const note = (types: string, more = '') => `---\ntypes:\n  - ${types}\n${more}---\n`;
const VAULT = () => fakeVault({
  'Projects/Project Alpha.md': note('project'),
  'Projects/Alpine trip.md': note('project'),
  'Tasks/Plan the alpha launch.md': note('task', 'status: open\n'),
  'Tasks/Alpha retro.md': note('task', 'status: done\n'),
  'Tasks/Alpha cleanup.md': note('task', 'status: dropped\n'),
  'People/Avery.md': note('person'),
  'Notes/Alpha.md': '',
  'Archive/Alpha.md': '',
});
const deps = { typeKey: () => 'types', vocabulary: () => DEFAULT_VIEW_VOCABULARY };
const names = (vault: ReturnType<typeof fakeVault>, target: string | null, text: string) =>
  linkCandidates(vault.app as never, deps, target, text).map(c => c.link);

describe('linkCandidates: the notes a link field offers (#814)', () => {
  it("offers notes of the field's kind first, then any other note whose name holds the text", () => {
    expect(names(VAULT(), 'project', 'alp')).toEqual([
      '[[Alpine trip]]', '[[Project Alpha]]',                       // projects; a name starting with the text first
      '[[Archive/Alpha]]', '[[Notes/Alpha]]', '[[Plan the alpha launch]]',   // other notes, open tasks among them
      '[[Alpha cleanup]]', '[[Alpha retro]]',                       // tasks done or dropped come last
    ]);
  });

  it('for a field that links to tasks, offers tasks still to do before done ones', () => {
    expect(names(VAULT(), 'task', 'alpha')).toEqual([
      '[[Plan the alpha launch]]', '[[Alpha cleanup]]', '[[Alpha retro]]',
      '[[Archive/Alpha]]', '[[Notes/Alpha]]', '[[Project Alpha]]',
    ]);
  });

  it("with nothing typed, offers only notes of the field's kind; any note when the field names no kind", () => {
    expect(names(VAULT(), 'project', '')).toEqual(['[[Alpine trip]]', '[[Project Alpha]]']);
    expect(names(VAULT(), 'person', '  ')).toEqual(['[[Avery]]']);
    expect(names(VAULT(), null, '')).toHaveLength(8);
  });

  it('writes a link by name, and by path where two notes share the name; the folder tells them apart', () => {
    const found = linkCandidates(VAULT().app as never, deps, null, 'alpha').filter(c => c.label === 'Alpha');
    expect(found).toEqual([
      { link: '[[Archive/Alpha]]', label: 'Alpha', folder: 'Archive' },
      { link: '[[Notes/Alpha]]', label: 'Alpha', folder: 'Notes' },
    ]);
  });

  it('lists a dozen at most', () => {
    const many = fakeVault(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`Projects/Project ${i}.md`, note('project')])));
    expect(names(many, 'project', 'project')).toHaveLength(MAX_CANDIDATES);
  });
});
