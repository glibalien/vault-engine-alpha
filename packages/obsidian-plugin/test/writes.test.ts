// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

/**
 * The plugin's rule about the vault (root AGENTS.md, #564, #814 and #869): it writes task notes, and
 * the fields a schema defines on other notes, and from one module, `src/tasks/task-writer.ts`,
 * whose own tests hold it to that. One other module changes a note, through the editor it is open
 * in: `src/tasks/convert-line.ts` puts a link where a converted line was. Everything else goes
 * through Engine's tools. A new call to one of Obsidian's write methods
 * anywhere else fails here, so widening the rule is a decision someone makes, not a drift.
 */
const SRC = fileURLToPath(new URL('../src', import.meta.url));

/** Obsidian's ways of changing a file in the vault. */
const FILE_WRITES = /\b(?:processFrontMatter|createFolder|createBinary|modifyBinary|renameFile|trashFile|writeBinary|trashSystem|trashLocal)\s*\(|\bvault\s*\.\s*(?:create|modify|process|append|delete|trash|rename|copy)\s*\(|\badapter\s*\.\s*(?:write|append|remove|rename|mkdir|rmdir|copy)\s*\(/;
/** Obsidian's ways of changing the text of an open editor. */
const EDITOR_WRITES = /\b(?:replaceRange|replaceSelection|setLine)\s*\(|\beditor\s*\.\s*(?:setValue|transaction)\s*\(/;

const FILE_WRITERS = ['tasks/task-writer.ts'];
const EDITOR_WRITERS = ['tasks/convert-line.ts'];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? sources(path) : /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** The lines of code (comments left out) of each source file that match. */
function callers(pattern: RegExp): Record<string, string[]> {
  const found: Record<string, string[]> = {};
  for (const path of sources(SRC)) {
    const code = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter(line => !/^\s*\/\//.test(line));
    const hits = code.filter(line => pattern.test(line)).map(line => line.trim());
    if (hits.length > 0) found[relative(SRC, path)] = hits;
  }
  return found;
}

it('only the task writer changes files in the vault', () => {
  expect(Object.keys(callers(FILE_WRITES))).toEqual(FILE_WRITERS);
});

it('only "Convert line to task" changes the text of an open editor', () => {
  expect(Object.keys(callers(EDITOR_WRITES))).toEqual(EDITOR_WRITERS);
});

/**
 * The owner's line for where a change is written (#840): what reads the note writes the
 * note, what reads Engine writes through Engine. A board pane and a chat pane show Engine's data,
 * so the chips drawn in them must be the ones that write through Engine. Handing either pane the
 * plugin's own chips, which write the note, fails here.
 */
const ENGINE_PANES = ['boards/board-view.ts', 'chat/chat-view.ts'];

it('a pane that shows Engine\'s data draws chips that write through Engine', () => {
  for (const pane of ENGINE_PANES) {
    const code = readFileSync(join(SRC, pane), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter(line => !/^\s*\/\//.test(line)).join('\n');
    const given = [...code.matchAll(/\btaskChips\b[^,\n]*/g)].map(match => match[0]);
    expect(given.length, pane).toBeGreaterThan(0);
    for (const use of given) expect(use, pane).toMatch(/^taskChips\?\.throughEngine\($/);
    // Written with this pane's own connection, and by this pane's own Engine's names.
    expect(code, pane).toMatch(/taskChips\?\.throughEngine\(\s*engineNoteWriter\(conn\.call\),\s*\(\) => \{ const map = vaultMap\.current\(\);/);
  }
  // And nothing but those panes and the editor's side tools reaches for the chips at all: a new
  // pane has to choose its side on purpose.
  const users = sources(SRC).map(path => relative(SRC, path))
    .filter(path => /\btaskChips\b/.test(readFileSync(join(SRC, path), 'utf8')));
  expect(users.sort()).toEqual([...ENGINE_PANES, 'main.ts', 'related/related-panel-view.ts'].sort());
});
