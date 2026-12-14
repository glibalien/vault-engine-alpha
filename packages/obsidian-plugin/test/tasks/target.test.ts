import { describe, expect, it } from 'vitest';
import { DEFAULT_VIEW_VOCABULARY } from '@vault/viz-ui';
import { ObsidianTaskChips } from '../../src/chips/task-chips.js';
import { taskTarget } from '../../src/tasks/target.js';
import { fakeVault, stubFile } from './fake-vault.js';

const note = (types: string) => `---\ntypes:\n  - ${types}\nstatus: open\n---\n`;

function setup() {
  const vault = fakeVault({
    'Tasks/Call the buyer.md': note('task'), 'Tasks/Send the deck.md': note('task'),
    'People/Avery.md': note('person'), 'Notes/Today.md': '',
  });
  const chips = new ObsidianTaskChips(vault.app as never, {
    vault: () => ({ vocabulary: DEFAULT_VIEW_VOCABULARY, timeZone: 'UTC' }), typeKey: () => 'types', write: async () => {},
  });
  const editor = (line: string, ch: number) => ({ getCursor: () => ({ line: 0, ch }), getLine: () => line });
  const target = (active: string | null, line?: string, ch = 0) =>
    taskTarget(vault.app as never, chips, line === undefined ? null : editor(line, ch) as never, active === null ? null : stubFile(active))?.path ?? null;
  return { target };
}

describe('taskTarget: the task a command is about (#814)', () => {
  const line = 'Ask [[Avery]] then [[Call the buyer|ring]] today';

  it('is the task whose link the cursor is in', () => {
    const { target } = setup();
    expect(target('Notes/Today.md', line, line.indexOf('Call'))).toBe('Tasks/Call the buyer.md');
    expect(target('Notes/Today.md', line, line.indexOf('[[Call'))).toBe('Tasks/Call the buyer.md');
    expect(target('Notes/Today.md', line, line.indexOf(']] today') + 2)).toBe('Tasks/Call the buyer.md');
  });

  it('is nothing for a link to another kind of note, or with the cursor in no link', () => {
    const { target } = setup();
    expect(target('Notes/Today.md', line, line.indexOf('Avery'))).toBeNull();
    expect(target('Notes/Today.md', line, 1)).toBeNull();
    expect(target('Notes/Today.md')).toBeNull();
    expect(target(null)).toBeNull();
  });

  it('is the note being edited when that is a task, unless the cursor is in a link to another task', () => {
    const { target } = setup();
    expect(target('Tasks/Send the deck.md')).toBe('Tasks/Send the deck.md');
    expect(target('Tasks/Send the deck.md', 'plain text', 3)).toBe('Tasks/Send the deck.md');
    expect(target('Tasks/Send the deck.md', line, line.indexOf('Call'))).toBe('Tasks/Call the buyer.md');
    expect(target('People/Avery.md', 'plain text', 3)).toBeNull();
  });
});
