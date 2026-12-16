import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, within } from '@testing-library/react';
import type { TFile } from 'obsidian';
import { FieldsModal } from '../../src/chips/fields-modal.js';
import { taskKind, writeNoteFields } from '../../src/tasks/task-writer.js';
import { fakeVault, frontmatterOf } from '../tasks/fake-vault.js';
import { TYPES, VAULT } from '../tasks/fixtures.js';

afterEach(() => { cleanup(); document.body.replaceChildren(); });

const ALPHA = 'Projects/Alpha.md';
const NOTE = '---\ntypes:\n  - project\nstatus: open\npeople:\n  - "[[Avery]]"\nsecret: keep\ncreated: 2026-12-01T10:00:00\n---\n\nThe plan.\n';

async function opened(path = ALPHA, text: Record<string, string> = {}, write?: () => Promise<void>) {
  const vault = fakeVault({
    [ALPHA]: NOTE,
    'Meetings/Kickoff.md': '---\ntypes:\n  - meeting\ndate: "[[2026-12-13]]"\n---\n',
    'People/Avery.md': '---\ntypes:\n  - person\n---\n',
    'People/Blake.md': '---\ntypes:\n  - person\n---\n',
    ...text,
  }, ['Projects', 'People', 'Meetings']);
  const notify = vi.fn();
  const openFile = vi.fn();
  const app = { ...vault.app, workspace: { getLeaf: () => ({ openFile }) } };
  const rule = { types: new Map(TYPES.map(type => [type.name, type])), wikiType: 'wiki', typeKey: 'types' };
  const writes = vi.fn(write ?? ((file: TFile, fields: object, seen: object) =>
    writeNoteFields(app as never, file, fields as never, seen as never, taskKind('types', VAULT, 'UTC'), rule)));
  const modal = new FieldsModal(app as never, { rule: () => rule, vocabulary: () => VAULT, write: writes as never, notify }, vault.app.vault.getAbstractFileByPath(path) as TFile);
  // In the page before it opens, as Obsidian does it.
  document.body.appendChild(modal.containerEl);
  await act(async () => { modal.open(); });
  const ui = within(modal.contentEl);
  const isOpen = () => modal.contentEl.querySelector('form') !== null;
  const save = async () => { fireEvent.click(ui.getByRole('button', { name: 'Save' })); await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
  return { vault, modal, ui, notify, openFile, writes, isOpen, save };
}
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

describe('"Edit fields": the fields of a note that is no task (#869)', () => {
  it("shows its type's fields with what the note holds, and no title or text to change", async () => {
    const { modal, ui } = await opened();
    expect(modal.titleEl.textContent).toBe('Alpha');
    expect((ui.getByLabelText('Status') as HTMLSelectElement).value).toBe('open');
    expect(ui.getByText('Avery')).toBeTruthy();
    for (const absent of ['Title', 'Details', 'Created', 'Secret']) expect(ui.queryByLabelText(absent)).toBeNull();
    expect(document.activeElement).toBe(ui.getByLabelText('Status'));
  });

  it('saves the fields that changed, each as its type takes it, and leaves the rest of the note alone', async () => {
    const { vault, ui, save, writes, isOpen } = await opened();
    type(ui.getByLabelText('Status'), 'done');
    const people = ui.getByRole('combobox', { name: 'People' });
    fireEvent.focus(people);
    type(people, 'bla');
    fireEvent.keyDown(people, { key: 'Enter' });
    fireEvent.click(ui.getByLabelText('work'));
    type(ui.getByLabelText('Billable'), 'yes');
    type(ui.getByLabelText('Starts'), '2026-12-20');
    type(ui.getByLabelText('Budget'), '1200');
    await save();
    expect(writes.mock.calls[0]![1 as never]).toEqual({
      status: 'done', people: ['[[Avery]]', '[[Blake]]'], context: ['work'], billable: true, starts: '2026-12-20', budget: 1200,
    });
    const text = vault.notes.get(ALPHA)!;
    expect(frontmatterOf(text)).toMatchObject({ types: ['project'], secret: 'keep', status: 'done', budget: 1200 });
    expect(text.endsWith('---\n\nThe plan.\n')).toBe(true);
    expect(isOpen()).toBe(false);
  });

  it('saves a note that lacks a field its type requires, and writes nothing when nothing changed', async () => {
    const first = await opened();
    await first.save();
    expect(first.writes).not.toHaveBeenCalled();
    expect(first.isOpen()).toBe(false);
    const { ui, save, writes } = await opened();
    type(ui.getByLabelText('Size'), 'small');
    await save();
    expect(writes).toHaveBeenCalledWith(expect.anything(), { size: 'small' }, expect.anything());
  });

  it("edits a meeting's day as a day and writes the link to its daily note", async () => {
    const { vault, ui, save } = await opened('Meetings/Kickoff.md');
    const date = ui.getByLabelText('Date') as HTMLInputElement;
    expect([date.type, date.value]).toEqual(['date', '2026-12-13']);
    type(date, '2026-12-16');
    await save();
    expect(frontmatterOf(vault.notes.get('Meetings/Kickoff.md')!)).toMatchObject({ date: '[[2026-12-16]]' });
  });

  it('shows a link that names no day as it is written, to clear or leave', async () => {
    const { ui } = await opened('Meetings/Kickoff.md', { 'Meetings/Kickoff.md': '---\ntypes:\n  - meeting\ndate: "[[Launch week]]"\n---\n' });
    const date = ui.getByLabelText('Date') as HTMLInputElement;
    expect([date.readOnly, date.value]).toEqual([true, '[[Launch week]]']);
    expect(ui.getByRole('button', { name: 'Clear Date' })).toBeTruthy();
  });

  it('stays open with what was typed when the save is refused, saying why', async () => {
    const { vault, ui, save, isOpen } = await opened();
    type(ui.getByLabelText('Status'), 'done');
    vault.notes.set(ALPHA, NOTE.replace('status: open', 'status: in-progress'));
    await save();
    expect(ui.getByRole('alert').textContent).toBe('Not saved: status is now “in-progress”');
    expect(isOpen()).toBe(true);
    expect((ui.getByLabelText('Status') as HTMLSelectElement).value).toBe('done');
    expect(frontmatterOf(vault.notes.get(ALPHA)!)['status']).toBe('in-progress');
  });

  it('asks before dropping changes, and opens the note', async () => {
    const { modal, ui, isOpen, openFile } = await opened();
    type(ui.getByLabelText('Status'), 'done');
    act(() => modal.close());
    expect(isOpen()).toBe(true);
    fireEvent.click(ui.getByRole('button', { name: 'Keep editing' }));
    type(ui.getByLabelText('Status'), 'open');
    fireEvent.click(ui.getByRole('button', { name: 'Open note' }));
    expect(isOpen()).toBe(false);
    expect(openFile).toHaveBeenCalledWith(expect.objectContaining({ path: ALPHA }));
  });

  it('says so, and opens no form, for a note that has no fields to edit by the time it is read', async () => {
    const { notify, isOpen } = await opened('People/Avery.md');
    expect(isOpen()).toBe(false);
    expect(notify).toHaveBeenCalledWith('“Avery” has no fields to edit.');
  });
});
