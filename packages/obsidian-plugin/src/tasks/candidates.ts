import type { App, TFile } from 'obsidian';
import { isOpenTask, isTask, type ViewVocabulary } from '@vault/viz-ui';
import { noteTypes } from '../engine/type-key.js';

/**
 * The notes the task dialog offers for a link field (#814), from what Obsidian has read: no
 * Engine call, so the picker works offline and answers as the user types.
 */

export interface NoteCandidate {
  /** The link as it is written into the field: `[[Note]]`, with a folder when the name is shared. */
  link: string;
  /** The note's name. */
  label: string;
  /** Its folder, to tell namesakes apart; empty at the vault's root. */
  folder: string;
}

/** How many notes a picker lists at once. */
export const MAX_CANDIDATES = 12;

export interface CandidateDeps {
  typeKey(): string;
  vocabulary(): ViewVocabulary;
}

/**
 * Notes whose name holds `text` (any note when it is empty), for a field that links to notes of
 * the `target` kind: notes of that kind first, then any other note, so a task can be filed under
 * a project or under another task. For a field that links to tasks, tasks still to do come before
 * done ones. Within a rank, a name that starts with the text comes first, then by name, and
 * namesakes by folder.
 */
export function linkCandidates(app: App, deps: CandidateDeps, target: string | null, text: string): NoteCandidate[] {
  const needle = text.trim().toLowerCase();
  const typeKey = deps.typeKey();
  const v = deps.vocabulary();
  const ranked: Array<{ file: TFile; rank: number; starts: boolean }> = [];
  for (const file of app.vault.getMarkdownFiles()) {
    const name = file.basename.toLowerCase();
    if (needle !== '' && !name.includes(needle)) continue;
    const frontmatter = (app.metadataCache.getFileCache(file)?.frontmatter ?? {}) as Record<string, unknown>;
    const facts = { types: noteTypes(frontmatter[typeKey]), fields: frontmatter };
    const ofTarget = target !== null && facts.types.includes(target);
    // With nothing typed, only notes of the kind the field is for: every note would be noise.
    if (needle === '' && target !== null && !ofTarget) continue;
    const done = isTask(facts, v) && !isOpenTask(facts, v);
    ranked.push({ file, rank: (ofTarget ? 0 : 2) + (done ? 1 : 0), starts: needle !== '' && name.startsWith(needle) });
  }
  ranked.sort((a, b) => a.rank - b.rank || Number(b.starts) - Number(a.starts)
    || a.file.basename.localeCompare(b.file.basename) || a.file.path.localeCompare(b.file.path));
  return ranked.slice(0, MAX_CANDIDATES).map(({ file }) => ({
    link: `[[${app.metadataCache.fileToLinktext(file, '', true)}]]`,
    label: file.basename,
    folder: file.parent?.path === '/' ? '' : file.parent?.path ?? '',
  }));
}
