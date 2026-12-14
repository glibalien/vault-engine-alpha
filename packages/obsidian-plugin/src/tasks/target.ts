import type { App, Editor, TFile } from 'obsidian';
import { isTask } from '@vault/viz-ui';
import type { ObsidianTaskChips } from '../chips/task-chips.js';
import { noteLinks } from '../chips/note-links.js';

/**
 * The task a command is about (#814): the task whose link the cursor is in, else the note being
 * edited when it is a task itself. Null when neither is a task.
 */
export function taskTarget(app: App, chips: ObsidianTaskChips, editor: Editor | null, activeFile: TFile | null): TFile | null {
  const sourcePath = activeFile?.path ?? '';
  const vocabulary = chips.vocabulary();
  if (editor !== null) {
    const cursor = editor.getCursor();
    const line = editor.getLine(cursor.line);
    const link = noteLinks(line, 0).find(l => cursor.ch >= l.from && cursor.ch <= l.to);
    if (link) {
      const file = chips.resolve(link.target, sourcePath);
      const facts = file ? chips.facts(link.target, sourcePath) : null;
      if (file && facts && isTask(facts, vocabulary)) return file;
    }
  }
  if (activeFile === null) return null;
  return app.vault.getAbstractFileByPath(activeFile.path) !== null && isTask(chips.factsOf(activeFile), vocabulary) ? activeFile : null;
}
