import { describe, expect, it, vi } from 'vitest';
import type { VaultSettings } from '@vault/settings-registry';
import { NotEditable, sameFieldValue, StaleEdit, taskKind, TaskWriter, writeNoteFields, writeTaskFields } from '../../src/tasks/task-writer.js';
import type { TaskSchema } from '../../src/engine/task-schema.js';
import { fakeVault, frontmatterOf } from './fake-vault.js';
import { definedFields, PROJECT, TASK_SCHEMA, TYPES, VAULT } from './fixtures.js';

function writerFor(vault: ReturnType<typeof fakeVault>, options: { schema?: TaskSchema | null; settings?: VaultSettings; typeKey?: string; ready?: boolean } = {}) {
  const notify = vi.fn();
  const writer = new TaskWriter(vault.app as never, {
    ready: () => options.ready ?? true,
    vault: () => ({ vault: options.settings ?? VAULT, timeZone: 'UTC' }),
    typeKey: () => options.typeKey ?? 'types',
    schema: () => options.schema === undefined ? TASK_SCHEMA : options.schema,
    now: () => new Date('2026-12-13T09:05:07Z'),
    notify,
  });
  return { writer, notify };
}

describe('TaskWriter.unavailable: why a task cannot be made (#814)', () => {
  it('says nothing when the vault has a task kind with a known schema and no template', () => {
    expect(writerFor(fakeVault()).writer.unavailable()).toBeNull();
  });

  it('names what is missing, and makes nothing', async () => {
    const cases: Array<[Parameters<typeof writerFor>[1], string]> = [
      [{ settings: { ...VAULT, taskType: null } }, 'Your vault map names no task kind.'],
      [{ schema: null }, 'Task tools need one connection to Engine first, to learn your task fields.'],
      // The schema is known but the vault map or the type key is still the plugin's default: a note
      // written now could carry the wrong type key, and Engine would not read it as a task.
      [{ ready: false }, 'Task tools need one connection to Engine first, to learn your task fields.'],
    ];
    for (const [options, message] of cases) {
      const vault = fakeVault();
      const { writer, notify } = writerFor(vault, options);
      expect(writer.unavailable()).toBe(message);
      expect(await writer.create({ title: 'Call the buyer', fields: {} })).toBeNull();
      expect(notify).toHaveBeenCalledWith(message);
      expect(vault.app.vault.create).not.toHaveBeenCalled();
    }
  });
});

