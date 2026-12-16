import React, { useCallback, useEffect, useState } from 'react';
import { VaultMarkdown, wikilinkParts } from '@vault/chat-ui/markdown';
import { useVizClient } from './viz-client-context.js';
import type { NodeCardSpec } from './board-card-spec.js';
import type { PreviewRef } from './preview-ref.js';
import { Icon } from './icon.js';
import { snippetMarkdown } from './note-snippet.js';
import { TaskChip, TaskChipLinks, useChipsForEveryType } from './TaskChip.js';

export { BODY_SNIPPET_BLOCKS, BODY_SNIPPET_ITEMS } from './note-snippet.js';

interface NodePayload {
  id: string; title: string; types?: string[];
  fields?: Record<string, { value: unknown }>;
  body?: string;
}

/** Field value → display text; objects are skipped (return null). Arrays of scalars join with ' · '. */
function fieldText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value) && value.every((v) => typeof v === 'string' || typeof v === 'number')) return value.join(' · ');
  return null;
}

const FIELD_LINK = /\[\[([^\]\n]+)\]\]/g;

/** A field's text with its [[wikilinks]] as preview links, as the body's are (#637: they showed raw).
 *  They are chips when links to notes of every type are (#869), and plain links otherwise. */
function FieldValue({ text, onOpenPreview }: { text: string; onOpenPreview?: (ref: PreviewRef) => void }): React.ReactElement {
  const chips = useChipsForEveryType();
  const parts: React.ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(FIELD_LINK)) {
    const at = m.index ?? 0;
    if (at > last) parts.push(text.slice(last, at));
    const { target, text: shown } = wikilinkParts(m[1] ?? '');
    if (target && onOpenPreview) {
      const open = () => onOpenPreview({ title: target });
      const link = <button key={at} type="button" className="viz-ref" onClick={open}>{shown}</button>;
      parts.push(chips ? <TaskChip key={at} link={target} label={shown} onOpen={open} fallback={link} /> : link);
    } else parts.push(shown);
    last = at + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

/** The One note view (a pinned note on a board): its types, fields and body as rendered Markdown, the
 *  body collapsed to its first blocks until expanded (#637). Read-only; it fetches on mount. */
export function NodeCard({ spec, onOpenPreview, onSpecChange, actions }: {
  /** Host buttons placed in the card head before refresh (e.g. the board composer's sparkles). */
  actions?: React.ReactNode;
  spec: NodeCardSpec;
  onOpenPreview?: (ref: PreviewRef) => void;
  onSpecChange?: (next: NodeCardSpec) => void;
}): React.ReactElement {
  const client = useVizClient();
  const [node, setNode] = useState<NodePayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(spec.expanded === true);

  const load = useCallback(async () => {
    try {
      const envl = await client.getNode({ node_id: spec.node_id, include_embeds: false });
      if (!envl.ok) { setError(`"${spec.title}" could not be loaded — ${envl.error.message}`); return; }
      if (!envl.data) { setError(`"${spec.title}" could not be loaded — not found`); return; }
      setError(null);
      setNode(envl.data as unknown as NodePayload);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [client, spec.node_id, spec.title]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    setExpanded(spec.expanded === true);
  }, [spec.expanded]);
  const body = node?.body ?? '';
  const snippet = snippetMarkdown(body);
  const shown = expanded ? body : snippet.text;

  const fields = Object.entries(node?.fields ?? {})
    .map(([name, f]) => [name, fieldText(f.value)] as const)
    .filter((e): e is readonly [string, string] => e[1] !== null);
  const toggle = (): void => { setExpanded(!expanded); onSpecChange?.({ ...spec, expanded: !expanded }); };

  return (
    <div className="vz-nodecard">
      <div className="vz-card-head">
        {onOpenPreview ? (
          <button type="button" className="vz-card-title vz-nodecard-title" onClick={() => onOpenPreview({ nodeId: spec.node_id })}>
            {node?.title ?? spec.title}
          </button>
        ) : (
          <span className="vz-card-title vz-nodecard-title">{node?.title ?? spec.title}</span>
        )}
        {actions}
        <button type="button" aria-label="Refresh" title="Refresh" className="vz-card-refresh viz-iconbtn" onClick={() => void load()}>
          <Icon name="b-refresh" />
        </button>
      </div>
      {error && <div className="vz-card-error" role="alert">{error}</div>}
      {!error && node && (
        <>
          {(node.types ?? []).length > 0 && (
            <div className="vz-nodecard-chips">{(node.types ?? []).map((t) => <span key={t} className="cell-enum vz-nodecard-chip">{t}</span>)}</div>
          )}
          {fields.length > 0 && (
            <dl className="vz-nodecard-fields">
              {fields.map(([name, text]) => (
                <div key={name} className="vz-nodecard-field">
                  <dt>{name}</dt>
                  <dd><FieldValue text={text} {...(onOpenPreview ? { onOpenPreview } : {})} /></dd>
                </div>
              ))}
            </dl>
          )}
          {body.trim() !== '' && (
            <div className={`vz-nodecard-body${expanded ? ' expanded' : ''}`}>
              <TaskChipLinks><VaultMarkdown className="vz-md" text={shown} {...(onOpenPreview ? { onOpenPreview } : {})} /></TaskChipLinks>
              {(snippet.cut || expanded) && (
                <button type="button" className="vz-nodecard-expand viz-iconbtn" aria-expanded={expanded}
                  aria-label={expanded ? 'Collapse' : 'Expand'} title={expanded ? 'Show less' : 'Show the whole note'} onClick={toggle}>
                  <Icon name="b-chevron-down" />
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
