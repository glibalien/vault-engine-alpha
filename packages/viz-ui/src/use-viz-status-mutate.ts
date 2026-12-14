import { useEffect, useRef, useState } from 'react';
import type { Client } from '@vault/query-core';
import { useVizClient } from './viz-client-context.js';
import type { VizRow } from './viz-spec.js';

/** A row's fields with `changes` applied: a null removes the field, as update-node reads it. */
function withFields(fields: Record<string, unknown>, changes: Record<string, unknown>): Record<string, unknown> {
  const next = { ...fields };
  for (const [name, value] of Object.entries(changes)) {
    if (value === null || value === undefined) delete next[name];
    else next[name] = value;
  }
  return next;
}

/** A field's value in a get-node answer, which gives each as `{ value, type, source }`. */
function fieldValue(fields: Record<string, unknown>, name: string): unknown {
  const detail = fields[name];
  return detail !== null && typeof detail === 'object' && !Array.isArray(detail) && 'value' in detail
    ? (detail as { value: unknown }).value
    : detail;
}

/** Two field values that read the same; a missing field and an empty one are one thing here. */
function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** How many times a write refused as stale is tried again on the note as it is now. */
const STALE_RETRIES = 2;

/** Shown when the field the user changed was itself changed elsewhere since the rows were read. */
export const ROW_CHANGED_ELSEWHERE = 'it was changed somewhere else since this list was read. The list now shows it as it is.';

export interface StatusMutateAPI {
  rows: VizRow[];
  setStatus(rowId: string, field: string, value: string): void;
  error: string | null;
}

export function useVizStatusMutate(inputRows: VizRow[], onRefresh?: () => void): StatusMutateAPI {
  // Defensive client read: throws if no provider (D7 graceful degradation).
  // The try wraps only the context read — hooks rule is satisfied because the
  // context.useContext call is unconditional; the try/catch just handles the
  // no-provider throw.
  let client: Client | null;
  try {
    client = useVizClient();
  } catch {
    client = null;
  }
  const [rows, setRows] = useState<VizRow[]>(inputRows);
  const [error, setError] = useState<string | null>(null);

  // Resync when the upstream rows change identity (a refetch).
  const seenRef = useRef(inputRows);
  useEffect(() => {
    if (seenRef.current !== inputRows) {
      seenRef.current = inputRows;
      setRows(inputRows);
    }
  }, [inputRows]);

  const setStatus = (rowId: string, field: string, value: string): void => {
    if (!client) return;

    // Capture snapshot of current rows for the closure — we need the pre-optimistic state.
    // Read the row from the latest rows state via a functional setter trick, but since
    // we need the row synchronously for the optimistic update, we read from the current
    // rows state (captured in the closure). This works because setStatus is re-created
    // each render, so rows here is the latest render's rows.
    const row = rows.find((r) => r.id === rowId);
    if (!row) return;

    const prev = row.fields[field];
    if (prev === value) return;

    // One field, the one the user changed. A task's completed day follows its status in Engine
    // (#841), which writes it with the status; the refetch below brings it back.
    const changes: Record<string, unknown> = { [field]: value };
    const before: Record<string, unknown> = Object.fromEntries(Object.keys(changes).map((name) => [name, row.fields[name]]));

    setError(null);
    // Optimistic update — synchronous, immediate.
    setRows((rs) => rs.map((r) => (r.id === rowId ? { ...r, fields: withFields(r.fields, changes) } : r)));

    void (async () => {
      try {
        let version = row.version;
        if (version === undefined) {
          const g = await client!.getNode({ node_id: rowId });
          // get-node returns the node FLAT in data (not data.node).
          version = g.ok ? (g.data as { version?: number })?.version : undefined;
        }
        const send = (expected: number | undefined) => client!.updateNode({
          node_id: rowId,
          set_fields: changes,
          expected_version: expected,
        });
        let env = await send(version);
        // A row can be older than its note: any edit made elsewhere since the rows were read,
        // a line typed in the editor for one, moves the note's version, and the write comes
        // back stale. (The client has already waited out a save the Engine had not read, #852.)
        // The user changed one field, so what must still hold is that field being what the row
        // showed. Read the note again; if it is, write against the version just read.
        for (let again = 0; again < STALE_RETRIES && !env.ok && env.error.code === 'STALE_NODE'; again++) {
          const read = await client!.getNode({ node_id: rowId, include_embeds: false });
          if (!read.ok) break;
          if (!sameValue(fieldValue(read.data.fields ?? {}, field), prev)) {
            // The row showed a value the note no longer holds: the user did not choose this
            // change against what is there now. Leave the note, and show it as it is.
            onRefresh?.();
            throw new Error(ROW_CHANGED_ELSEWHERE);
          }
          env = await send(read.data.version);
        }
        if (!env.ok) throw new Error(env.error?.message ?? 'update failed');
        onRefresh?.();
      } catch (e) {
        // Revert the optimistic update on failure.
        setRows((rs) => rs.map((r) => (r.id === rowId ? { ...r, fields: withFields(r.fields, before) } : r)));
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
  };

  return { rows, setStatus, error };
}
