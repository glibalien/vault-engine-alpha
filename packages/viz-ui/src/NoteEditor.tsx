import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { VaultMarkdown } from '@vault/chat-ui/markdown';
import { isReferenceField, isReferenceListField, widgetForField } from '@vault/query-core';
import type { CurrentNode, Schema, SchemaField, UpdateCommitData } from '@vault/query-core';
import { useVizClient } from './viz-client-context.js';
import { useVizCellEdit, type CommitReceipt } from './use-viz-cell-edit.js';
import { cellEditorFor, ReferenceListCellEditor } from './cell-editors/index.js';
import { CellErrorMsg, PromotePill, StaleReloadBar } from './CellConfirm.js';
import { RefValue } from './RefValue.js';
import { Icon } from './icon.js';
import { fieldIcon, StatusPill } from './VizTable.js';
import { isStatus } from './viz-state.js';
import { useStatusScale } from './viz-client-context.js';
import type { VizRow } from './viz-spec.js';
import type { PreviewRef } from './preview-ref.js';

/**
 * One note, editable in place (#802): the editor an MCP App host shows for the Engine's `edit-note`
 * tool, built from the pieces boards already use, not a third editor.
 *
 * - **Fields** are edited with a board cell's editors and rules (`useVizCellEdit`: a dry run, the
 *   decision, then the commit with the version read; a surprising coercion asks first; a stale note
 *   offers a reload). The fields are those the note's kinds claim, in their schemas' order (a field two
 *   kinds claim takes the first kind's definition), then any other field the note holds, as text. They
 *   are drawn afresh for each version read (`NoteFields` keyed by version), so the hook's overlay of
 *   committed values and versions never outlives a reload (Codex, #823).
 * - **The body** is Markdown in a text box, with a preview. Saving sends the version and content hash
 *   read, so a change made elsewhere meanwhile is refused and said. A reload that finds the body
 *   changed under unsaved text says so too, and keeps the save blocked until the latest is reloaded:
 *   the save guards follow the latest read, so taking them silently would let the draft overwrite the
 *   other change (Codex, #823). The text typed is kept to copy, never lost.
 * - **Undo** puts back the last saved change through `undo-operations`, with the operation id the write
 *   returned; an undo the Engine refuses (the note changed since) says so and keeps the button.
 * - **Always fresh:** it reads the note itself and reads it again after every change. A failed call
 *   (a dropped connection) is said and leaves everything usable.
 * - **The card look:** it is drawn as a query-nodes card (`.viz`): the title row with the note's kinds,
 *   a Bases toolbar (Edit · Preview … Save), then the properties as Bases property rows (each field's
 *   type glyph, a status as the table's pill) and the body flush beneath them.
 */
export interface NoteEditorTarget {
  node_id?: string;
  file_path?: string;
  title?: string;
}

const CONFLICT_CODES = new Set(['STALE_NODE', 'CONTENT_HASH_MISMATCH']);

/** get-node's field details as plain values: `{ value, type, source }` → `value`. */
function plainFields(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).map(([name, detail]) => [
    name,
    detail !== null && typeof detail === 'object' && 'value' in (detail as object) ? (detail as { value: unknown }).value : detail,
  ]));
}

/** The fields the note's kinds claim, first kind first, then every other field it holds as text. */
export function editorFields(types: readonly string[], schemas: ReadonlyMap<string, Schema>, held: readonly string[]): SchemaField[] {
  const out: SchemaField[] = [];
  const seen = new Set<string>();
  for (const type of types) {
    for (const field of schemas.get(type)?.fields ?? []) {
      if (seen.has(field.name)) continue;
      seen.add(field.name);
      out.push(field);
    }
  }
  for (const name of [...held].sort()) {
    if (seen.has(name)) continue;
    seen.add(name);
    out.push({ name, type: 'string', required: false, default_value: null, ui: null });
  }
  return out;
}

const fieldText = (value: unknown): string =>
  value === null || value === undefined ? '' : Array.isArray(value) ? value.join(', ') : String(value);

