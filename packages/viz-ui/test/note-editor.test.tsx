// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { VizClientProvider } from '../src/viz-client-context.js';
import { NoteEditor, editorFields } from '../src/NoteEditor.js';
import type { Schema } from '@vault/query-core';

afterEach(() => cleanup());

const SCHEMA: Schema = {
  name: 'task', display_name: 'Task',
  fields: [
    { name: 'status', type: 'enum', required: true, default_value: 'open', enum_values: ['open', 'done'], ui: null },
    { name: 'due', type: 'date', required: false, default_value: null, ui: null },
  ],
};

type Reply = { ok: true; data: unknown } | { ok: false; error: { code: string; message: string } };
const wrap = (reply: Reply): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify({ ...reply, warnings: [] }) }] });

/** A fake Engine: one note, versioned, with update-node and undo-operations. */
function engine(options: { conflictOnBody?: boolean; undoConflict?: boolean; dropBodySave?: boolean } = {}) {
  const state = {
    version: 3, hash: 'h3', body: 'First line.\n\nSecond.', status: 'open' as string,
    calls: [] as Array<{ name: string; args: Record<string, unknown> }>,
  };
  const node = () => ({
    id: 'n1', title: 'Ship the editor', file_path: 'Tasks/Ship the editor.md', types: ['task'], version: state.version,
    fields: { status: { value: state.status, type: 'text', source: 'frontmatter' }, owner_note: { value: 'kept as text', type: 'text', source: 'frontmatter' } },
    body: state.body, metadata: { content_hash: state.hash },
  });
  const call = vi.fn(async ({ name, arguments: args = {} }: { name: string; arguments?: Record<string, unknown> }): Promise<CallToolResult> => {
    state.calls.push({ name, args });
    if (name === 'get-node') return wrap({ ok: true, data: node() });
    if (name === 'describe-schema') return wrap({ ok: true, data: SCHEMA });
    if (name === 'undo-operations') {
      if (options.undoConflict) return wrap({ ok: true, data: { total_undone: 0, total_conflicts: 1, conflicts: [{ node_id: 'n1', reason: 'modified_after_operation' }] } });
      state.body = 'First line.\n\nSecond.'; state.status = 'open'; state.version++; state.hash = `h${state.version}`;
      return wrap({ ok: true, data: { total_undone: 1, total_conflicts: 0, conflicts: [] } });
    }
    if (name === 'update-node') {
      if (args.dry_run) {
        const set = args.set_fields as Record<string, unknown>;
        const [field, value] = Object.entries(set)[0]!;
        return wrap({ ok: true, data: { dry_run: true, preview: { node_id: 'n1', file_path: '', title: '', types: ['task'], coerced_state: { [field]: { field, value, source: 'provided', changed: true } }, fixable: [], orphan_fields: [] } } });
      }
      if (args.expected_version !== state.version) return wrap({ ok: false, error: { code: 'STALE_NODE', message: 'stale' } });
      if (args.set_body !== undefined) {
        if (options.dropBodySave) throw new Error('connection lost');
        if (options.conflictOnBody) return wrap({ ok: false, error: { code: 'CONTENT_HASH_MISMATCH', message: 'changed on disk' } });
        state.body = String(args.set_body);
      }
      if (args.set_fields) state.status = String((args.set_fields as Record<string, unknown>).status);
      state.version++;
      state.hash = `h${state.version}`;
      return wrap({ ok: true, data: { node_id: 'n1', file_path: '', title: '', types: ['task'], coerced_state: {}, orphan_fields: [], version: state.version, content_hash: state.hash, operation_id: `op${state.version}` } });
    }
    return wrap({ ok: false, error: { code: 'UNKNOWN', message: name } });
  });
  return { state, call };
}

/** Holds the next call `matches` picks until the returned `release` is called. */
function holdNext(e: ReturnType<typeof engine>, matches: (name: string, args: Record<string, unknown>) => boolean) {
  const gate: { release?: () => void } = {};
  const plain = e.call.getMockImplementation()!;
  let held = false;
  e.call.mockImplementation(async (req) => {
    if (!held && matches(req.name, req.arguments ?? {})) {
      held = true;
      await new Promise<void>(r => { gate.release = r; });
    }
    return plain(req);
  });
  return gate;
}

function open(e = engine()) {
  render(<VizClientProvider call={e.call}><NoteEditor target={{ title: 'Ship the editor' }} /></VizClientProvider>);
  return e;
}

