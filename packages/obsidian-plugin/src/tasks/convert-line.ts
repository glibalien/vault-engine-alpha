import { TFile, type App, type Editor } from 'obsidian';
import type { VaultSettings } from '@vault/settings-registry';
import type { TaskSchema } from '../engine/task-schema.js';
import { inlineReferenceLinks, readTaskLine, referenceDefinitions, rewriteLinks, taskLineBody } from './line.js';
import type { TaskWriter } from './task-writer.js';

/**
 * "Convert line to task" (#814): make a task note from the cursor's line and leave a link to it
 * where the text was. With several lines selected, the first is the task and the others its body.
 */

export interface ConvertDeps {
  writer: TaskWriter;
  schema(): TaskSchema | null;
  vault(): { vault: VaultSettings; timeZone: string | null };
  notify(message: string): void;
  now?(): Date;
}

/** Editors with a conversion still being written: a second press of the hotkey makes no second task. */
const converting = new WeakSet<Editor>();

export async function convertLineToTask(app: App, editor: Editor, sourcePath: string, deps: ConvertDeps): Promise<void> {
  const unavailable = deps.writer.unavailable();
  const schema = deps.schema();
  if (unavailable !== null || schema === null) { deps.notify(unavailable ?? 'Task tools are not ready.'); return; }
  if (converting.has(editor)) return;

  const from = editor.getCursor('from');
  const to = editor.getCursor('to');
  // A selection that ends at the start of a line does not take that line.
  const last = to.line > from.line && to.ch === 0 ? to.line - 1 : to.line;
  const read = (): string[] => {
    const lines: string[] = [];
    for (let n = from.line; n <= last && n < editor.lineCount(); n++) lines.push(editor.getLine(n));
    return lines;
  };
  const lines = read();
  // A reference-style link in what moves would leave its definition behind in this note: it moves
  // written inline (#836). The lines as read stay for the check before the line is replaced.
  const definitions = referenceDefinitions(editor.getValue());
  // Whole, so a fenced block in the selection stays code (Codex, #865); nothing it writes adds a line.
  const moving = inlineReferenceLinks(lines.join('\n'), definitions).split('\n');
  const { vault } = deps.vault();
  const parsed = moving.length === 0 ? null : readTaskLine(moving[0]!, schema, vault);
  if (parsed === null) { deps.notify('Nothing on this line to make a task from.'); return; }

  // What moves into the task was written to be read from this note. A link there that would lead
  // somewhere else from the task's folder (a relative address, a heading of this note) is written
  // again for the task, the way Obsidian writes a link from there; every other link is left as typed.
  const body = taskLineBody(moving.slice(1), parsed.links, parsed.cutFrom);
  const source = app.vault.getAbstractFileByPath(sourcePath);
  const bodyAt = (taskPath: string): string => rewriteLinks(body, (link) => {
    const dest = link.path === ''
      ? (link.subpath !== '' && source instanceof TFile ? source : null)
      : app.metadataCache.getFirstLinkpathDest(link.path, sourcePath);
    if (dest === null) return null;                 // no such note here: nothing to keep pointing at
    if (link.path !== '' && app.metadataCache.getFirstLinkpathDest(link.path, taskPath) === dest) return null;
    // Obsidian writes a link to anything but a note as an embed; whether it is one stays as typed.
    const written = app.fileManager.generateMarkdownLink(dest, taskPath, link.subpath, link.alias ?? undefined).replace(/^!/, '');
    return `${link.embed ? '!' : ''}${written}`;
  });

  converting.add(editor);
  try {
    const created = await deps.writer.create({ title: parsed.title, fields: parsed.fields, body: bodyAt });
    if (created === null) return;
    // The note was made while the editor stayed live: put the link in only if the lines are as read.
    const now = read();
    if (now.length !== lines.length || now.some((line, i) => line !== lines[i])) {
      deps.notify(`Made “${created.file.basename}”. The line changed meanwhile, so it was left as it is.`);
      return;
    }
    const link = app.fileManager.generateMarkdownLink(created.file, sourcePath);
    const text = `${parsed.prefix}${link}${parsed.blockId === null ? '' : ` ^${parsed.blockId}`}`;
    editor.replaceRange(text, { line: from.line, ch: 0 }, { line: last, ch: lines[lines.length - 1]!.length });
    editor.setCursor({ line: from.line, ch: text.length });
  } finally {
    converting.delete(editor);
  }
}