const failure = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The field rows of one version of the note; remounted for every version read (see above). */
function NoteFields({ node, fields, values, onCommitted, onReload, onOpenPreview }: {
  node: CurrentNode;
  fields: readonly SchemaField[];
  values: Record<string, unknown>;
  onCommitted: (receipt?: CommitReceipt) => void;
  onReload: () => void;
  onOpenPreview?: (ref: PreviewRef) => void;
}) {
  const client = useVizClient();
  const scale = useStatusScale();
  const cellEdit = useVizCellEdit(client, onCommitted);
  const row: VizRow = { id: node.id, title: node.title ?? '', file_path: node.file_path, types: node.types, fields: values, version: node.version };

  const fieldRow = (field: SchemaField): React.ReactNode => {
    const name = field.name;
    const raw = cellEdit.cellValue(row, name);
    const editing = cellEdit.editing?.id === node.id && cellEdit.editing?.field === name;
    const pending = cellEdit.pending?.id === node.id && cellEdit.pending?.field === name;
    const error = cellEdit.cellError?.id === node.id && cellEdit.cellError?.field === name ? cellEdit.cellError : null;
    let content: React.ReactNode;
    if (editing && isReferenceListField(field) && cellEdit.editReferenceMember) {
      content = (
        <ReferenceListCellEditor
          values={Array.isArray(raw) ? raw.map(String) : raw ? [String(raw)] : []}
          field={field}
          busy={cellEdit.busy}
          onAdd={candidate => void cellEdit.editReferenceMember!(row, name, { action: 'add', nodeId: candidate.id })}
          onRemove={storedValue => void cellEdit.editReferenceMember!(row, name, { action: 'remove', storedValue })}
          onClose={() => cellEdit.cancelEdit()}
        />
      );
    } else if (editing) {
      const Editor = cellEditorFor(widgetForField(field));
      content = (
        <Editor
          initial={raw}
          field={field}
          onSubmit={(value, meta) => void cellEdit.submitEdit(row, name, value, meta)}
          onCancel={() => cellEdit.cancelEdit()}
        />
      );
    } else if (pending && cellEdit.pending) {
      content = <PromotePill pending={cellEdit.pending} onConfirm={() => void cellEdit.confirmPending()} onCancel={() => cellEdit.cancelEdit()} />;
    } else {
      const text = fieldText(raw);
      content = (
        <button type="button" className="vz-note-editor-value" onClick={() => cellEdit.beginEdit(node.id, name)} aria-label={`Edit ${field.label ?? name}`}>
          {isReferenceField(field) || isReferenceListField(field)
            ? <RefValue raw={raw} isRef onOpenPreview={onOpenPreview} className="" />
            : isStatus(text, scale) ? <StatusPill value={text} />
            : text || <span className="vz-note-editor-muted">Empty</span>}
        </button>
      );
    }
    return (
      <div key={name} className={`vz-note-editor-field${cellEdit.isFlashing(node.id, name) ? ' is-saved' : ''}`}>
        <dt>
          <Icon name={fieldIcon(field)} className="vz-note-editor-icon" />
          <span className="vz-note-editor-key">{field.label ?? name}{field.required ? <span className="vz-note-editor-req"> *</span> : ''}</span>
        </dt>
        <dd>
          {content}
          {error && <CellErrorMsg error={error} />}
        </dd>
      </div>
    );
  };

  return (
    <>
      {cellEdit.isStale(node.id) && <StaleReloadBar onReload={onReload} />}
      {fields.length > 0 && <dl className="vz-note-editor-fields">{fields.map(fieldRow)}</dl>}
    </>
  );
}