describe('TaskWriter.create: a task note made inside Obsidian', () => {
  it("writes the note in the kind's folder, making the folder, with the schema's defaults and the body", async () => {
    const vault = fakeVault();
    const { writer, notify } = writerFor(vault, { schema: { ...TASK_SCHEMA, directory: 'Work/Tasks' } });
    const created = await writer.create({ title: 'Call the buyer', fields: { project: ['Project Alpha'] }, body: 'Bring the contract.' });
    expect(created).toMatchObject({ renamed: false, file: { path: 'Work/Tasks/Call the buyer.md', basename: 'Call the buyer' } });
    expect([...vault.dirs]).toEqual(['Work', 'Work/Tasks']);
    const text = vault.notes.get('Work/Tasks/Call the buyer.md')!;
    expect(frontmatterOf(text)).toEqual({
      types: ['task'], status: 'open', priority: 'normal', project: ['[[Project Alpha]]'],
      date: '[[2026-12-13]]', scheduled: '2026-12-13', dateCreated: '2026-12-13T09:05:07',
    });
    expect(text.endsWith('---\n\nBring the contract.\n')).toBe(true);
    expect(notify).not.toHaveBeenCalled();
  });

  it("uses Engine's type key, the vault's task kind, and the vault root when the kind has no folder", async () => {
    const vault = fakeVault();
    const { writer } = writerFor(vault, {
      typeKey: 'kind', settings: { ...VAULT, taskType: 'todo' }, schema: { ...TASK_SCHEMA, type: 'todo', directory: null },
    });
    await writer.create({ title: 'Send the deck', fields: {} });
    expect(vault.app.vault.createFolder).not.toHaveBeenCalled();
    expect(frontmatterOf(vault.notes.get('Send the deck.md')!)['kind']).toEqual(['todo']);
  });

  it('names the file as Engine would, and refuses a title with nothing to name it by', async () => {
    const vault = fakeVault({}, ['Tasks']);
    const { writer, notify } = writerFor(vault);
    expect((await writer.create({ title: 'Call: the buyer? #today', fields: {} }))?.file.path).toBe('Tasks/Call- the buyer- today.md');
    expect(await writer.create({ title: ' # ', fields: {} })).toBeNull();
    expect(notify).toHaveBeenCalledWith('A task needs a title.');
    expect(await writer.create({ title: '買'.repeat(100), fields: {} })).toBeNull();
    expect(notify).toHaveBeenCalledWith('That title is too long to name a note by. Shorten it.');
    expect(vault.app.vault.create).toHaveBeenCalledTimes(1);
  });

  it("names the file by the kind's template, as create-node does (#845)", async () => {
    const vault = fakeVault({}, ['Tasks']);
    const { writer, notify } = writerFor(vault, { schema: { ...TASK_SCHEMA, filenameTemplate: '{date} - {title}.md' } });
    expect(writer.unavailable()).toBeNull();
    expect((await writer.create({ title: 'Call: the buyer', fields: {} }))?.file.path).toBe('Tasks/2026-12-13 - Call- the buyer.md');
    expect(notify).not.toHaveBeenCalled();
  });

  it('refuses a task its template needs a field for, naming the field, and makes it once given (#845)', async () => {
    const vault = fakeVault({}, ['Tasks']);
    const { writer, notify } = writerFor(vault, { schema: { ...TASK_SCHEMA, filenameTemplate: '{client} - {title}.md' } });
    expect(await writer.create({ title: 'Call the buyer', fields: {} })).toBeNull();
    expect(notify).toHaveBeenCalledWith('Task notes here are named by “{client} - {title}.md”, which needs client. Give the task it first.');
    expect(vault.app.vault.create).not.toHaveBeenCalled();
    expect((await writer.create({ title: 'Call the buyer', fields: { client: 'Acme' } }))?.file.path).toBe('Tasks/Acme - Call the buyer.md');
  });

  it('gives a taken title the next free number, and says which name it used', async () => {
    const vault = fakeVault({ 'Tasks/Call the buyer.md': 'old', 'Tasks/Call the buyer 2.md': 'old' }, ['Tasks']);
    const { writer, notify } = writerFor(vault);
    const created = await writer.create({ title: 'Call the buyer', fields: {} });
    expect(created).toMatchObject({ renamed: true, file: { path: 'Tasks/Call the buyer 3.md' } });
    expect(vault.notes.get('Tasks/Call the buyer.md')).toBe('old');
    expect(notify).toHaveBeenCalledWith('Made “Call the buyer 3”: “Call the buyer” already exists.');
  });

  it('tries the next name when a file Obsidian has not read is in the way', async () => {
    const vault = fakeVault({}, ['Tasks']);
    vault.unread.add('Tasks/Call the buyer.md');
    const { writer } = writerFor(vault);
    expect((await writer.create({ title: 'Call the buyer', fields: {} }))?.file.path).toBe('Tasks/Call the buyer 2.md');
  });

  it('says so when the note cannot be written, and when every numbered name is taken', async () => {
    const failing = fakeVault({}, ['Tasks']);
    failing.app.vault.create.mockRejectedValueOnce(new Error('disk full'));
    const first = writerFor(failing);
    expect(await first.writer.create({ title: 'Call the buyer', fields: {} })).toBeNull();
    expect(first.notify).toHaveBeenCalledWith("Couldn't make “Call the buyer”: disk full");

    const full = fakeVault(Object.fromEntries(['', ...Array.from({ length: 98 }, (_, i) => ` ${i + 2}`)].map(n => [`Tasks/T${n}.md`, 'x'])), ['Tasks']);
    const second = writerFor(full);
    expect(await second.writer.create({ title: 'T', fields: {} })).toBeNull();
    expect(second.notify).toHaveBeenCalledWith("Couldn't make “T”: too many notes already have that name.");
  });

  it('carries on when the folder was made meanwhile', async () => {
    const vault = fakeVault();
    vault.app.vault.createFolder.mockRejectedValueOnce(new Error('Folder already exists.'));
    const { writer } = writerFor(vault);
    expect((await writer.create({ title: 'Call the buyer', fields: {} }))?.file.path).toBe('Tasks/Call the buyer.md');
  });
});

