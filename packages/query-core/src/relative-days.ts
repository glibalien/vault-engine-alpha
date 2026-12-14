/**
 * Days that follow today in a filter (#814): `$today`, `$today+7d`, `$today-1d`, wherever a field
 * is compared with a day (`eq`, `ne`, `gt`, `gte`, `lt`, `lte`).
 *
 * Engine reads them (#843): `query-nodes` turns one into a date, in the owner's time zone, each
 * time the query runs, and refuses one it cannot read. A view sends its filter as written, so a
 * saved "today" view is about today whenever it is read, and a caller over MCP gets the same day.
 *
 * What is here only shows them: which values are such days (the date editor leaves them alone),
 * and how one reads in words on a filter chip. Nothing here works out a date.
 */

const RELATIVE_DAY = /^\$today(?:([+-])(\d{1,4})d)?$/;

/** Whether a value is one of the days that follow today. */
export function isRelativeDay(value: unknown): value is string {
  return typeof value === 'string' && RELATIVE_DAY.test(value);
}

/** One of those days in words, for a filter chip: "today", "tomorrow", "yesterday", "today + 7 days". */
export function relativeDayLabel(text: string): string | null {
  const match = RELATIVE_DAY.exec(text);
  if (!match) return null;
  const days = match[2] === undefined ? 0 : Number(match[2]);
  if (days === 0) return 'today';
  if (days === 1) return match[1] === '-' ? 'yesterday' : 'tomorrow';
  return `today ${match[1] === '-' ? '−' : '+'} ${days} days`;
}
