import type { VaultSettings } from '@vault/settings-registry';
import type { TaskSchema } from '../engine/task-schema.js';
import { cutTitle } from './new-task.js';

/**
 * Reading a line of a note as a task (#814), for "Convert line to task". Pure.
 *
 * The task's title is the line's own text. What is in front of it stays in the note: indentation,
 * quote marks, a list marker, heading marks. A checkbox is not kept, since the link that replaces
 * the text is drawn as a chip with its own box; a ticked one makes the task done.
 */

export interface TaskLine {
  /** What stays in front of the link: indentation, quote marks, and a list marker or heading marks. */
  prefix: string;
  title: string;
  done: boolean;
  /** Field values read from the line: its tags, and for a ticked box the status a tick writes. */
  fields: Record<string, unknown>;
  /** What the line linked to, as written: a wikilink without what it showed (`[[Note]]`), a
   *  Markdown link whole (`[the spec](https://…)`) and a bare address, since a file name can't
   *  hold an address and the line that held it is replaced. */
  links: string[];
  /** A `^block-id` the line ended with; it stays on the line. */
  blockId: string | null;
  /** The line's whole text, when the title is only its beginning. */
  cutFrom: string | null;
}

const LEAD = /^(\s*(?:>\s?)*)/;
const RULE = /^([-*_])(?:\s*\1){2,}\s*$/;
const MARKER = /^(?:[-*+]|\d+[.)])\s+/;
const CHECKBOX = /^\[(.)\](?:\s+|$)/;
const HEADING = /^#{1,6}\s+/;
const BLOCK_ID = /(?:^|\s+)\^([A-Za-z0-9-]+)\s*$/;
const TAG = /(^|\s)#([\p{L}\p{N}_/-]+)/gu;
const WIKILINK = /!?\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g;
/** A Markdown link's address: it may hold brackets of its own, in pairs (`…/Plan_(2026)`), or escaped. */
const ADDRESS = String.raw`((?:\\.|[^()\n\\]|\([^()\n]*\))*)`;
const MARKDOWN_LINK = new RegExp(String.raw`!?\[([^\]\n]*)\]\(${ADDRESS}\)`, 'g');
/** An address written out, with or without `<…>` around it. */
const BARE_ADDRESS = /<?\b([a-z][a-z0-9+.-]*:\/\/[^\s<>]+)>?/gi;

/** An address without the punctuation of the sentence it ends: a full stop, a comma, and a closing
 *  bracket that the address itself never opened. */
function withoutSentenceEnd(address: string): string {
  let out = address;
  for (;;) {
    const trimmed = out.replace(/[.,;:!?]+$/, '');
    const unopened = trimmed.endsWith(')') && trimmed.split(')').length > trimmed.split('(').length;
    const next = unopened ? trimmed.slice(0, -1) : trimmed;
    if (next === out) return out;
    out = next;
  }
}