describe('TaskWriter.update: an edit to a task note (#814)', () => {
  const NOTE = '---\ntypes:\n  - task\nstatus: open\npriority: high\nscheduled: 2026-12-13\nproject:\n  - "[[Project Alpha]]"\n---\n\nBring the contract.\n';
  const setup = (notes: Record<string, string> = { 'Tasks/Call the buyer.md': NOTE }) => {
    const vault = fakeVault(notes, ['Tasks']);
    const { writer, notify } = writerFor(vault);
    const file = vault.app.vault.getAbstractFileByPath('Tasks/Call the buyer.md') as never;
    const seen = frontmatterOf(NOTE);
    return { vault, writer, notify, file, seen };
  };

  it('writes the changed fields, removes one given as null, and leaves the rest of the note alone', async () => {
    const { vault, writer, notify, file, seen } = setup();
    const saved = await writer.update(file, { fields: { status: 'done', completedDate: '2026-12-13', priority: null, project: ['[[Project Alpha]]', '[[Project Beta]]'] } }, seen);
    expect(saved).not.toBeNull();
    const text = vault.notes.get('Tasks/Call the buyer.md')!;
    expect(frontmatterOf(text)).toEqual({
      types: ['task'], status: 'done', scheduled: '2026-12-13', project: ['[[Project Alpha]]', '[[Project Beta]]'], completedDate: '2026-12-13',
    });
    expect(text.endsWith('---\n\nBring the contract.\n')).toBe(true);
    expect(notify).not.toHaveBeenCalled();
  });

  it('writes nothing when a field changed elsewhere since the dialog read it, and says which', async () => {
    const { vault, writer, notify, file, seen } = setup();
    vault.notes.set('Tasks/Call the buyer.md', NOTE.replace('status: open', 'status: in-progress'));
    expect(await writer.update(file, { fields: { status: 'done', priority: 'low' } }, seen)).toBeNull();
    expect(frontmatterOf(vault.notes.get('Tasks/Call the buyer.md')!)).toMatchObject({ status: 'in-progress', priority: 'high' });
    expect(notify).toHaveBeenCalledWith('“Call the buyer” changed elsewhere: status is now “in-progress”. Nothing was saved.');
  });

  it('takes an edit of a list that already holds what is being written', async () => {
    const { vault, writer, notify, file, seen } = setup();
    vault.notes.set('Tasks/Call the buyer.md', NOTE.replace('  - "[[Project Alpha]]"', '  - "[[Project Alpha]]"\n  - "[[Project Beta]]"'));
    expect(await writer.update(file, { fields: { project: ['[[Project Alpha]]', '[[Project Beta]]'] } }, seen)).not.toBeNull();
    expect(notify).not.toHaveBeenCalled();
  });

  it("replaces the note's text and keeps its frontmatter as it is written", async () => {
    const { vault, writer, file, seen } = setup();
    expect(await writer.update(file, { body: { was: 'Bring the contract.', now: 'Bring the contract.\n\n- and a pen\n' } }, seen)).not.toBeNull();
    expect(vault.notes.get('Tasks/Call the buyer.md')).toBe(NOTE.replace('Bring the contract.\n', 'Bring the contract.\n\n- and a pen\n'));
    // Emptied: the frontmatter alone.
    expect(await writer.update(file, { body: { was: 'Bring the contract.\n\n- and a pen', now: '  ' } }, seen)).not.toBeNull();
    expect(vault.notes.get('Tasks/Call the buyer.md')).toBe(NOTE.slice(0, NOTE.indexOf('\nBring')));
    // An unchanged body writes nothing.
    vault.app.vault.process.mockClear();
    expect(await writer.update(file, { body: { was: 'x', now: 'x\n' } }, seen)).not.toBeNull();
    expect(vault.app.vault.process).not.toHaveBeenCalled();
  });

  it('writes task notes only: a note that stopped being a task is left as it is, whatever the edit', async () => {
    const plain = NOTE.replace('  - task', '  - note');
    const edits = [
      { fields: { status: 'done' } },
      { body: { was: 'Bring the contract.', now: 'Bring it.' } },
      { title: { was: 'Call the buyer', now: 'Ring the buyer' } },
    ];
    for (const edit of edits) {
      const { vault, writer, notify, file, seen } = setup();
      vault.notes.set('Tasks/Call the buyer.md', plain);
      expect(await writer.apply(file, edit, seen), JSON.stringify(edit)).toEqual({ ok: false, applied: { fields: false, body: false } });
      expect(vault.notes.get('Tasks/Call the buyer.md')).toBe(plain);
      expect([...vault.notes.keys()]).toEqual(['Tasks/Call the buyer.md']);
      expect(notify).toHaveBeenCalledWith('“Call the buyer” is not a task any more. Nothing was saved.');
    }
    // With no task kind in the vault map, nothing is a task.
    const none = fakeVault({ 'Tasks/Call the buyer.md': NOTE }, ['Tasks']);
    const { writer } = writerFor(none, { settings: { ...VAULT, taskType: null } });
    expect(await writer.apply(none.app.vault.getAbstractFileByPath('Tasks/Call the buyer.md') as never, { fields: { status: 'done' } }, frontmatterOf(NOTE)))
      .toEqual({ ok: false, applied: { fields: false, body: false } });
    expect(none.notes.get('Tasks/Call the buyer.md')).toBe(NOTE);
  });

  it('checks the kind again as the fields are written', async () => {
    // Still a task at the check, a plain note by the time Obsidian hands the frontmatter over.
    const { vault, writer, notify, file, seen } = setup();
    vault.app.fileManager.processFrontMatter.mockImplementationOnce(async (_file: unknown, fn: (frontmatter: Record<string, unknown>) => void) => {
      fn({ types: ['note'], status: 'open' });
    });
    expect(await writer.apply(file, { fields: { status: 'done' } }, seen)).toEqual({ ok: false, applied: { fields: false, body: false } });
    expect(notify).toHaveBeenCalledWith('“Call the buyer” is not a task any more. Nothing was saved.');
  });

  it('checks the kind again as the text is written, and before a rename that follows a write', async () => {
    const plain = (text: string) => text.replace('  - task', '  - note');
    // Still a task when the edit begins, a plain note by the time Obsidian hands the text over.
    const text = setup();
    const process = text.vault.app.vault.process.getMockImplementation()!;
    text.vault.app.vault.process.mockImplementationOnce(async (file, fn) => {
      text.vault.notes.set(file.path, plain(text.vault.notes.get(file.path)!));
      return process(file, fn);
    });
    expect(await text.writer.apply(text.file, { body: { was: 'Bring the contract.', now: 'Bring it.' } }, text.seen))
      .toEqual({ ok: false, applied: { fields: false, body: false } });
    expect(text.vault.notes.get('Tasks/Call the buyer.md')).toBe(plain(NOTE));
    expect(text.notify).toHaveBeenCalledWith('“Call the buyer” is not a task any more. Nothing was saved.');

    // A plain note by the time the fields are in: the rename that was to follow does not happen.
    const renamed = setup();
    const fields = renamed.vault.app.fileManager.processFrontMatter.getMockImplementation()!;
    renamed.vault.app.fileManager.processFrontMatter.mockImplementationOnce(async (file, fn) => {
      await fields(file, fn);
      renamed.vault.notes.set(file.path, plain(renamed.vault.notes.get(file.path)!));
    });
    expect(await renamed.writer.apply(renamed.file, { fields: { priority: 'low' }, title: { was: 'Call the buyer', now: 'Ring the buyer' } }, renamed.seen))
      .toEqual({ ok: false, applied: { fields: true, body: false } });
    expect(renamed.vault.app.fileManager.renameFile).not.toHaveBeenCalled();
    expect([...renamed.vault.notes.keys()]).toEqual(['Tasks/Call the buyer.md']);
    expect(renamed.notify).toHaveBeenCalledWith('“Call the buyer” is not a task any more. Not everything was saved.');
  });

  it('says whether a failed edit had written anything', async () => {
    const stale = setup();
    stale.vault.notes.set('Tasks/Call the buyer.md', NOTE.replace('status: open', 'status: in-progress'));
    expect(await stale.writer.apply(stale.file, { fields: { status: 'done' } }, stale.seen)).toEqual({ ok: false, applied: { fields: false, body: false } });
    const half = setup();
    half.vault.app.fileManager.renameFile.mockRejectedValueOnce(new Error('name not allowed'));
    expect(await half.writer.apply(half.file, { fields: { priority: 'low' }, title: { was: 'Call the buyer', now: 'Ring the buyer' } }, half.seen))
      .toEqual({ ok: false, applied: { fields: true, body: false } });
    const text = setup();
    text.vault.app.fileManager.renameFile.mockRejectedValueOnce(new Error('name not allowed'));
    expect(await text.writer.apply(text.file, { body: { was: 'Bring the contract.', now: 'Bring it.' }, title: { was: 'Call the buyer', now: 'Ring the buyer' } }, text.seen))
      .toEqual({ ok: false, applied: { fields: false, body: true } });
    const whole = setup();
    expect(await whole.writer.apply(whole.file, { fields: { priority: 'low' } }, whole.seen)).toMatchObject({ ok: true, file: { path: 'Tasks/Call the buyer.md' } });
  });

  it('can be tried again after a save that wrote the text and then failed at the rename', async () => {
    const { vault, writer, notify, file, seen } = setup();
    const edit = { fields: { priority: 'low' }, body: { was: 'Bring the contract.', now: 'Bring two copies.' }, title: { was: 'Call the buyer', now: 'Ring the buyer' } };
    vault.app.fileManager.renameFile.mockRejectedValueOnce(new Error('name not allowed'));
    expect(await writer.update(file, edit, seen)).toBeNull();
    expect(notify).toHaveBeenCalledWith("Couldn't save “Call the buyer”: name not allowed");
    expect(vault.notes.get('Tasks/Call the buyer.md')).toContain('Bring two copies.');
    // The same save again: the fields and the text are there already, and only the rename is left.
    notify.mockClear();
    vault.app.vault.process.mockClear();
    expect((await writer.update(file, edit, seen))?.path).toBe('Tasks/Ring the buyer.md');
    expect(notify).not.toHaveBeenCalled();
    expect(vault.app.vault.process).not.toHaveBeenCalled();
    const text = vault.notes.get('Tasks/Ring the buyer.md')!;
    expect(text).toContain('Bring two copies.');
    expect(frontmatterOf(text)['priority']).toBe('low');
  });

  it('writes nothing, fields included, when the text changed elsewhere', async () => {
    const { vault, writer, notify, file, seen } = setup();
    vault.notes.set('Tasks/Call the buyer.md', NOTE.replace('Bring the contract.', 'Bring two copies.'));
    expect(await writer.update(file, { fields: { status: 'done' }, body: { was: 'Bring the contract.', now: 'Bring it.' } }, seen)).toBeNull();
    expect(vault.notes.get('Tasks/Call the buyer.md')).toContain('status: open');
    expect(vault.notes.get('Tasks/Call the buyer.md')).toContain('Bring two copies.');
    expect(notify).toHaveBeenCalledWith('“Call the buyer” changed elsewhere: its text is not what this dialog read. Nothing was saved.');
  });

  it('leaves text that changed between the check and the write', async () => {
    const { vault, writer, notify, file, seen } = setup();
    vault.app.vault.process.mockImplementationOnce(async (target: { path: string }, fn: (text: string) => string) => {
      const raced = NOTE.replace('Bring the contract.', 'Bring two copies.');
      const next = fn(raced);
      vault.notes.set(target.path, next);
      return next;
    });
    expect(await writer.update(file, { body: { was: 'Bring the contract.', now: 'Bring it.' } }, seen)).toBeNull();
    expect(vault.notes.get('Tasks/Call the buyer.md')).toContain('Bring two copies.');
    expect(notify).toHaveBeenCalledWith('“Call the buyer” changed elsewhere while it was being saved: its text was left as it is.');
  });

  it('renames the note for a new title, in its folder, after the other changes', async () => {
    const { vault, writer, file, seen } = setup();
    const saved = await writer.update(file, { fields: { status: 'done' }, title: { was: 'Call the buyer', now: 'Call the buyer: Friday' } }, seen);
    expect(saved?.path).toBe('Tasks/Call the buyer- Friday.md');
    expect(vault.app.fileManager.renameFile).toHaveBeenCalledTimes(1);
    expect(frontmatterOf(vault.notes.get('Tasks/Call the buyer- Friday.md')!)['status']).toBe('done');
    expect(vault.notes.has('Tasks/Call the buyer.md')).toBe(false);
  });

  it('writes nothing when the new title is taken, empty, or the same', async () => {
    const taken = setup({ 'Tasks/Call the buyer.md': NOTE, 'Tasks/Send the deck.md': 'x' });
    expect(await taken.writer.update(taken.file, { fields: { status: 'done' }, title: { was: 'Call the buyer', now: 'Send the deck' } }, taken.seen)).toBeNull();
    expect(taken.vault.notes.get('Tasks/Call the buyer.md')).toBe(NOTE);
    expect(taken.notify).toHaveBeenCalledWith('A note named “Send the deck” already exists. Nothing was saved.');
    const empty = setup();
    expect(await empty.writer.update(empty.file, { title: { was: 'Call the buyer', now: ' # ' } }, empty.seen)).toBeNull();
    expect(empty.notify).toHaveBeenCalledWith('A task needs a title.');
    const same = setup();
    expect(await same.writer.update(same.file, { title: { was: 'Call the buyer', now: 'Call the buyer' } }, same.seen)).not.toBeNull();
    expect(same.vault.app.fileManager.renameFile).not.toHaveBeenCalled();
  });

  it('never undoes a rename made elsewhere: an untouched title leaves the new name, a changed one is refused', async () => {
    // The note was renamed while the dialog was open; Obsidian's file object now has the new name.
    const renamed = (s: ReturnType<typeof setup>) => s.vault.app.fileManager.renameFile(s.file, 'Tasks/Ring the buyer.md');
    const untouched = setup();
    await renamed(untouched);
    untouched.vault.app.fileManager.renameFile.mockClear();
    expect((await untouched.writer.update(untouched.file, { fields: { priority: 'low' }, title: { was: 'Call the buyer', now: 'Call the buyer' } }, untouched.seen))?.path).toBe('Tasks/Ring the buyer.md');
    expect(untouched.vault.app.fileManager.renameFile).not.toHaveBeenCalled();
    expect(frontmatterOf(untouched.vault.notes.get('Tasks/Ring the buyer.md')!)['priority']).toBe('low');

    const changed = setup();
    await renamed(changed);
    expect(await changed.writer.update(changed.file, { fields: { priority: 'low' }, title: { was: 'Call the buyer', now: 'Phone the buyer' } }, changed.seen)).toBeNull();
    expect(changed.notify).toHaveBeenCalledWith('“Call the buyer” was renamed elsewhere to “Ring the buyer”. Nothing was saved.');
    expect(frontmatterOf(changed.vault.notes.get('Tasks/Ring the buyer.md')!)['priority']).toBe('high');
  });

  it('compares a list by its items, not by how they read joined together', async () => {
    const note = NOTE.replace('priority: high', 'priority: high\ntags:\n  - "alpha, beta"');
    const { vault, writer, notify, file } = setup({ 'Tasks/Call the buyer.md': note });
    const seen = frontmatterOf(note);
    // Elsewhere the one tag became two; joined they read the same, but they are not the same.
    vault.notes.set('Tasks/Call the buyer.md', note.replace('  - "alpha, beta"', '  - alpha\n  - beta'));
    expect(await writer.update(file, { fields: { tags: ['gamma'] } }, seen)).toBeNull();
    expect(notify).toHaveBeenCalledWith('“Call the buyer” changed elsewhere: tags is now “alpha, beta”. Nothing was saved.');
    expect(frontmatterOf(vault.notes.get('Tasks/Call the buyer.md')!)['tags']).toEqual(['alpha', 'beta']);
  });

  it('says so when Obsidian refuses the write', async () => {
    const { vault, writer, notify, file, seen } = setup();
    vault.app.fileManager.processFrontMatter.mockRejectedValueOnce(new Error('disk full'));
    expect(await writer.update(file, { fields: { status: 'done' } }, seen)).toBeNull();
    expect(notify).toHaveBeenCalledWith("Couldn't save “Call the buyer”: disk full");
  });
});

