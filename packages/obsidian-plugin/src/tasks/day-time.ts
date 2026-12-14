import { resolveDefaultToken, type DayTimeParts } from '@vault/contract';

/**
 * The day and time a new task's defaults are written with (#814), in the vault's configured time
 * zone.
 */

export type { DayTimeParts };

/** `now` as its parts in a time zone (null, or a zone the device doesn't know: the device's own). */
export function partsIn(now: Date, timeZone: string | null): DayTimeParts {
  const format = (zone: string | undefined) => new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  let parts: Intl.DateTimeFormatPart[];
  try { parts = format(timeZone ?? undefined).formatToParts(now); } catch { parts = format(undefined).formatToParts(now); }
  const of = (type: Intl.DateTimeFormatPartTypes): string => parts.find(part => part.type === type)?.value ?? '';
  return { YYYY: of('year'), MM: of('month'), DD: of('day'), HH: of('hour'), mm: of('minute'), ss: of('second') };
}

/** The day of `parts`, YYYY-MM-DD. */
export const dayOf = (parts: DayTimeParts): string => `${parts.YYYY}-${parts.MM}-${parts.DD}`;

/**
 * A schema default as it is written into a new task: a date token (`$now`, `$ctime`, `$mtime`,
 * with an optional `:FORMAT`) as the time the note is made, anything else as it is.
 *
 * The token rule is `@vault/contract`'s, the one Engine reads a default through (#842): the plugin
 * writes a task note itself, so it has to complete it, and it must not have a second reading of
 * what a default means. What is the plugin's own is the clock: every token is the moment the task
 * is made, in the vault's configured time zone (Engine formats its host's).
 */
export function resolveDefault(value: unknown, parts: DayTimeParts): unknown {
  return resolveDefaultToken(value, () => parts);
}