/** A wikilink target as a person reads it: no folder, no heading or block part. */
function shownName(target: string): string {
  const path = target.replace(/[#^].*$/, '').trim();
  return path.slice(path.lastIndexOf('/') + 1) || target.trim();
}

/** The field tags are written to: the schema's `tags`, when it is a list of text. */
function tagsField(schema: TaskSchema): string | null {
  const field = schema.fields.find(f => f.name === 'tags');
  return field && field.type === 'list' && (field.listItemType === 'string' || field.listItemType === null) ? field.name : null;
}

/**
 * Read a line. Null when it has nothing to make a title from: an empty line, a rule, or only a
 * list marker or a box. A ticked box's task gets the status a tick gives; the writer adds its
 * completed day.
 */
export function readTaskLine(line: string, schema: TaskSchema, v: VaultSettings): TaskLine | null {
  const lead = LEAD.exec(line)?.[1] ?? '';
  let text = line.slice(lead.length);
  if (RULE.test(text)) return null;
  let prefix = lead;
  let done = false;
  const marker = MARKER.exec(text)?.[0];
  if (marker !== undefined) {
    prefix += marker;
    text = text.slice(marker.length);
    const box = CHECKBOX.exec(text);
    if (box) { done = box[1] === 'x' || box[1] === 'X'; text = text.slice(box[0].length); }
  } else {
    const heading = HEADING.exec(text)?.[0];
    if (heading !== undefined) { prefix += heading; text = text.slice(heading.length); }
  }

  let blockId: string | null = null;
  text = text.replace(BLOCK_ID, (_all, id: string) => { blockId = id; return ''; });

  // Links and tags are read from the line's prose; what is in a code span is text, as typed.
  const links: string[] = [];
  const tags: string[] = [];
  const tagsTo = tagsField(schema);
  text = outsideCode(text, (prose) => {
    let out = prose.replace(WIKILINK, (_all, target: string, shown: string | undefined) => {
      links.push(`[[${target.trim()}]]`);
      return shown !== undefined && shown.trim() !== '' ? shown : shownName(target);
    }).replace(MARKDOWN_LINK, (all: string, shown: string, address: string) => {
      // The address is only in the line, which the link to the task replaces: it goes with the task.
      if (address.trim() !== '') links.push(all.replace(/^!/, ''));
      return shown;
    });
    // An address written out stays in the title as typed, but the note's name can't hold its `:` and
    // `/`: it goes with the task too, without the punctuation of the sentence around it.
    for (const match of out.matchAll(BARE_ADDRESS)) links.push(withoutSentenceEnd(match[1]!));
    out = out.replace(TAG, (all, before: string, tag: string) => {
      if (/^\d+$/.test(tag)) return all;                // `#1` is a number, not a tag
      if (tagsTo === null) return `${before}${tag}`;    // nowhere to put it: its word stays in the title
      if (!tags.includes(tag)) tags.push(tag);
      return before;
    });
    return out;
  });

  const whole = text.replace(/\s+/g, ' ').trim();
  if (whole === '') return null;
  // A title names a file: longer text, in characters or in bytes, goes whole into the body.
  const title = cutTitle(whole);

  const fields: Record<string, unknown> = {};
  if (done && v.taskStatusField !== null) fields[v.taskStatusField] = v.taskTickStatus;
  if (tagsTo !== null && tags.length > 0) fields[tagsTo] = tags;
  return { prefix, title, done, fields, links: [...new Set(links)], blockId, cutFrom: title === whole ? null : whole };
}

/** A link in a note's text, as it is written. */
export interface WrittenLink {
  /** The note or file it names, without a `#part`; empty for a link to a part of its own note. */
  path: string;
  /** Its `#heading` or `#^block` part, with the `#`; empty when it has none. */
  subpath: string;
  /** What it shows, when that is written; else null. */
  alias: string | null;
  /** `![[…]]` or `![…](…)`. */
  embed: boolean;
}

const ANY_WIKILINK = /(!?)\[\[([^\]|\n]*)(?:\|([^\]\n]*))?\]\]/g;
const ANY_MARKDOWN_LINK = new RegExp(String.raw`(!?)\[([^\]\n]*)\]\(${ADDRESS}\)`, 'g');
/** An address with a scheme (`https:`, `mailto:`, `obsidian:`) names nothing in the vault. */
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** A fenced block's opening or closing line: three or more backticks or tildes. */
const FENCE = /^\s*(`{3,}|~{3,})/;
/** An inline code span: a run of backticks, text, and the same run again. */
const CODE_SPAN = /(`+)[\s\S]*?\1/g;

/**
 * `text` with `change` applied to what is not code: a fenced block and an inline code span are
 * kept as they are, since nothing inside them is a link or a tag, whatever it looks like.
 */
export function outsideCode(text: string, change: (prose: string) => string): string {
  return outsideFences(text, (line) => {
    let out = '';
    let at = 0;
    for (const span of line.matchAll(CODE_SPAN)) {
      out += change(line.slice(at, span.index)) + span[0];
      at = span.index + span[0].length;
    }
    return out + change(line.slice(at));
  });
}

/** `text` with `change` applied to each line outside a fenced block; the blocks are kept as they are. */
function outsideFences(text: string, change: (line: string) => string): string {
  let fence: string | null = null;
  return text.split('\n').map((line) => {
    const mark = FENCE.exec(line)?.[1];
    if (fence !== null) {
      // Closed by a line of the same mark, at least as long.
      if (mark !== undefined && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = null;
      return line;
    }
    if (mark !== undefined) { fence = mark; return line; }
    return change(line);
  }).join('\n');
}

/**
 * `text` with each link to something in the vault rewritten by `rewrite`, which answers the link
 * as it should be written, or null to leave it. Text moved from one note to another keeps pointing
 * where it did: a link is read from the note it is in, so a relative address, or a link to a
 * heading of the note itself, would otherwise point somewhere else. Addresses outside the vault
 * are never offered, and code is left as it is.
 */
export function rewriteLinks(text: string, rewrite: (link: WrittenLink) => string | null): string {
  return outsideCode(text, prose => rewriteProseLinks(prose, rewrite));
}

function rewriteProseLinks(text: string, rewrite: (link: WrittenLink) => string | null): string {
  const split = (target: string): { path: string; subpath: string } => {
    const hash = target.indexOf('#');
    return hash === -1 ? { path: target.trim(), subpath: '' } : { path: target.slice(0, hash).trim(), subpath: target.slice(hash).trim() };
  };
  return text
    .replace(ANY_WIKILINK, (all: string, bang: string, target: string, alias: string | undefined) =>
      rewrite({ ...split(target), alias: alias !== undefined && alias.trim() !== '' ? alias : null, embed: bang === '!' }) ?? all)
    .replace(ANY_MARKDOWN_LINK, (all: string, bang: string, shown: string, address: string) => {
      const raw = address.trim().replace(/^<(.*)>$/, '$1').replace(/\s+"[^"]*"$/, '');
      if (raw === '' || HAS_SCHEME.test(raw)) return all;
      let decoded = raw;
      try { decoded = decodeURI(raw); } catch { /* Not an encoded address: as written. */ }
      return rewrite({ ...split(decoded), alias: shown.trim() !== '' ? shown : null, embed: bang === '!' }) ?? all;
    });
}

/** A reference-style link's definition (`[label]: address "title"`), as the note gives it. */
export interface ReferenceDefinition {
  address: string;
  title: string | null;
}

/** A label as CommonMark matches it: case and runs of white space do not count. */
const labelKey = (label: string): string => label.trim().replace(/\s+/g, ' ').toLowerCase();

/** `[label]: <address> "title"` on its own line, indented at most three spaces. */
const DEFINITION = /^ {0,3}\[([^\]\n]+)\]:[ \t]*(?:<([^>\n]*)>|(\S+))(?:[ \t]+(?:"([^"\n]*)"|'([^'\n]*)'|\(([^)\n]*)\)))?[ \t]*$/;

