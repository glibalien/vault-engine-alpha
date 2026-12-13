/**
 * What changed after a build read it (#821). A build works from what it read when it started and
 * publishes that, whatever is edited meanwhile; the Engine lists the inputs that changed or went
 * away since (`inputs_changed_since_read` on a captured wiki-reconcile), and the next build picks
 * them up. A project wiki such an edit overtook lands as behind.
 */
export type ChangedInput = {
  readonly kind: 'node' | 'memory';
  readonly id: string;
  readonly label: string | null;
  readonly comparison: 'changed' | 'missing';
};

export type ChangedSinceRead = { readonly total: number; readonly items: readonly ChangedInput[] };

/** Notes named in a run's detail and journal line; the rest are counted. */
export const CHANGED_NOTES_NAMED = 3;

function listed(parts: readonly string[]): string {
  return parts.length <= 1 ? parts[0] ?? '' : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)!}`;
}

/** One plain clause for a run's detail and journal line, or null when nothing changed. */
export function changedSinceReadPhrase(changed: ChangedSinceRead | undefined): string | null {
  if (!changed || changed.total <= 0) return null;
  const notes = changed.items.filter(item => item.kind === 'node' && item.label !== null);
  const named = notes.slice(0, CHANGED_NOTES_NAMED).map(item => `"${item.label}"${item.comparison === 'missing' ? ' (deleted)' : ''}`);
  const memories = changed.items.filter(item => item.kind === 'memory').length;
  const rest = changed.total - named.length - memories;
  const parts = [
    ...named,
    ...(rest > 0 ? [named.length > 0 ? `${rest} more` : `${rest} ${rest === 1 ? 'note' : 'notes'}`] : []),
    ...(memories > 0 ? [memories === 1 ? 'a memory' : `${memories} memories`] : []),
  ];
  const them = changed.total === 1 ? 'it' : 'them';
  return `built from what it read when it started: ${listed(parts)} changed after it read ${them}, and the next build picks ${them} up`;
}