describe('NoteEditor: one note, editable in place (#802)', () => {
  it('reads the note by the name it was given, and lists the claimed fields then the others', async () => {
    const e = open();
    await screen.findByText('Ship the editor');
    expect(e.state.calls[0]).toEqual({ name: 'get-node', args: { title: 'Ship the editor', include_embeds: false } });
    await waitFor(() => expect(screen.getAllByRole('term').map(t => t.textContent)).toEqual(['status *', 'due', 'owner_note']));
    expect((screen.getByLabelText('Note body') as HTMLTextAreaElement).value).toBe('First line.\n\nSecond.');
  });

  it('saves the body with the version and content hash it read, then offers to undo it', async () => {
    const e = open();
    const box = await screen.findByLabelText('Note body');
    fireEvent.change(box, { target: { value: 'Rewritten.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved.');
    const save = e.state.calls.find(c => c.name === 'update-node' && c.args.set_body !== undefined)!;
    expect(save.args).toEqual({ node_id: 'n1', set_body: 'Rewritten.', expected_version: 3, expected_content_hash: 'h3', dry_run: false });
    expect(e.state.body).toBe('Rewritten.');

    fireEvent.click(screen.getByRole('button', { name: 'Undo the body change' }));
    await screen.findByText('Undid the body change.');
    expect(e.state.calls.find(c => c.name === 'undo-operations')!.args).toEqual({ operation_ids: ['op4'], dry_run: false });
    await waitFor(() => expect((screen.getByLabelText('Note body') as HTMLTextAreaElement).value).toBe('First line.\n\nSecond.'));
  });

  it('refuses to save over a change made elsewhere, and keeps the text typed to copy after a reload', async () => {
    const e = open(engine({ conflictOnBody: true }));
    const box = await screen.findByLabelText('Note body');
    fireEvent.change(box, { target: { value: 'My careful rewrite.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/changed since you started editing it/);
    expect(e.state.body).toBe('First line.\n\nSecond.');
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Reload the latest' }));
    await screen.findByText('Your unsaved text');
    expect(screen.getByText('My careful rewrite.').tagName).toBe('PRE');
    expect((screen.getByLabelText('Note body') as HTMLTextAreaElement).value).toBe('First line.\n\nSecond.');
  });

  it('edits a field with a dry run before the commit, keeping text typed in the body', async () => {
    const e = open();
    const box = await screen.findByLabelText('Note body');
    fireEvent.change(box, { target: { value: 'Unsaved words.' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Edit status' }));
    fireEvent.mouseDown(await screen.findByRole('option', { name: 'done' }));
    await waitFor(() => expect(e.state.status).toBe('done'));
    const updates = e.state.calls.filter(c => c.name === 'update-node');
    expect(updates.map(c => c.args.dry_run)).toEqual([true, false]);
    expect(updates[1]!.args).toMatchObject({ set_fields: { status: 'done' }, expected_version: 3 });
    await screen.findByRole('button', { name: 'Undo the field change' });
    expect((screen.getByLabelText('Note body') as HTMLTextAreaElement).value).toBe('Unsaved words.');
  });

  it('says why when the note can\'t be found', async () => {
    const call = vi.fn(async () => wrap({ ok: false, error: { code: 'NOT_FOUND', message: 'No note matches that title.' } }));
    render(<VizClientProvider call={call}><NoteEditor target={{ title: 'Nothing' }} /></VizClientProvider>);
    expect((await screen.findByRole('alert')).textContent).toBe('No note matches that title.');
  });
  it('says when an undo was refused because the note changed since, and keeps the button (Codex, #823)', async () => {
    const e = open(engine({ undoConflict: true }));
    fireEvent.change(await screen.findByLabelText('Note body'), { target: { value: 'Rewritten.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved.');
    fireEvent.click(screen.getByRole('button', { name: 'Undo the body change' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Not undone: the note changed after the body change, so it was left as it is.');
    expect(screen.getByRole('button', { name: 'Undo the body change' })).toBeTruthy();
    expect(e.state.body).toBe('Rewritten.');
  });

  it('keeps text typed while a save runs as unsaved text, not a conflict', async () => {
    let release!: () => void;
    const e = engine();
    const plain = e.call.getMockImplementation()!;
    e.call.mockImplementation(async (req) => {
      if (req.name === 'update-node' && req.arguments?.set_body !== undefined) await new Promise<void>(r => { release = r; });
      return plain(req);
    });
    open(e);
    const box = await screen.findByLabelText('Note body');
    fireEvent.change(box, { target: { value: 'Rewritten.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(release).toBeTypeOf('function'));
    fireEvent.change(screen.getByLabelText('Note body'), { target: { value: 'Rewritten. And more.' } });
    release();
    await screen.findByText('Saved.');
    expect(screen.queryByText(/changed since you started editing it/)).toBeNull();
    expect((screen.getByLabelText('Note body') as HTMLTextAreaElement).value).toBe('Rewritten. And more.');
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false);
    expect(e.state.body).toBe('Rewritten.');
  });

  it('keeps text typed while an undo runs, and says the undo changed the text under it (Codex, #823)', async () => {
    const e = open();
    fireEvent.change(await screen.findByLabelText('Note body'), { target: { value: 'Rewritten.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved.');
    const gate = holdNext(e, name => name === 'undo-operations');
    fireEvent.click(screen.getByRole('button', { name: 'Undo the body change' }));
    await waitFor(() => expect(gate.release).toBeTypeOf('function'));
    fireEvent.change(screen.getByLabelText('Note body'), { target: { value: 'A new thought.' } });
    gate.release!();
    await screen.findByText('Undid the body change.');
    await screen.findByText(/changed since you started editing it/);
    expect((screen.getByLabelText('Note body') as HTMLTextAreaElement).value).toBe('A new thought.');
    expect(e.state.body).toBe('First line.\n\nSecond.');
  });

  it('keeps for copying the text as it stands when the latest arrives, typing during the reload included (Codex, #823)', async () => {
    const e = open(engine({ conflictOnBody: true }));
    fireEvent.change(await screen.findByLabelText('Note body'), { target: { value: 'Mine.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/changed since you started editing it/);
    const gate = holdNext(e, name => name === 'get-node');
    fireEvent.click(screen.getByRole('button', { name: 'Reload the latest' }));
    await waitFor(() => expect(gate.release).toBeTypeOf('function'));
    fireEvent.change(screen.getByLabelText('Note body'), { target: { value: 'Mine. And more.' } });
    gate.release!();
    await screen.findByText('Your unsaved text');
    expect(document.querySelector('.vz-note-editor-kept pre')!.textContent).toBe('Mine. And more.');
    expect((screen.getByLabelText('Note body') as HTMLTextAreaElement).value).toBe('First line.\n\nSecond.');
    expect(screen.queryByText(/changed since you started editing it/)).toBeNull();
  });

  it('lets the user try again when a save never reaches the Engine (Codex, #823)', async () => {
    open(engine({ dropBodySave: true }));
    fireEvent.change(await screen.findByLabelText('Note body'), { target: { value: 'Rewritten.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Not saved: connection lost. Your text is still here; try again.');
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    expect((screen.getByLabelText('Note body') as HTMLTextAreaElement).value).toBe('Rewritten.');
  });

  it('stops a save when a reload finds the body changed elsewhere under unsaved text (Codex, #823)', async () => {
    const e = open();
    fireEvent.change(await screen.findByLabelText('Note body'), { target: { value: 'My draft.' } });
    // Someone else changes the body, then a field edit reloads the note.
    e.state.body = 'Changed elsewhere.'; e.state.version++; e.state.hash = `h${e.state.version}`;
    fireEvent.click(await screen.findByRole('button', { name: 'Edit status' }));
    fireEvent.mouseDown(await screen.findByRole('option', { name: 'done' }));
    // The field edit hits the version the other change moved: reloading reads the new body.
    fireEvent.click(await screen.findByRole('button', { name: 'Reload' }));
    await screen.findByText(/changed since you started editing it/);
    expect(e.state.status).toBe('open');
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText('Note body') as HTMLTextAreaElement).value).toBe('My draft.');
    expect(e.state.body).toBe('Changed elsewhere.');
  });

  it('shows the field as the Engine has it after an undo, and edits a field after a body save (Codex, #823)', async () => {
    const e = open();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit status' }));
    fireEvent.mouseDown(await screen.findByRole('option', { name: 'done' }));
    await screen.findByRole('button', { name: 'Undo the field change' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit status' }).textContent).toBe('done'));
    fireEvent.click(screen.getByRole('button', { name: 'Undo the field change' }));
    await screen.findByText('Undid the field change.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit status' }).textContent).toBe('open'));

    fireEvent.change(screen.getByLabelText('Note body'), { target: { value: 'Rewritten.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved.');
    fireEvent.click(screen.getByRole('button', { name: 'Edit status' }));
    fireEvent.mouseDown(await screen.findByRole('option', { name: 'done' }));
    await waitFor(() => expect(e.state.status).toBe('done'));
    const commits = e.state.calls.filter(c => c.name === 'update-node' && c.args.dry_run === false && c.args.set_fields);
    expect(commits.at(-1)!.args.expected_version).toBe(6);
  });
});

describe('editorFields', () => {
  it('takes each kind\'s fields in order, the first kind winning a shared field, then the rest as text', () => {
    const other: Schema = { name: 'project', display_name: null, fields: [
      { name: 'status', type: 'string', required: false, default_value: null, ui: null },
      { name: 'owner', type: 'string', required: false, default_value: null, ui: null },
    ] };
    const fields = editorFields(['task', 'project'], new Map([['task', SCHEMA], ['project', other]]), ['zeta', 'status', 'alpha']);
    expect(fields.map(f => f.name)).toEqual(['status', 'due', 'owner', 'alpha', 'zeta']);
    expect(fields[0]!.type).toBe('enum');
    expect(fields[3]).toMatchObject({ name: 'alpha', type: 'string', required: false });
  });
});
