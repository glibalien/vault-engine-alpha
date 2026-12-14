import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, within } from '@testing-library/react';
import type { TFile } from 'obsidian';
import { openTaskModal, type TaskModal, type TaskModalInput } from '../../src/tasks/task-modal.js';
import { TaskWriter } from '../../src/tasks/task-writer.js';
import type { TaskSchema } from '../../src/engine/task-schema.js';
import { fakeVault, frontmatterOf } from './fake-vault.js';
import { TASK_SCHEMA, VAULT } from './fixtures.js';

afterEach(() => { cleanup(); document.body.replaceChildren(); });

const NOTE = '---\ntypes:\n  - task\nstatus: open\npriority: high\nscheduled: 2026-12-13\nproject:\n  - "[[Project Alpha]]"\ndateCreated: 2026-12-01T10:00:00\n---\n\nBring the contract.\n';
const NOTES = (): Record<string, string> => ({
  'Tasks/Call the buyer.md': NOTE,
  'Tasks/Send the deck.md': '---\ntypes:\n  - task\nstatus: open\n---\n',
  'Projects/Project Alpha.md': '---\ntypes:\n  - project\n---\n',
  'Projects/Project Beta.md': '---\ntypes:\n  - project\n---\n',
});

async function opened(input: (vault: ReturnType<typeof fakeVault>) => TaskModalInput, options: { schema?: TaskSchema | null } = {}) {
  const vault = fakeVault(NOTES(), ['Tasks', 'Projects']);
  const notify = vi.fn();
  const openFile = vi.fn();
  const app = { ...vault.app, workspace: { getLeaf: () => ({ openFile }) } };
  const context = () => ({ vault: VAULT, timeZone: 'UTC' });
  const schema = () => options.schema === undefined ? TASK_SCHEMA : options.schema;
  const now = () => new Date('2026-12-13T09:05:07Z');
  const writer = new TaskWriter(app as never, { ready: () => true, vault: context, typeKey: () => 'types', schema, now, notify });
  let modal: TaskModal | null = null;
  await act(async () => { modal = openTaskModal(app as never, { writer, schema, vault: context, typeKey: () => 'types', notify, now }, input(vault)); });
  const m = modal as TaskModal | null;
  // In the page, as Obsidian shows a dialog: a form outside the document submits nothing.
  if (m) document.body.appendChild(m.containerEl);
  const ui = m ? within(m.contentEl) : null;
  const isOpen = () => m !== null && m.contentEl.querySelector('form') !== null;
  // A save is several awaits long: let them all finish before the test looks.
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  const save = async (name = /Create task|Save/) => { fireEvent.click(ui!.getByRole('button', { name })); await settle(); };
  return { vault, notify, openFile, modal: m, ui: ui!, isOpen, save, settle, writer };
}
const file = (vault: ReturnType<typeof fakeVault>, path: string) => vault.app.vault.getAbstractFileByPath(path) as TFile;
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