/**
 * The reference-style link definitions of a note's text (#836), outside code. The first one for a
 * label wins, as CommonMark reads them.
 */
export function referenceDefinitions(text: string): Map<string, ReferenceDefinition> {
  const found = new Map<string, ReferenceDefinition>();
  outsideCode(text, (prose) => {
    for (const line of prose.split('\n')) {
      const match = DEFINITION.exec(line);
      if (!match) continue;
      const key = labelKey(match[1]!);
      if (found.has(key)) continue;
      found.set(key, { address: match[2] ?? match[3]!, title: match[4] ?? match[5] ?? match[6] ?? null });
    }
    return prose;
  });
  return found;
}

/**
 * One pass over a line, left to right, so whatever starts first wins. Kept as they are: what a
 * reference label is never read inside (Codex, #865): an escaped character (`\\[` is text), a
 * code span, a list item's checkbox (`- [x]`, even with an `x` defined), a wikilink, an inline
 * link with its address and title (the `[guide]` in `?filter[guide]=1` is part of the address),
 * and an address written out. Otherwise a reference link: `![text][label]`, `[text][]` or
 * `[label]`, whose text may hold a code span or an escape, and that is not an inline link or a
 * definition (`[label]:`).
 */
const REFERENCE_SCAN = new RegExp([
  `(?<kept>${[
    String.raw`\\[\s\S]`,
    String.raw`(?<ticks>\`+)[\s\S]*?\k<ticks>`,
    String.raw`^\s*(?:>\s?)*(?:[-*+]|\d+[.)])\s+\[.\](?=\s|$)`,
    WIKILINK.source,
    MARKDOWN_LINK.source,
    BARE_ADDRESS.source,
  ].join('|')})`,
  String.raw`(?<bang>!?)\[(?<shown>(?:\`[^\`\n]*\`|\\.|[^\]\n\`\\])+)\](?:\[(?<label>[^\]\n]*)\])?(?![(:\[])`,
].join('|'), 'gi');

interface ReferenceScanGroups { kept?: string; bang?: string; shown?: string; label?: string }

/**
 * `text` with each reference-style link whose label `definitions` defines written inline (#836):
 * `[the guide][guide]` becomes `[the guide](https://example.com/spec)`. Text moved out of its note
 * leaves the definitions behind, so a reference-style link in it would lead nowhere; inline, it
 * keeps its address and is read like any other link. A label with no definition, code, and
 * what `REFERENCE_SCAN` keeps are left as they are. Give it the moving text whole, not line by line,
 * so a fenced block that spans lines stays code (Codex, #865).
 */
export function inlineReferenceLinks(text: string, definitions: ReadonlyMap<string, ReferenceDefinition>): string {
  if (definitions.size === 0) return text;
  return outsideFences(text, line => line.replace(REFERENCE_SCAN, (all: string, ...rest: unknown[]) => {
    const { kept, bang = '', shown, label } = rest[rest.length - 1] as ReferenceScanGroups;
    if (kept !== undefined || shown === undefined) return all;
    // Part of a wikilink (`[[…]]`): not a reference link.
    if (shown.startsWith('[')) return all;
    // `[text][label]`, the collapsed `[text][]`, or the shortcut `[label]`.
    const key = labelKey(label !== undefined && label.trim() !== '' ? label : shown);
    const definition = definitions.get(key);
    if (definition === undefined) return all;
    const address = /[\s()<>]/.test(definition.address) ? `<${definition.address}>` : definition.address;
    const title = definition.title === null ? '' : ` "${definition.title.replace(/"/g, '\\"')}"`;
    return `${bang}[${shown}](${address}${title})`;
  }));
}

/**
 * The body for the task: the line's whole text when its title was cut short, the selection's other
 * lines without their common indentation, then a `Links:` line when the line held links, so what
 * the line pointed to is still linked from the task.
 */
export function taskLineBody(rest: readonly string[], links: readonly string[], cutFrom: string | null = null): string {
  const parts: string[] = [];
  if (cutFrom !== null) parts.push(cutFrom);
  const filled = rest.filter(line => line.trim() !== '');
  if (filled.length > 0) {
    const indent = Math.min(...filled.map(line => /^\s*/.exec(line)![0].length));
    parts.push(rest.map(line => line.slice(Math.min(indent, /^\s*/.exec(line)![0].length))).join('\n').replace(/^\n+|\s+$/g, ''));
  }
  if (links.length > 0) parts.push(`Links: ${links.join(', ')}`);
  return parts.join('\n\n');
}