export function NoteEditor({ target, onOpenPreview }: { target: NoteEditorTarget; onOpenPreview?: (ref: PreviewRef) => void }) {
  const client = useVizClient();
  const [node, setNode] = useState<CurrentNode | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [schemas, setSchemas] = useState<Map<string, Schema>>(new Map());
  const [draft, setDraft] = useState('');
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [kept, setKept] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ id: string; what: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const targetKey = JSON.stringify(target);
  /** The body as last read, which the draft follows while it holds no unsaved text. */
  const baseBody = useRef<string | null>(null);
  /** The draft as typed, readable outside a render (a reload compares against it). */
  const draftRef = useRef('');
  const nodeId = node?.id;

  const typeDraft = (text: string): void => {
    draftRef.current = text;
    setDraft(text);
  };

  /**
   * Read the note again. Whether the draft follows the body read is decided when the read lands, never
   * from what the draft was when it was asked for: the text box stays editable, and a slow host can
   * answer after the user has typed (Codex, #823). `takeLatest` (after a conflict) replaces the draft with
   * the latest body, keeping the draft as it stands then to copy.
   */
  const load = useCallback(async (options: { takeLatest?: boolean } = {}): Promise<CurrentNode | null> => {
    const args = nodeId ? { node_id: nodeId } : target.node_id ? { node_id: target.node_id }
      : target.file_path ? { file_path: target.file_path } : { title: target.title ?? '' };
    let env;
    try {
      env = await client.getNode({ ...args, include_embeds: false } as Parameters<typeof client.getNode>[0]);
    } catch (err) {
      if (nodeId) setError(`The note couldn't be read again: ${failure(err)}`);
      else setLoadError(failure(err));
      return null;
    }
    if (!env.ok) {
      if (nodeId) setError(env.error.message);
      else setLoadError(env.error.message);
      return null;
    }
    const body = env.data.body ?? '';
    const before = baseBody.current;
    const dirty = before !== null && draftRef.current !== before;
    if (options.takeLatest) {
      if (draftRef.current !== body) setKept(draftRef.current);
      draftRef.current = body;
      setDraft(body);
      setConflict(false);
    } else if (dirty && body !== before && body !== draftRef.current) {
      // The body changed elsewhere under unsaved text: the save guards below now describe that change,
      // so saving would overwrite it. Keep the draft and stop the save until the latest is reloaded.
      setConflict(true);
    } else if (!dirty) {
      draftRef.current = body;
      setDraft(body);
    }
    baseBody.current = body;
    setLoadError(null);
    setNode(env.data);
    return env.data;
    // The target is read through its key; the note's id never changes once found.
  }, [client, targetKey, nodeId]);

  useEffect(() => { void load(); }, [load]);

  const typesKey = node?.types.join('\n') ?? '';
  useEffect(() => {
    if (!node) return;
    let live = true;
    void Promise.all(node.types.map(async type => [type, await client.describeSchema(type)] as const))
      .then(results => {
        if (live) setSchemas(new Map(results.flatMap(([type, env]) => (env.ok ? [[type, env.data] as const] : []))));
      })
      .catch(() => { /* fields still show, as text, without their schemas */ });
    return () => { live = false; };
    // Read again when the note's kinds change, not on every reload.
  }, [client, typesKey]);

  const onCommitted = useCallback((receipt?: CommitReceipt) => {
    // The latest saved change is the one Undo names; a change with no undo id clears it.
    setUndo(receipt?.operation_id ? { id: receipt.operation_id, what: 'the field change' } : null);
    setNotice(null);
    void load();
  }, [load]);

  const values = useMemo(() => (node ? plainFields(node.fields) : {}), [node]);
  const fields = useMemo(
    () => (node ? editorFields(node.types, schemas, Object.keys(values)) : []),
    [node, schemas, values],
  );

  if (loadError) return <div className="viz viz--card vz-note-editor"><div className="viz-error" role="alert">{loadError}</div></div>;
  if (!node) return <div className="viz viz--card vz-note-editor"><div className="viz-loading">Loading note…</div></div>;

  const dirty = draft !== (baseBody.current ?? '');

  const saveBody = async (): Promise<void> => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const hash = node.metadata?.content_hash ?? undefined;
      const env = await client.updateNode({
        node_id: node.id, set_body: draft, expected_version: node.version,
        ...(hash ? { expected_content_hash: hash } : {}), dry_run: false,
      });
      if (!env.ok) {
        if (CONFLICT_CODES.has(env.error.code)) setConflict(true);
        else setError(env.error.message);
        return;
      }
      const data = env.data as UpdateCommitData;
      // The text sent is the note's body now: text typed while the save ran stays unsaved, not a conflict.
      baseBody.current = draft;
      setUndo(data.operation_id ? { id: data.operation_id, what: 'the body change' } : null);
      setNotice('Saved.');
      await load();
    } catch (err) {
      setError(`Not saved: ${failure(err)}. Your text is still here; try again.`);
    } finally {
      setSaving(false);
    }
  };

  const reloadAfterConflict = async (): Promise<void> => {
    await load({ takeLatest: true });
  };

  const undoLast = async (): Promise<void> => {
    if (!undo || !client.undoOperations) return;
    setError(null);
    setNotice(null);
    try {
      const env = await client.undoOperations({ operation_ids: [undo.id], dry_run: false });
      if (!env.ok) {
        setError(`Not undone: ${env.error.message}`);
        return;
      }
      const result = env.data as { total_undone?: number; total_conflicts?: number };
      if ((result.total_conflicts ?? 0) > 0 || (result.total_undone ?? 0) === 0) {
        // The Engine skips a node changed since the operation unless told what to do: nothing was undone.
        setError(`Not undone: the note changed after ${undo.what}, so it was left as it is.`);
        return;
      }
      setUndo(null);
      setNotice(`Undid ${undo.what}.`);
      await load();
    } catch (err) {
      setError(`Not undone: ${failure(err)}`);
    }
  };

  return (
    <div className="viz viz--card vz-note-editor">
      <div className="viz-head">
        <span className="vt">
          <span className="q">{node.title ?? node.file_path}</span>
          {node.types.length > 0 && <span className="vsub">{node.types.join(' + ')}</span>}
        </span>
        <span className="vactions">
          {notice
            ? <span className="viz-live" role="status"><span className="viz-live-dot" />{notice}</span>
            : dirty && <span className="viz-live"><span className="viz-live-dot is-unsaved" />Unsaved</span>}
          {undo && client.undoOperations && (
            <button type="button" className="viz-btn" onClick={() => void undoLast()}><Icon name="b-undo" />Undo {undo.what}</button>
          )}
        </span>
      </div>
      <div className="viz-toolbar" role="toolbar" aria-label="Note options">
        <button type="button" className={`viz-tb-btn${preview ? '' : ' on'}`} aria-pressed={!preview} onClick={() => setPreview(false)}>
          <Icon name="b-pencil" /><span className="viz-tb-label">Edit</span>
        </button>
        <button type="button" className={`viz-tb-btn${preview ? ' on' : ''}`} aria-pressed={preview} onClick={() => setPreview(true)}>
          <Icon name="b-eye" /><span className="viz-tb-label">Preview</span>
        </button>
        <span className="viz-tb-spacer" />
        <button type="button" className="vz-note-editor-save" disabled={!dirty || saving || conflict} onClick={() => void saveBody()}>
          {saving && <span className="viz-spin" aria-hidden="true" />}
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
      {error && <div className="vz-note-editor-strip" role="alert">{error}</div>}
      <div className="viz-main">
        <NoteFields
          key={`${node.id}@${node.version}`}
          node={node}
          fields={fields}
          values={values}
          onCommitted={onCommitted}
          onReload={() => void load()}
          onOpenPreview={onOpenPreview}
        />
        <section className="vz-note-editor-body">
          {conflict && (
            <div className="vz-note-editor-strip" role="alert">
              <span>This note's text changed since you started editing it, so yours can't be saved over it.</span>
              <button type="button" onClick={() => void reloadAfterConflict()}>Reload the latest</button>
              <span className="vz-note-editor-muted">Your text is kept below to copy back in.</span>
            </div>
          )}
          {preview
            ? <div className="vz-md vz-note-editor-preview">{draft.trim() ? <VaultMarkdown text={draft} onOpenPreview={onOpenPreview} /> : <span className="vz-note-editor-muted">Nothing written yet</span>}</div>
            : <textarea className="vz-note-editor-text" aria-label="Note body" placeholder="Start writing…" value={draft} onChange={e => { typeDraft(e.target.value); setNotice(null); }} />}
          {kept !== null && (
            <div className="vz-note-editor-kept">
              <div className="vz-note-editor-kept-bar">
                <span>Your unsaved text</span>
                <span className="viz-tb-spacer" />
                <button type="button" className="viz-tb-btn" onClick={() => setKept(null)}>Dismiss</button>
              </div>
              <pre>{kept}</pre>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