describe('the task dialog: a new task (#814)', () => {
  it("starts with the kind's defaults and writes what the form holds", async () => {
    const onSaved = vi.fn();
    const { vault, ui, isOpen, save, modal } = await opened(() => ({ mode: 'create', onSaved }));
    expect(modal!.titleEl.textContent).toBe('New task');
    expect((ui.getByLabelText('Status') as HTMLSelectElement).value).toBe('open');
    expect((ui.getByLabelText('Priority') as HTMLSelectElement).value).toBe('normal');
    expect((ui.getByLabelText('Scheduled') as HTMLInputElement).value).toBe('2026-12-13');
    // The stamps and the completed day are nobody's to fill in.
    expect(ui.queryByLabelText('Date created')).toBeNull();
    expect(ui.queryByLabelText('Completed date')).toBeNull();

    type(ui.getByLabelText('Title'), 'Call the buyer about renewal');
    type(ui.getByLabelText('Due'), '2026-12-20');
    fireEvent.click(ui.getByLabelText('work'));
    type(ui.getByLabelText('Tags'), 'sales, #q4');
    type(ui.getByLabelText('Details'), 'Bring the contract.');
    await save();

    const text = vault.notes.get('Tasks/Call the buyer about renewal.md')!;
    expect(frontmatterOf(text)).toEqual({
      types: ['task'], status: 'open', priority: 'normal', context: ['work'], date: '[[2026-12-13]]',
      scheduled: '2026-12-13', due: '2026-12-20', dateCreated: '2026-12-13T09:05:07', tags: ['sales', 'q4'],
    });
    expect(text.endsWith('---\n\nBring the contract.\n')).toBe(true);
    expect(isOpen()).toBe(false);
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ path: 'Tasks/Call the buyer about renewal.md' }));
  });

  it('writes no scheduled day when it was cleared, whatever the default, and a completed day for a task made done', async () => {
    const { vault, ui, save } = await opened(() => ({ mode: 'create', title: 'Pay the invoice' }));
    fireEvent.click(ui.getByRole('button', { name: 'Clear Scheduled' }));
    type(ui.getByLabelText('Status'), 'done');
    await save();
    const frontmatter = frontmatterOf(vault.notes.get('Tasks/Pay the invoice.md')!);
    expect(frontmatter).not.toHaveProperty('scheduled');
    expect(frontmatter).toMatchObject({ status: 'done', completedDate: '2026-12-13' });
  });

  it('starts from what the caller presets, and picks links from the notes in the vault', async () => {
    const { vault, ui, save } = await opened(() => ({ mode: 'create', title: 'Plan the launch', preset: { project: ['[[Project Alpha]]'] } }));
    expect(ui.getByText('Project Alpha')).toBeTruthy();
    const box = ui.getByRole('combobox', { name: 'Project' });
    fireEvent.focus(box);
    // Nothing typed: the notes of the field's kind, without the one already picked.
    expect(within(ui.getByRole('listbox')).getAllByRole('option').map(o => o.textContent)).toEqual(['Project BetaProjects']);
    type(box, 'bet');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(ui.getByText('Project Beta')).toBeTruthy();
    // A task to wait for: open tasks are offered for a field that links to tasks.
    const blockers = ui.getByRole('combobox', { name: 'Blocked by' });
    fireEvent.focus(blockers);
    fireEvent.mouseDown(within(ui.getByRole('listbox')).getByRole('option', { name: /Send the deck/ }));
    fireEvent.click(ui.getByRole('button', { name: 'Remove Project Alpha' }));
    await save();
    expect(frontmatterOf(vault.notes.get('Tasks/Plan the launch.md')!)).toMatchObject({ project: ['[[Project Beta]]'], blockedBy: ['[[Send the deck]]'] });
  });

  it('says what stops a save and saves nothing; Ctrl+Enter saves once it is put right', async () => {
    const { vault, ui, isOpen, save, settle } = await opened(() => ({ mode: 'create' }));
    await save();
    expect(ui.getByRole('alert').textContent).toBe('A task needs a title.');
    expect(vault.app.vault.create).not.toHaveBeenCalled();
    expect(isOpen()).toBe(true);
    type(ui.getByLabelText('Title'), 'Send the deck');     // taken: the note gets a number
    fireEvent.keyDown(ui.getByLabelText('Title'), { key: 'Enter', ctrlKey: true });
    await settle();
    expect(vault.notes.has('Tasks/Send the deck 2.md')).toBe(true);
    expect(isOpen()).toBe(false);
  });

  it("stays open with a message when the note can't be written", async () => {
    const { vault, notify, ui, isOpen, save } = await opened(() => ({ mode: 'create', title: 'Call the supplier' }));
    vault.app.vault.create.mockRejectedValueOnce(new Error('disk full'));
    await save();
    expect(isOpen()).toBe(true);
    expect(ui.getByRole('alert').textContent).toBe('Not saved. The notice says why.');
    expect(notify).toHaveBeenCalledWith("Couldn't make “Call the supplier”: disk full");
  });

  it('opens nothing and says why while task tools cannot work', async () => {
    const { modal, notify } = await opened(() => ({ mode: 'create' }), { schema: null });
    expect(modal).toBeNull();
    expect(notify).toHaveBeenCalledWith('Task tools need one connection to Engine first, to learn your task fields.');
  });
});