describe('sameFieldValue: what counts as the same value in a note', () => {
  it('keeps list items apart and in order', () => {
    expect(sameFieldValue(['alpha, beta'], ['alpha', 'beta'])).toBe(false);
    expect(sameFieldValue(['a', 'b'], ['b', 'a'])).toBe(false);
    expect(sameFieldValue(['a', 'b'], ['a', 'b'])).toBe(true);
    expect(sameFieldValue('a', ['a'])).toBe(false);
  });

  it('reads nothing as nothing, however it is written', () => {
    for (const a of [undefined, null, '', []]) for (const b of [undefined, null, '', []]) expect(sameFieldValue(a, b)).toBe(true);
    expect(sameFieldValue(null, 'open')).toBe(false);
    expect(sameFieldValue(0, null)).toBe(false);
  });

  it('reads a number or a yes/no as its text, and a link the same quoted or not', () => {
    expect(sameFieldValue(1, '1')).toBe(true);
    expect(sameFieldValue(true, 'true')).toBe(true);
    expect(sameFieldValue('2026-12-13', '2026-12-13')).toBe(true);
    expect(sameFieldValue([['Project Alpha']], '[[Project Alpha]]')).toBe(true);
    expect(sameFieldValue([[['Project Alpha']], '[[Project Beta]]'], ['[[Project Alpha]]', '[[Project Beta]]'])).toBe(true);
    expect(sameFieldValue('[[Project Alpha]]', '[[Project Beta]]')).toBe(false);
  });
});

