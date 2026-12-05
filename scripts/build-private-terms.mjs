#!/usr/bin/env node
// Writes vault-terms.json into the private terms directory from a vault's notes, so the
// repository-safety check can tell when a real note title, alias or name is in a tracked
// file. See private-terms.mjs for the directory and what matches.
//
//   node scripts/build-private-terms.mjs <vault-dir> [--out <dir>] [--type-key types]
//                                        [--person-types person] [--company-types company]
//                                        [--project-types project] [--settings-dir Settings]
//
// It reads each Markdown file's name and four frontmatter keys, nothing else: `aliases`,
// `alias`, `vault_engine_projection`, and the key that holds a note's kinds. That key is
// `--type-key`, else the Engine's `VAULT_TYPE_KEY`, else `types`. It prints counts only.
// Folders whose names start with a dot are skipped.
//
// Two kinds of name are left out, because they are the product's vocabulary rather than the
// vault's: the suite's own notes (the settings folder, and notes the Engine marks as its own),
// and a one-word title or alias of a note that is not a person, company or project ("Tasks",
// "Overview"). The kind options take the vault map's names for those kinds; an empty
// `--settings-dir` leaves the settings folder in. Wiki pages stay: their titles come from the
// vault's content.

import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTerms, privateTermsDir } from './private-terms.mjs';

/** One YAML scalar as text, without its quotes or a trailing comment. */
function scalar(raw) {
  const value = raw.trim();
  const double = value.match(/^"((?:[^"\\]|\\.)*)"/);
  if (double) return double[1].replace(/\\(["\\])/g, '$1').trim();
  const single = value.match(/^'((?:[^']|'')*)'/);
  if (single) return single[1].replace(/''/g, "'").trim();
  const plain = value.replace(/(^|\s)#.*$/, '').trim();
  return /^(?:null|~)$/i.test(plain) ? '' : plain;
}

/**
 * The items of a flow list (`[a, "b, c", [[d]]]`), or null while its brackets are still
 * open. A comma or a `#` inside quotes is part of the item; a nested list comes back as
 * its text, brackets included.
 */
function flowItems(text) {
  const items = [];
  let depth = 0;
  let quote = null;
  let item = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote !== null) {
      item += ch;
      if (quote === '"' && ch === '\\') item += text[++i] ?? '';
      else if (ch === quote && quote === "'" && text[i + 1] === "'") item += text[++i];
      else if (ch === quote) quote = null;
    } else if ((ch === '"' || ch === "'") && item.trim() === '') {
      quote = ch;
      item += ch;
    } else if (ch === '[') {
      if (++depth > 1) item += ch;
    } else if (ch === ']') {
      if (--depth === 0) return [...items, item].map(scalar).filter(Boolean);
      item += ch;
    } else if (ch === ',' && depth === 1) {
      items.push(item);
      item = '';
    } else if (ch === '#' && /\s/.test(text[i - 1] ?? ' ')) {
      const lineEnd = text.indexOf('\n', i);
      if (lineEnd === -1) break;
      i = lineEnd;
    } else {
      item += ch;
    }
  }
  return null;
}

/**
 * The values of one top-level frontmatter key written as a scalar, a flow list (on one
 * line or several) or a block list. Quotes and YAML comments are read as YAML reads them.
 * It does not read a block scalar (`|`, `>`), an anchor or a nested mapping.
 */
export function frontmatterList(markdown, key) {
  const text = markdown.replace(/^\uFEFF/, '');
  if (!/^---[ \t]*\r?\n/.test(text)) return [];
  const end = text.search(/\r?\n---[ \t]*(?:\r?\n|$)/);
  const lines = (end === -1 ? text : text.slice(0, end)).split(/\r?\n/).slice(1);
  const start = lines.findIndex((line) => line.startsWith(`${key}:`));
  if (start === -1) return [];
  const rest = lines[start].slice(key.length + 1).trim();
  if (rest.startsWith('[')) {
    let flow = rest;
    for (let next = start + 1; ; next++) {
      const items = flowItems(flow);
      if (items !== null) return items;
      if (next >= lines.length) return [];
      flow += `\n${lines[next]}`;
    }
  }
  const inline = scalar(rest);
  if (inline !== '') return [inline];
  const values = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    const item = line.match(/^\s*-(?:\s+(.*))?$/);
    if (!item) break;
    values.push(scalar(item[1] ?? ''));
  }
  return values.filter(Boolean);
}