describe('the task dialog: an existing task', () => {
  const edit = (vault: ReturnType<typeof fakeVault>): TaskModalInput => ({ mode: 'edit', file: file(vault, 'Tasks/Call the buyer.md') });

  it('shows the note as it is, and saving it untouched writes nothing', async () => {
    const { vault, ui, isOpen, save, modal } = await opened(edit);
    expect(modal!.titleEl.textContent).toBe('Edit task');
    expect((ui.getByLabelText('Title') as HTMLInputElement).value).toBe('Call the buyer');
    expect((ui.getByLabelText('Priority') as HTMLSelectElement).value).toBe('high');
    expect((ui.getByLabelText('Details') as HTMLTextAreaElement).value).toBe('Bring the contract.');
    expect(ui.getByText('Project Alpha')).toBeTruthy();
    await save();
    expect(vault.notes.get('Tasks/Call the buyer.md')).toBe(NOTE);
    expect(vault.app.fileManager.processFrontMatter).not.toHaveBeenCalled();
    expect(vault.app.vault.process).not.toHaveBeenCalled();
    expect(isOpen()).toBe(false);
  });

  it('writes only what changed: a done status with its completed day, a cleared field, new text', async () => {
    const { vault, ui, save } = await opened(edit);
    type(ui.getByLabelText('Status'), 'done');
    type(ui.getByLabelText('Priority'), '');
    type(ui.getByLabelText('Details'), 'Bring two copies.');
    await save();
    const text = vault.notes.get('Tasks/Call the buyer.md')!;
    expect(frontmatterOf(text)).toEqual({
      types: ['task'], status: 'done', scheduled: '2026-12-13', project: ['[[Project Alpha]]'],
      dateCreated: '2026-12-01T10:00:00', completedDate: '2026-12-13',
    });
    expect(text.endsWith('---\n\nBring two copies.\n')).toBe(true);
    const written = vault.app.fileManager.processFrontMatter.mock.calls;
    expect(written).toHaveLength(1);
  });

  it('renames the note for a new title', async () => {
    const onSaved = vi.fn();
    const { vault, ui, save } = await opened(v => ({ ...edit(v), onSaved }));
    type(ui.getByLabelText('Title'), 'Ring the buyer');
    await save();
    expect(vault.notes.has('Tasks/Ring the buyer.md')).toBe(true);
    expect(vault.notes.has('Tasks/Call the buyer.md')).toBe(false);
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ path: 'Tasks/Ring the buyer.md' }));
  });

  it('stays open and saves nothing when the note changed elsewhere meanwhile', async () => {
    const { vault, notify, ui, isOpen, save } = await opened(edit);
    vault.notes.set('Tasks/Call the buyer.md', NOTE.replace('status: open', 'status: in-progress'));
    type(ui.getByLabelText('Status'), 'done');
    await save();
    expect(isOpen()).toBe(true);
    expect(ui.getByRole('alert').textContent).toBe('Not saved. The notice says why.');
    expect(notify).toHaveBeenCalledWith('“Call the buyer” changed elsewhere: status is now “in-progress”. Nothing was saved.');
    expect(vault.notes.get('Tasks/Call the buyer.md')).toContain('status: in-progress');
  });

  it('keeps a value the kind no longer lists, and a time on a day', async () => {
    const { vault, ui, save } = await opened((v) => {
      v.notes.set('Tasks/Call the buyer.md', NOTE.replace('status: open', 'status: waiting').replace('scheduled: 2026-12-13', 'scheduled: 2026-12-13T09:30'));
      return edit(v);
    });
    expect((ui.getByLabelText('Status') as HTMLSelectElement).value).toBe('waiting');
    const day = ui.getByLabelText('Scheduled') as HTMLInputElement;
    expect([day.type, day.value]).toEqual(['datetime-local', '2026-12-13T09:30']);
    type(ui.getByLabelText('Priority'), 'low');
    await save();
    expect(frontmatterOf(vault.notes.get('Tasks/Call the buyer.md')!)).toMatchObject({ status: 'waiting', scheduled: '2026-12-13T09:30', priority: 'low' });
  });

  it('takes the # off a tag and leaves it on a word of any other list', async () => {
    const codes = { name: 'codes', type: 'list' as const, listItemType: 'string' as const, required: false, defaultValue: null, enumValues: null, referenceTarget: null, label: null };
    const { vault, ui, save } = await opened((v) => {
      v.notes.set('Tasks/Call the buyer.md', NOTE.replace('priority: high', 'priority: high\ncodes:\n  - "#123"'));
      return edit(v);
    }, { schema: { ...TASK_SCHEMA, fields: [...TASK_SCHEMA.fields, codes] } });
    expect(ui.getByText('#123')).toBeTruthy();
    type(ui.getByLabelText('Codes'), '#123, #456');
    type(ui.getByLabelText('Tags'), '#sales, q4');
    await save();
    expect(frontmatterOf(vault.notes.get('Tasks/Call the buyer.md')!)).toMatchObject({ codes: ['#123', '#456'], tags: ['sales', 'q4'] });
  });

  it('keeps a list item that holds a comma as one item when another is added or one is removed', async () => {
    const { vault, ui, save } = await opened((v) => {
      v.notes.set('Tasks/Call the buyer.md', NOTE.replace('priority: high', 'priority: high\ntags:\n  - "alpha, beta"\n  - old'));
      return edit(v);
    });
    expect(ui.getByText('alpha, beta')).toBeTruthy();
    const box = ui.getByLabelText('Tags');
    type(box, 'gamma');
    fireEvent.keyDown(box, { key: 'Enter' });
    fireEvent.click(ui.getByRole('button', { name: 'Remove old' }));
    await save();
    expect(frontmatterOf(vault.notes.get('Tasks/Call the buyer.md')!)['tags']).toEqual(['alpha, beta', 'gamma']);
  });

  it('adds a word still in the box when the form is saved, by the button or by Ctrl+Enter', async () => {
    const byButton = await opened(edit);
    type(byButton.ui.getByLabelText('Tags'), 'typed');
    fireEvent.blur(byButton.ui.getByLabelText('Tags'));
    await byButton.save();
    expect(frontmatterOf(byButton.vault.notes.get('Tasks/Call the buyer.md')!)['tags']).toEqual(['typed']);
    cleanup(); document.body.replaceChildren();
    const byKey = await opened(edit);
    const box = byKey.ui.getByLabelText('Tags');
    type(box, 'typed');
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    await byKey.settle();
    expect(frontmatterOf(byKey.vault.notes.get('Tasks/Call the buyer.md')!)['tags']).toEqual(['typed']);
  });

  it('counts a word typed into a list box and not yet added as a change: closing asks first', async () => {
    const { ui, isOpen, modal } = await opened(edit);
    type(ui.getByLabelText('Tags'), 'half-typed');
    act(() => { modal!.close(); });
    expect(isOpen()).toBe(true);
    expect(ui.getByRole('alertdialog', { name: 'Discard changes?' })).toBeTruthy();
    expect((ui.getByLabelText('Tags') as HTMLInputElement).value).toBe('half-typed');
    // Emptied again, nothing is unsaved.
    fireEvent.click(ui.getByRole('button', { name: 'Keep editing' }));
    type(ui.getByLabelText('Tags'), '');
    act(() => { modal!.close(); });
    expect(isOpen()).toBe(false);
  });

  it('after a save that wrote the fields and failed at the rename, a field put back is written back', async () => {
    let target!: TFile;
    const { vault, ui, isOpen, save } = await opened((v) => { target = file(v, 'Tasks/Call the buyer.md'); return { mode: 'edit', file: target }; });
    type(ui.getByLabelText('Priority'), 'low');
    type(ui.getByLabelText('Title'), 'Ring the buyer');
    vault.app.fileManager.renameFile.mockRejectedValueOnce(new Error('name not allowed'));
    await save();
    expect(isOpen()).toBe(true);
    expect(frontmatterOf(vault.notes.get('Tasks/Call the buyer.md')!)['priority']).toBe('low');
    // The user changes their mind about the priority, and saves again.
    type(ui.getByLabelText('Priority'), 'high');
    await save();
    expect(isOpen()).toBe(false);
    expect(frontmatterOf(vault.notes.get('Tasks/Ring the buyer.md')!)['priority']).toBe('high');
  });

  it('after a half-applied save, still catches a change made elsewhere to a field it never touched', async () => {
    let target!: TFile;
    const { vault, notify, ui, isOpen, save } = await opened((v) => { target = file(v, 'Tasks/Call the buyer.md'); return { mode: 'edit', file: target }; });
    type(ui.getByLabelText('Priority'), 'low');
    type(ui.getByLabelText('Title'), 'Ring the buyer');
    vault.app.fileManager.renameFile.mockRejectedValueOnce(new Error('name not allowed'));
    await save();
    // Meanwhile the task is finished elsewhere. The form still shows it open, and was never asked to change it.
    vault.notes.set('Tasks/Call the buyer.md', vault.notes.get('Tasks/Call the buyer.md')!.replace('status: open', 'status: done\ncompletedDate: 2026-12-13'));
    await save();
    expect(isOpen()).toBe(false);
    expect(frontmatterOf(vault.notes.get('Tasks/Ring the buyer.md')!)).toMatchObject({ status: 'done', completedDate: '2026-12-13', priority: 'low' });
    expect(notify).not.toHaveBeenCalledWith(expect.stringContaining('changed elsewhere'));
  });

  it('holds the form still while a save is on its way', async () => {
    let finish!: () => void;
    const { vault, ui, isOpen, settle } = await opened(edit);
    vault.app.fileManager.processFrontMatter.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    type(ui.getByLabelText('Priority'), 'low');
    fireEvent.click(ui.getByRole('button', { name: 'Save' }));
    await settle();
    expect(isOpen()).toBe(true);
    for (const label of ['Title', 'Priority', 'Details']) expect((ui.getByLabelText(label) as HTMLInputElement).closest('fieldset')!.disabled, label).toBe(true);
    expect((ui.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    finish();
    await settle();
    expect(isOpen()).toBe(false);
  });

  it('cannot be closed or discarded while a save is on its way: the save would land all the same', async () => {
    let finish!: () => void;
    const held = () => new Promise<void>((resolve) => { finish = resolve; });
    // Esc, the × and a click outside all reach close(): mid-save it does nothing, and asks nothing.
    const { vault, ui, modal, isOpen, settle } = await opened(edit);
    type(ui.getByLabelText('Priority'), 'low');
    vault.app.fileManager.processFrontMatter.mockImplementationOnce(held);
    fireEvent.click(ui.getByRole('button', { name: 'Save' }));
    await settle();
    await act(async () => { modal!.close(); });
    expect(isOpen()).toBe(true);
    expect(ui.queryByRole('button', { name: 'Discard' })).toBeNull();
    finish();
    await settle();
    expect(isOpen()).toBe(false);

    // Asked before the save began (Esc, then Ctrl+Enter): Discard waits for the save too.
    const asked = await opened(edit);
    type(asked.ui.getByLabelText('Priority'), 'low');
    await act(async () => { asked.modal!.close(); });
    asked.vault.app.fileManager.processFrontMatter.mockImplementationOnce(held);
    fireEvent.keyDown(asked.ui.getByLabelText('Title'), { key: 'Enter', ctrlKey: true });
    await asked.settle();
    expect((asked.ui.getByRole('button', { name: 'Discard' }) as HTMLButtonElement).disabled).toBe(true);
    expect((asked.ui.getByRole('button', { name: 'Keep editing' }) as HTMLButtonElement).disabled).toBe(true);
    finish();
    await asked.settle();
    expect(asked.isOpen()).toBe(false);

    // A save that fails leaves a dialog that can be closed again.
    let fail!: (err: Error) => void;
    const again = await opened(edit);
    type(again.ui.getByLabelText('Priority'), 'low');
    again.vault.app.fileManager.processFrontMatter.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { fail = reject; }));
    fireEvent.click(again.ui.getByRole('button', { name: 'Save' }));
    await again.settle();
    expect((again.ui.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
    expect((again.ui.getByRole('button', { name: 'Open note' }) as HTMLButtonElement).disabled).toBe(true);
    fail(new Error('disk full'));
    await again.settle();
    expect(again.isOpen()).toBe(true);
    expect(again.notify).toHaveBeenCalledWith(expect.stringContaining('disk full'));
    fireEvent.click(again.ui.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(again.ui.getByRole('button', { name: 'Discard' }));
    expect(again.isOpen()).toBe(false);
  });

  it('shows a time written with its time zone as it is, and never rewrites it', async () => {
    const { vault, ui, save } = await opened((v) => {
      v.notes.set('Tasks/Call the buyer.md', NOTE.replace('scheduled: 2026-12-13', 'scheduled: 2026-06-16T01:00:00Z'));
      return edit(v);
    });
    const box = ui.getByLabelText('Scheduled') as HTMLInputElement;
    expect([box.type, box.value, box.readOnly]).toEqual(['text', '2026-06-16T01:00:00Z', true]);
    type(ui.getByLabelText('Priority'), 'low');
    await save();
    expect(frontmatterOf(vault.notes.get('Tasks/Call the buyer.md')!)).toMatchObject({ scheduled: '2026-06-16T01:00:00Z', priority: 'low' });
  });

  it('clears a time written with its time zone when asked', async () => {
    const { vault, ui, save } = await opened((v) => {
      v.notes.set('Tasks/Call the buyer.md', NOTE.replace('scheduled: 2026-12-13', 'scheduled: 2026-06-16T01:00:00+02:00'));
      return edit(v);
    });
    fireEvent.click(ui.getByRole('button', { name: 'Clear Scheduled' }));
    expect((ui.getByLabelText('Scheduled') as HTMLInputElement).type).toBe('date');
    await save();
    expect(frontmatterOf(vault.notes.get('Tasks/Call the buyer.md')!)).not.toHaveProperty('scheduled');
  });

  it('asks before closing with changes: Keep editing stays, Discard closes without saving', async () => {
    const { vault, ui, isOpen, modal } = await opened(edit);
    type(ui.getByLabelText('Details'), 'Something new.');
    act(() => { modal!.close(); });
    expect(isOpen()).toBe(true);
    expect(ui.getByRole('alertdialog', { name: 'Discard changes?' })).toBeTruthy();
    // Asked again while the question is up (Esc twice, a click outside): still open, still asking.
    act(() => { modal!.close(); });
    act(() => { modal!.close(); });
    expect(isOpen()).toBe(true);
    expect((ui.getByLabelText('Details') as HTMLTextAreaElement).value).toBe('Something new.');
    fireEvent.click(ui.getByRole('button', { name: 'Keep editing' }));
    expect(ui.queryByRole('alertdialog')).toBeNull();
    expect((ui.getByLabelText('Details') as HTMLTextAreaElement).value).toBe('Something new.');
    act(() => { modal!.close(); });
    act(() => { fireEvent.click(ui.getByRole('button', { name: 'Discard' })); });
    expect(isOpen()).toBe(false);
    expect(vault.notes.get('Tasks/Call the buyer.md')).toBe(NOTE);
  });

  it('leaves a rename made elsewhere alone when the title was not touched', async () => {
    // Obsidian keeps one file object per note: the dialog's is the one a rename changes.
    let target!: TFile;
    const { vault, ui, save } = await opened((v) => { target = file(v, 'Tasks/Call the buyer.md'); return { mode: 'edit', file: target }; });
    // Renamed in the file explorer while the dialog is open.
    await vault.app.fileManager.renameFile(target, 'Tasks/Ring the buyer.md');
    vault.app.fileManager.renameFile.mockClear();
    type(ui.getByLabelText('Priority'), 'low');
    await save();
    expect(vault.app.fileManager.renameFile).not.toHaveBeenCalled();
    expect(vault.notes.has('Tasks/Call the buyer.md')).toBe(false);
    expect(frontmatterOf(vault.notes.get('Tasks/Ring the buyer.md')!)['priority']).toBe('low');
  });

  it('removes the completed day when an optional status is cleared', async () => {
    const optional: TaskSchema = { ...TASK_SCHEMA, fields: TASK_SCHEMA.fields.map(f => f.name === 'status' ? { ...f, required: false } : f) };
    const { vault, ui, save } = await opened((v) => {
      v.notes.set('Tasks/Call the buyer.md', NOTE.replace('status: open', 'status: done\ncompletedDate: 2026-12-01'));
      return edit(v);
    }, { schema: optional });
    type(ui.getByLabelText('Status'), '');
    await save();
    const frontmatter = frontmatterOf(vault.notes.get('Tasks/Call the buyer.md')!);
    expect(frontmatter).not.toHaveProperty('status');
    expect(frontmatter).not.toHaveProperty('completedDate');
  });

  it('closes at once when nothing changed, and opens the note from the dialog', async () => {
    const first = await opened(edit);
    act(() => { first.modal!.close(); });
    expect(first.isOpen()).toBe(false);
    const second = await opened(edit);
    act(() => { fireEvent.click(second.ui.getByRole('button', { name: 'Open note' })); });
    expect(second.isOpen()).toBe(false);
    expect(second.openFile).toHaveBeenCalledWith(expect.objectContaining({ path: 'Tasks/Call the buyer.md' }));
  });
});

describe('the task dialog: a note that cannot be read', () => {
  it('says so and closes instead of showing an empty form', async () => {
    const { notify, isOpen } = await opened((vault) => {
      vault.app.vault.read.mockRejectedValueOnce(new Error('file is gone'));
      return { mode: 'edit', file: file(vault, 'Tasks/Call the buyer.md') };
    });
    expect(notify).toHaveBeenCalledWith("Couldn't open the task: file is gone");
    expect(isOpen()).toBe(false);
  });
});
