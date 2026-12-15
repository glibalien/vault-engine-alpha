/**
 * A kind's file-name template (`filename_template`, e.g. `{date} - {title}.md`), read the same
 * way by the Engine, which names a note made through `create-node` or `batch-mutate` by it, and
 * by the Obsidian plugin, which makes task notes itself (#845).
 *
 * `{title}` is the title given, `{date}` today (YYYY-MM-DD, the caller's day in the owner's
 * zone), and any other `{name}` a text field the caller gave. The Engine then makes the result
 * safe for a file name; the caller does that part.
 */

/**
 * The template filled in, or null when it names something that has no value (the caller should
 * refuse: a name with `{name}` left in it would be a note nobody meant).
 */
export function fillFilenameTemplate(template: string, title: string, fields: Readonly<Record<string, unknown>>, today: string): string | null {
  // No prototype: a field named `constructor` or `__proto__` is a field like any other.
  const vars: Record<string, string> = Object.create(null);
  vars['title'] = title;
  vars['date'] = today;
  for (const [name, value] of Object.entries(fields)) {
    if (typeof value === 'string') vars[name] = value;
  }
  let unresolved = false;
  const result = template.replace(/\{(\w+)\}/g, (_whole, name: string) => {
    const value = Object.hasOwn(vars, name) ? vars[name] : undefined;
    if (value === undefined) { unresolved = true; return ''; }
    return value;
  });
  return unresolved ? null : result;
}

/** The names a template asks for that it would not find among `fields` (`title` and `date` always are). */
export function missingTemplateNames(template: string, fields: Readonly<Record<string, unknown>>): string[] {
  const missing: string[] = [];
  for (const [, name] of template.matchAll(/\{(\w+)\}/g)) {
    if (name === undefined || name === 'title' || name === 'date') continue;
    if (!(Object.hasOwn(fields, name) && typeof fields[name] === 'string') && !missing.includes(name)) missing.push(name);
  }
  return missing;
}
