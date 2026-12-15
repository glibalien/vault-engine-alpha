import { describe, expect, it, vi } from 'vitest';
import { parseYaml } from 'obsidian';
import { convertLineToTask } from '../../src/tasks/convert-line.js';
import { TaskWriter, type CreatedTask, type NewTask } from '../../src/tasks/task-writer.js';
import type { TaskSchema } from '../../src/engine/task-schema.js';
import { fakeVault } from './fake-vault.js';
import { TASK_SCHEMA, VAULT } from './fixtures.js';

interface Pos { line: number; ch: number }

/** An editor over lines of text, with a cursor or a selection. */
function fakeEditor(text: string, from: Pos, to: Pos = from) {
  const lines = text.split('\n');
  const editor = {
    lines,
    cursor: to,
    getCursor: (which?: string) => which === 'from' ? from : to,
    getLine: (n: number) => lines[n] ?? '',
    getValue: () => lines.join('\n'),
    lineCount: () => lines.length,
    replaceRange: vi.fn((replacement: string, start: Pos, end: Pos) => {
      const before = lines[start.line]!.slice(0, start.ch);
      const after = lines[end.line]!.slice(end.ch);
      lines.splice(start.line, end.line - start.line + 1, ...`${before}${replacement}${after}`.split('\n'));
    }),
    setCursor: vi.fn((pos: Pos) => { editor.cursor = pos; }),
  };
  return editor;
}

function setup(options: { notes?: Record<string, string>; schema?: TaskSchema | null } = {}) {
  const vault = fakeVault(options.notes ?? {}, ['Tasks']);
  const notify = vi.fn();
  const schema = () => options.schema === undefined ? TASK_SCHEMA : options.schema;
  const context = () => ({ vault: VAULT, timeZone: 'UTC' });
  const now = () => new Date('2026-12-13T09:05:07Z');
  const writer = new TaskWriter(vault.app as never, { ready: () => true, vault: context, typeKey: () => 'types', schema, now, notify });
  const convert = (editor: ReturnType<typeof fakeEditor>, w: TaskWriter = writer) =>
    convertLineToTask(vault.app as never, editor as never, 'Notes/Today.md', { writer: w, schema, vault: context, notify, now });
  return { vault, notify, writer, convert };
}
const frontmatterOf = (text: string) => parseYaml(text.slice(4, text.indexOf('\n---\n', 4))) as Record<string, unknown>;