describe('the writer completes a status change with the completed day (#841)', () => {
  // The rule is @vault/contract's, the one Engine applies on a tool write. The writer applies it
  // because it writes the file itself: nothing that calls it works the day out.
  const task = (fields: string) => `---\ntypes:\n  - task\n${fields}---\n`;
  const at = (note: string, settings: VaultSettings = VAULT) => {
    const vault = fakeVault({ 'Tasks/Call the buyer.md': note }, ['Tasks']);
    const file = vault.app.vault.getAbstractFileByPath('Tasks/Call the buyer.md') as never;
    const kind = taskKind('types', settings, 'UTC', new Date('2026-12-13T09:05:07Z'));
    const write = (fields: Record<string, unknown>) => writeTaskFields(vault.app as never, file, fields, frontmatterOf(note), kind);
    const held = () => frontmatterOf(vault.notes.get('Tasks/Call the buyer.md')!);
    return { write, held };
  };

  it('a status that becomes done brings today, in the vault\'s zone', async () => {
    const { write, held } = at(task('status: open\n'));
    await write({ status: 'done' });
    expect(held()).toEqual({ types: ['task'], status: 'done', completedDate: '2026-12-13' });
    // 23:30 in New York on the 12th is the 13th in UTC: the day follows the zone given.
    const late = fakeVault({ 'Tasks/T.md': task('status: open\n') }, ['Tasks']);
    const kind = taskKind('types', VAULT, 'America/New_York', new Date('2026-12-13T04:30:00Z'));
    await writeTaskFields(late.app as never, late.app.vault.getAbstractFileByPath('Tasks/T.md') as never, { status: 'done' }, { status: 'open' }, kind);
    expect(frontmatterOf(late.notes.get('Tasks/T.md')!)['completedDate']).toBe('2026-12-12');
  });

  it('a status that becomes anything else takes the day away, and a removed status too', async () => {
    const reopened = at(task('status: done\ncompletedDate: 2026-12-01\n'));
    await reopened.write({ status: 'open' });
    expect(reopened.held()).toEqual({ types: ['task'], status: 'open' });
    const cleared = at(task('status: done\ncompletedDate: 2026-12-01\n'));
    await cleared.write({ status: null });
    expect(cleared.held()).toEqual({ types: ['task'] });
  });

  it('is judged by the note as it is when written, and leaves a day the caller gives', async () => {
    // Done already, by another done status, with its day: the day it was completed stays.
    const moved = at(task('status: done\ncompletedDate: 2026-12-01\n'), { ...VAULT, taskDoneStatuses: ['done', 'shipped'] });
    await moved.write({ status: 'shipped' });
    expect(moved.held()).toMatchObject({ status: 'shipped', completedDate: '2026-12-01' });
    const given = at(task('status: open\n'));
    await given.write({ status: 'done', completedDate: '2024-03-04' });
    expect(given.held()).toMatchObject({ status: 'done', completedDate: '2024-03-04' });
    const kept = at(task('status: done\ncompletedDate: 2026-12-01\n'));
    await kept.write({ status: 'open', completedDate: '2026-12-01' });
    expect(kept.held()).toMatchObject({ status: 'open', completedDate: '2026-12-01' });
  });

  it('does nothing for a write that leaves the status alone, or in a vault that names no such field', async () => {
    const other = at(task('status: done\npriority: high\n'));
    await other.write({ priority: 'low' });
    expect(other.held()).toEqual({ types: ['task'], status: 'done', priority: 'low' });
    const unnamed = at(task('status: open\n'), { ...VAULT, taskCompletedField: null });
    await unnamed.write({ status: 'done' });
    expect(unnamed.held()).toEqual({ types: ['task'], status: 'done' });
  });

  it('a default the kind has for the completed day is no day the caller chose: a task made done still gets today', async () => {
    // Judged on what the caller gave, before defaults, as Engine judges a create-node.
    const schema: TaskSchema = { ...TASK_SCHEMA, fields: TASK_SCHEMA.fields.map(field => field.name === 'completedDate' ? { ...field, defaultValue: '2000-01-01' } : field) };
    const make = async (fields: Record<string, unknown>) => {
      const vault = fakeVault({}, ['Tasks']);
      const made = await writerFor(vault, { schema }).writer.create({ title: 'Call the buyer', fields });
      return frontmatterOf(vault.notes.get(made!.file.path)!);
    };
    expect(await make({ status: 'done' })).toMatchObject({ status: 'done', completedDate: '2026-12-13' });
    // A day the caller gives stands, and an empty one leaves the field out, default or not.
    expect(await make({ status: 'done', completedDate: '2024-03-04' })).toMatchObject({ completedDate: '2024-03-04' });
    expect(await make({ status: 'done', completedDate: '' })).not.toHaveProperty('completedDate');
    // A task made open gets the kind's default like any other field's.
    expect(await make({ status: 'open' })).toMatchObject({ status: 'open', completedDate: '2000-01-01' });
  });

  it('a new task made done gets the day; one made open, or given a day, is as given', async () => {
    const make = async (fields: Record<string, unknown>) => {
      const vault = fakeVault({}, ['Tasks']);
      const { writer } = writerFor(vault);
      const made = await writer.create({ title: 'Call the buyer', fields });
      return frontmatterOf(vault.notes.get(made!.file.path)!);
    };
    expect(await make({ status: 'done' })).toMatchObject({ status: 'done', completedDate: '2026-12-13' });
    expect(await make({ status: 'open' })).not.toHaveProperty('completedDate');
    expect(await make({})).not.toHaveProperty('completedDate');
    expect(await make({ status: 'done', completedDate: '2024-03-04' })).toMatchObject({ completedDate: '2024-03-04' });
  });
});