/**
 * The kind a `types` value names. The Engine also reads a kind written as a link
 * (`"[[person]]"`, `[[person]]`, `[[person|Person]]`), so the brackets and any alias go.
 */
export function typeName(value) {
  return value.replace(/^\[+|\]+$/g, '').split('|')[0].split('#')[0].trim();
}

function* markdownFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* markdownFiles(path);
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) yield path;
  }
}

/**
 * Reads `{ path, suite, title, aliases, types }` for every note under a vault folder.
 * `typeKey` is the frontmatter key that holds a note's kinds; other names are read from
 * `aliases` and `alias`, as the Engine reads them.
 *
 * `suite` marks the notes the suite keeps about itself: a note in the settings folder
 * (`settingsDir`, '' for none) and a note the Engine marks as its own (a
 * `vault_engine_projection` field: the memory note, the Curator Journal). Their names are the
 * product's vocabulary ("Wiki", "Models", each model's name). Wiki pages are not marked,
 * although the Engine's `userNotesWhere` also sets them apart: a sub-page or topic page is
 * titled from the vault's content, and leaving them out took one generic phrase from the
 * findings on a real vault (2026-11).
 */
export function readVaultNotes(vaultDir, { typeKey = 'types', settingsDir = 'Settings' } = {}) {
  const notes = [];
  for (const file of markdownFiles(vaultDir)) {
    let head = '';
    try {
      head = readFileSync(file, 'utf8').slice(0, 16_384);
    } catch {
      continue;
    }
    const path = relative(vaultDir, file).split(sep).join('/');
    const types = frontmatterList(head, typeKey).map(typeName).filter(Boolean);
    const suite = (settingsDir !== '' && path.startsWith(`${settingsDir}/`))
      || frontmatterList(head, 'vault_engine_projection').length > 0;
    notes.push({
      path,
      suite,
      title: basename(file).replace(/\.md$/i, ''),
      aliases: [...frontmatterList(head, 'aliases'), ...frontmatterList(head, 'alias')],
      types,
    });
  }
  return notes;
}

function main(argv) {
  const args = [...argv];
  const option = (name) => {
    const at = args.indexOf(name);
    return at === -1 ? null : args.splice(at, 2)[1];
  };
  const out = option('--out') ?? privateTermsDir();
  const typeKey = option('--type-key') ?? (process.env.VAULT_TYPE_KEY || 'types');
  const list = (name, fallback) => {
    const value = option(name);
    return value === null ? fallback : value.split(',').map((item) => item.trim()).filter(Boolean);
  };
  const personTypes = list('--person-types', ['person']);
  const companyTypes = list('--company-types', ['company']);
  const projectTypes = list('--project-types', ['project']);
  const settingsDir = option('--settings-dir') ?? 'Settings';
  const vaultDir = args[0];
  if (!vaultDir || args.length !== 1) {
    console.error(
      'usage: node scripts/build-private-terms.mjs <vault-dir> [--out <dir>] [--type-key key] [--person-types a,b] '
        + '[--company-types a,b] [--project-types a,b] [--settings-dir dir]',
    );
    return 2;
  }
  const read = readVaultNotes(resolve(vaultDir), { typeKey, settingsDir: settingsDir.replace(/\/+$/, '') });
  const notes = read.filter((note) => !note.suite);
  const terms = buildTerms(notes, { personTypes, companyTypes, oneWordTypes: [...personTypes, ...companyTypes, ...projectTypes] });
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const target = join(out, 'vault-terms.json');
  writeFileSync(target, JSON.stringify({ builtAt: new Date().toISOString(), noteCount: notes.length, ...terms }), { mode: 0o600 });
  chmodSync(target, 0o600);
  console.log(
    `${notes.length} notes (${read.length - notes.length} of the suite's own left out): ${terms.titles.length} titles and aliases, `
      + `${terms.partials.length} three-word runs, ${terms.nameWords.length} name words (kinds read from "${typeKey}")`,
  );
  console.log(`wrote ${target}`);
  return 0;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exitCode = main(process.argv.slice(2));
}
