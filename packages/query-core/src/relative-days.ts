/**
 * Days that follow today in a filter (#814): `$today`, `$today+7d`, `$today-1d`, wherever a field
 * is compared with a day (`eq`, `ne`, `gt`, `gte`, `lt`, `lte`).
 *
 * Engine reads them (#843): `query-nodes` turns one into a date, in the owner's time zone, each
 * time the query runs, and refuses one it cannot read. A view sends its filter as written, so a
 * saved "today" view is about today whenever it is read, and a caller over MCP gets the same day.
 *
 * What is here only shows and writes them: which values are such days, how one reads in words on a
 * filter chip, and the token for a count of days, which the date editor sets (#846). Nothing here
 * works out a date.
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

/** The most days from today a token holds: four digits, as Engine reads them. */
export const MAX_RELATIVE_DAYS = 9999;

/** How many days from today a day that follows today is (0 today, 1 tomorrow, -1 yesterday); null for any other value. */
export function relativeDayOffset(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = RELATIVE_DAY.exec(value);
  if (!match) return null;
  const days = match[2] === undefined ? 0 : Number(match[2]);
  return match[1] === '-' && days !== 0 ? -days : days;
}

/** The token for a day `offset` days from today: `$today`, `$today+7d`, `$today-1d`. Whole days, at most `MAX_RELATIVE_DAYS` either way. */
export function relativeDayToken(offset: number): string {
  if (!Number.isInteger(offset) || Math.abs(offset) > MAX_RELATIVE_DAYS) throw new RangeError(`Not a count of days a filter can hold: ${offset}`);
  if (offset === 0) return '$today';
  return `$today${offset > 0 ? '+' : '-'}${Math.abs(offset)}d`;
}