describe('writeNoteFields: the fields of a note that is no task (#869)', () => {
  const NOTE = '---\ntypes:\n  - project\nstatus: open\nsecret: keep\n---\n\nThe plan.\n';
  const rule = { types: new Map([...TYPES, { ...PROJECT, name: 'task', fields: definedFields(TASK_SCHEMA.fields) }].map(type => [type.name, type])), wikiType: 'wiki', typeKey: 'types' };
  const setup = (text = NOTE) => {
    const vault = fakeVault({ 'Projects/Alpha.md': text }, ['Projects']);
    const file = vault.app.vault.getAbstractFileByPath('Projects/Alpha.md') as never;
    const write = (fields: Record<string, unknown>, seen: Record<string, unknown>, by = rule) =>
      writeNoteFields(vault.app as never, file, fields, seen, taskKind('types', VAULT, 'UTC', new Date('2026-12-13T09:05:07Z')), by);
    return { write, now: () => vault.notes.get('Projects/Alpha.md')! };
  };

  it('sets the fields its type defines, as they are given, and removes one for a null', async () => {
    const { write, now } = setup();
    await write({ status: null, context: ['work'], billable: true, starts: '2026-12-20' }, { status: 'open' });
    expect(frontmatterOf(now())).toEqual({ types: ['project'], secret: 'keep', context: ['work'], billable: true, starts: '2026-12-20' });
    expect(now().endsWith('---\n\nThe plan.\n')).toBe(true);
  });

  it('writes nothing at all when one of the fields is not one its type defines', async () => {
    const { write, now } = setup();
    for (const fields of [{ status: 'done', secret: 'x' }, { types: ['task'] }, { title: 'Beta' }]) {
      await expect(write(fields, { status: 'open', secret: 'keep', types: ['project'] })).rejects.toThrow(NotEditable);
    }
    expect(now()).toBe(NOTE);
  });

  it('writes nothing to a note of no defined type, or one Engine writes, as the note is now', async () => {
    for (const types of ['  - jotting', '  - wiki', '  - project\n  - wiki']) {
      const text = NOTE.replace('  - project', types);
      const { write, now } = setup(text);
      await expect(write({ status: 'done' }, { status: 'open' })).rejects.toThrow(NotEditable);
      expect(now()).toBe(text);
    }
    const bare = setup('The plan.\n');
    await expect(bare.write({ status: 'done' }, {})).rejects.toThrow(NotEditable);
    expect(bare.now()).toBe('The plan.\n');
  });

  it('writes nothing over a value changed elsewhere', async () => {
    const { write, now } = setup();
    await expect(write({ status: 'done' }, { status: 'in-progress' })).rejects.toThrow(StaleEdit);
    expect(now()).toBe(NOTE);
  });

  it('a note that became a task meanwhile keeps its completed day, as any write of its status does', async () => {
    const { write, now } = setup(NOTE.replace('  - project', '  - task'));
    await write({ status: 'done' }, { status: 'open' });
    expect(frontmatterOf(now())).toMatchObject({ status: 'done', completedDate: '2026-12-13' });
  });
});
