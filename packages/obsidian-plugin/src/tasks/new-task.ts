import { fillFilenameTemplate, missingTemplateNames } from '@vault/contract';
import type { TaskField, TaskSchema } from '../engine/task-schema-shape.js';
import { resolveDefault, type DayTimeParts } from './day-time.js';

/**
 * What a new task note holds (#814), worked out from the task kind's schema: its file name, its
 * fields in the schema's order with the schema's defaults, and its text. Pure; task-writer.ts
 * does the writing.
 */

/** Characters Engine replaces with `-` in a file name (its `sanitizeFilename`). */
const REPLACED = /[/\\:*?"<>|]/g;
/** Characters that would break a link to the note. */
const REMOVED = /[#^[\]]/g;

/**
 * A file name for a title, without `.md`: `/ \ : * ? " < > |` become `-` as Engine writes them,
 * `# ^ [ ]` are removed so a link to the note works, runs of white space close up, and dots and
 * spaces at either end go. Empty when nothing is left.
 */
export function taskFileName(title: string): string {
  return title.replace(REPLACED, '-').replace(REMOVED, '').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '');
}

/**
 * A new task note's file name, without `.md` (#845). With no template, its title made safe for a
 * file name. When the task kind names its notes by a template (`filename_template`), the template
 * filled in by the rule `create-node` uses (`fillFilenameTemplate` in `@vault/contract`: the
 * title, `today`, and the text fields the task is made with), then made safe the same way. A
 * template that needs a field the task has no text for gives the names it needs instead.
 */
export function newTaskFileName(
  template: string | null,
  title: string,
  fields: Readonly<Record<string, unknown>>,
  today: string,
): { name: string } | { missing: string[] } {
  if (template === null) return { name: taskFileName(title) };
  const filled = fillFilenameTemplate(template, title, fields, today);
  if (filled === null) return { missing: missingTemplateNames(template, fields) };
  return { name: taskFileName(filled.replace(/\.md$/i, '')) };
}

/** The longest title a task takes from a line of text, in characters. */
export const MAX_TITLE_LENGTH = 200;
/**
 * The longest file name a task note gets, in UTF-8 bytes, without `.md`. File systems cap a name
 * at 255 bytes, not characters: a hundred CJK characters are three hundred bytes. This leaves room
 * for `.md` and for the number a taken title gets.
 */
export const MAX_NAME_BYTES = 240;

const byteLength = (text: string): number => new TextEncoder().encode(text).length;

/** Whether a file name fits a file system's limit, with `.md` and a number after it. */
export function fitsFileName(name: string): boolean {
  return byteLength(name) <= MAX_NAME_BYTES;
}

/**
 * A title short enough to name a file: `text` itself when it fits MAX_TITLE_LENGTH characters and
 * MAX_NAME_BYTES bytes, else its beginning, cut at a word where there is one in its second half and
 * never inside a character.
 */
export function cutTitle(text: string): string {
  if (text.length <= MAX_TITLE_LENGTH && fitsFileName(text)) return text;
  let cut = '';
  let bytes = 0;
  for (const char of text) {            // by code point: a surrogate pair stays whole
    const size = byteLength(char);
    if (cut.length + char.length > MAX_TITLE_LENGTH || bytes + size > MAX_NAME_BYTES) break;
    cut += char;
    bytes += size;
  }
  const space = cut.lastIndexOf(' ');
  return (space > cut.length / 2 ? cut.slice(0, space) : cut).trimEnd();
}

/** How many numbered names are tried for a title that is taken. */
export const MAX_NAME_NUMBER = 99;

/** `name`, or `name 2`, `name 3` and so on: the first that `taken` does not hold. Null past 99. */
export function availableName(name: string, taken: (name: string) => boolean): string | null {
  if (!taken(name)) return name;
  for (let n = 2; n <= MAX_NAME_NUMBER; n++) {
    const numbered = `${name} ${n}`;
    if (!taken(numbered)) return numbered;
  }
  return null;
}

/** No value: nothing is written for the field. */
export function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '';
  return Array.isArray(value) && value.length === 0;
}

const linksTo = (field: TaskField): boolean =>
  field.type === 'reference' || (field.type === 'list' && field.listItemType === 'reference');

/** A value as a `[[link]]`: text that is not one already is wrapped; anything else is left. */
function asLink(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  return /^\[\[.*\]\]$/.test(text) ? text : `[[${text}]]`;
}

/** A field's value as it is written: a list field holds a list, a reference field links. */
export function writtenValue(field: TaskField, value: unknown): unknown {
  const listed = field.type === 'list' && !Array.isArray(value) ? [value] : value;
  if (!linksTo(field)) return listed;
  return Array.isArray(listed) ? listed.filter(item => !isEmptyValue(item)).map(asLink) : asLink(listed);
}

/**
 * The fields of a new task, in the schema's order: a given value, else the field's default, each
 * written as its field takes it. A field with no value is left out, and so is one given as empty,
 * whatever its default: what the form holds is what is written. Given fields the schema does not
 * have follow, in the order given.
 */
export function creationFields(
  schema: TaskSchema, given: Readonly<Record<string, unknown>>, parts: DayTimeParts,
): Array<[field: string, value: unknown]> {
  const out: Array<[string, unknown]> = [];
  const inSchema = new Set<string>();
  for (const field of schema.fields) {
    inSchema.add(field.name);
    const value = Object.hasOwn(given, field.name) ? given[field.name] : resolveDefault(field.defaultValue, parts);
    if (isEmptyValue(value)) continue;
    const written = writtenValue(field, value);
    if (!isEmptyValue(written)) out.push([field.name, written]);
  }
  for (const [name, value] of Object.entries(given)) {
    if (!inSchema.has(name) && !isEmptyValue(value)) out.push([name, value]);
  }
  return out;
}

/**
 * The note's text: frontmatter with the type key first, as a list, then the fields in order; then
 * a blank line and the body, when there is one. This is the shape Engine writes a note in.
 */
export function taskNoteText(
  typeKey: string, types: readonly string[], fields: ReadonlyArray<readonly [string, unknown]>,
  body: string, stringifyYaml: (value: unknown) => string,
): string {
  const frontmatter: Record<string, unknown> = { [typeKey]: [...types] };
  for (const [name, value] of fields) if (name !== typeKey) frontmatter[name] = value;
  const yaml = stringifyYaml(frontmatter);
  const text = body.trim();
  return `---\n${yaml}${yaml.endsWith('\n') ? '' : '\n'}---\n${text === '' ? '' : `\n${text}\n`}`;
}
