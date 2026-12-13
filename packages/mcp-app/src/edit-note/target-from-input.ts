/**
 * The note an edit-note call names, from the host-pushed call arguments: exactly one of node_id,
 * file_path or title, as the tool takes them. Null when none is usable.
 */
export interface EditNoteTarget {
  node_id?: string;
  file_path?: string;
  title?: string;
}

export function targetFromToolInput(args: Record<string, unknown>): EditNoteTarget | null {
  for (const key of ['node_id', 'file_path', 'title'] as const) {
    const value = args[key];
    if (typeof value === 'string' && value.trim() !== '') return { [key]: value };
  }
  return null;
}