describe('convertLineToTask (#814)', () => {
  it("makes a task from the cursor's line and leaves a link where its text was", async () => {
    const { vault, notify, convert } = setup();
    const editor = fakeEditor('# Today\n  - [ ] Call the buyer #sales ^b1\n- later', { line: 1, ch: 7 });
    await convert(editor);
    expect(editor.lines).toEqual(['# Today', '  - [[Call the buyer]] ^b1', '- later']);
    expect(editor.cursor).toEqual({ line: 1, ch: '  - [[Call the buyer]] ^b1'.length });
    expect(vault.app.fileManager.generateMarkdownLink).toHaveBeenCalledWith(expect.objectContaining({ path: 'Tasks/Call the buyer.md' }), 'Notes/Today.md');
    expect(frontmatterOf(vault.notes.get('Tasks/Call the buyer.md')!)).toMatchObject({ types: ['task'], status: 'open', scheduled: '2026-12-13', tags: ['sales'] });
    expect(notify).not.toHaveBeenCalled();
  });

  it('keeps an address written out with the task, since a file name cannot hold it', async () => {
    const { vault, convert } = setup();
    const editor = fakeEditor('- Read https://example.com/spec', { line: 0, ch: 0 });
    await convert(editor);
    expect(editor.lines).toEqual(['- [[Read https---example.com-spec]]']);
    expect(vault.notes.get('Tasks/Read https---example.com-spec.md')!.endsWith('---\n\nLinks: https://example.com/spec\n')).toBe(true);
  });

  it("keeps a Markdown link's address with the task, since the line that held it is replaced", async () => {
    const { vault, convert } = setup();
    const editor = fakeEditor('- Read [the specification](https://example.com/spec)', { line: 0, ch: 0 });
    await convert(editor);
    expect(editor.lines).toEqual(['- [[Read the specification]]']);
    expect(vault.notes.get('Tasks/Read the specification.md')!.endsWith('---\n\nLinks: [the specification](https://example.com/spec)\n')).toBe(true);
  });

  it('writes links that move into the task for where the task is, and leaves the others as typed', async () => {
    // From Notes/Today.md, `./spec.md` is Notes/spec.md and `[[#Details]]` a heading of Today. From
    // the task's folder neither would be. `[[Avery]]` and a web address lead to the same place.
    const { vault, convert } = setup({ notes: { 'Notes/Today.md': '', 'Notes/spec.md': '', 'People/Avery.md': '' } });
    const editor = fakeEditor(
      '- Read [the spec](./spec.md#Scope)\n  - see [[#Details]] and ask [[Avery]]\n  - or [the site](https://example.com/spec)',
      { line: 0, ch: 0 }, { line: 2, ch: 3 },
    );
    await convert(editor);
    expect(editor.lines).toEqual(['- [[Read the spec]]']);
    const text = vault.notes.get('Tasks/Read the spec.md')!;
    expect(text.slice(text.indexOf('\n---\n') + 5)).toBe([
      '',
      '- see [[Today#Details]] and ask [[Avery]]',
      '- or [the site](https://example.com/spec)',
      '',
      'Links: [[spec#Scope|the spec]]',
      '',
    ].join('\n'));
  });

  it('a ticked line makes a done task', async () => {
    const { vault, convert } = setup();
    await convert(fakeEditor('- [x] Call the buyer', { line: 0, ch: 0 }));
    expect(frontmatterOf(vault.notes.get('Tasks/Call the buyer.md')!)).toMatchObject({ status: 'done', completedDate: '2026-12-13' });
  });

  it('writes a reference-style link inline as it moves, since its definition stays in the note (#836)', async () => {
    const { vault, convert } = setup();
    const editor = fakeEditor(
      '- Read [the guide][guide]\n  - see [the guide][guide] before Friday\n  - and [Spec] too\n\n[guide]: https://example.com/spec\n[spec]: <https://example.com/a b> "The spec"',
      { line: 0, ch: 0 }, { line: 2, ch: 5 },
    );
    await convert(editor);
    expect(editor.lines[0]).toBe('- [[Read the guide]]');
    // The definitions stay in the note.
    expect(editor.lines).toContain('[guide]: https://example.com/spec');
    const task = vault.notes.get('Tasks/Read the guide.md')!;
    expect(task.endsWith(
      '---\n\n- see [the guide](https://example.com/spec) before Friday\n- and [Spec](<https://example.com/a b> "The spec") too\n\nLinks: [the guide](https://example.com/spec)\n',
    )).toBe(true);
  });

  it('a ticked line stays a done task when the note defines its checkbox letter, and fenced text stays as typed (Codex, #865)', async () => {
    const { vault, convert } = setup();
    const editor = fakeEditor(
      '- [x] Finish the report\n  ```\n  [x] literal\n  ```\n\n[x]: https://example.com/done',
      { line: 0, ch: 0 }, { line: 3, ch: 5 },
    );
    await convert(editor);
    expect(editor.lines[0]).toBe('- [[Finish the report]]');
    const task = vault.notes.get('Tasks/Finish the report.md')!;
    expect(task).toContain('status: done');
    expect(task).toContain('```\n[x] literal\n```');
    expect(task).not.toContain('example.com/done');
  });

  it('with several lines selected, the first is the task and the others its body; the link replaces them all', async () => {
    const { vault, convert } = setup();
    const editor = fakeEditor('intro\n- Call [[Avery]]\n  - bring the contract\n  - and a pen\nafter', { line: 1, ch: 2 }, { line: 3, ch: 5 });
    await convert(editor);
    expect(editor.lines).toEqual(['intro', '- [[Call Avery]]', 'after']);
    expect(vault.notes.get('Tasks/Call Avery.md')!.endsWith('---\n\n- bring the contract\n- and a pen\n\nLinks: [[Avery]]\n')).toBe(true);
  });

  it('a selection ending at the start of a line does not take that line', async () => {
    const { convert } = setup();
    const editor = fakeEditor('- Call the buyer\n- Send the deck', { line: 0, ch: 0 }, { line: 1, ch: 0 });
    await convert(editor);
    expect(editor.lines).toEqual(['- [[Call the buyer]]', '- Send the deck']);
  });

  it('links to the name the note took when the title was taken', async () => {
    const { notify, convert } = setup({ notes: { 'Tasks/Call the buyer.md': 'old' } });
    const editor = fakeEditor('Call the buyer', { line: 0, ch: 3 });
    await convert(editor);
    expect(editor.lines).toEqual(['[[Call the buyer 2]]']);
    expect(notify).toHaveBeenCalledWith('Made “Call the buyer 2”: “Call the buyer” already exists.');
  });

  it('says so and makes nothing when the line has nothing to make a task from', async () => {
    const { vault, notify, convert } = setup();
    const editor = fakeEditor('---', { line: 0, ch: 0 });
    await convert(editor);
    expect(notify).toHaveBeenCalledWith('Nothing on this line to make a task from.');
    expect(vault.app.vault.create).not.toHaveBeenCalled();
    expect(editor.replaceRange).not.toHaveBeenCalled();
  });

  it('says why and makes nothing while task tools cannot work', async () => {
    const { vault, notify, convert } = setup({ schema: null });
    const editor = fakeEditor('- Call the buyer', { line: 0, ch: 0 });
    await convert(editor);
    expect(notify).toHaveBeenCalledWith('Task tools need one connection to Engine first, to learn your task fields.');
    expect(vault.app.vault.create).not.toHaveBeenCalled();
    expect(editor.lines).toEqual(['- Call the buyer']);
  });

  it('leaves a line that changed while the note was being made, and says which task was made', async () => {
    const { notify, writer, convert } = setup();
    const editor = fakeEditor('- Call the buyer', { line: 0, ch: 0 });
    let finish!: () => void;
    const slow = Object.assign(Object.create(writer) as TaskWriter, {
      create: (task: NewTask): Promise<CreatedTask | null> => new Promise(resolve => { finish = () => { void writer.create(task).then(resolve); }; }),
    });
    const converting = convert(editor, slow);
    editor.lines[0] = '- Call the buyer tomorrow';
    finish();
    await converting;
    expect(editor.replaceRange).not.toHaveBeenCalled();
    expect(editor.lines).toEqual(['- Call the buyer tomorrow']);
    expect(notify).toHaveBeenCalledWith('Made “Call the buyer”. The line changed meanwhile, so it was left as it is.');
  });

  it('leaves the line when the note could not be made', async () => {
    const { vault, convert } = setup();
    vault.app.vault.create.mockRejectedValueOnce(new Error('disk full'));
    const editor = fakeEditor('- Call the buyer', { line: 0, ch: 0 });
    await convert(editor);
    expect(editor.lines).toEqual(['- Call the buyer']);
  });

  it('a second press while the first is still writing makes no second task', async () => {
    const { vault, writer, convert } = setup();
    const editor = fakeEditor('- Call the buyer', { line: 0, ch: 0 });
    let finish!: () => void;
    const create = vi.fn((task: NewTask): Promise<CreatedTask | null> => new Promise(resolve => { finish = () => { void writer.create(task).then(resolve); }; }));
    const slow = Object.assign(Object.create(writer) as TaskWriter, { create });
    const first = convert(editor, slow);
    await convert(editor, slow);
    finish();
    await first;
    expect(create).toHaveBeenCalledTimes(1);
    expect([...vault.notes.keys()]).toEqual(['Tasks/Call the buyer.md']);
    // And once it is done, the next press works again.
    const next = fakeEditor('- Send the deck', { line: 0, ch: 0 });
    await convert(next);
    expect(next.lines).toEqual(['- [[Send the deck]]']);
  });
});
