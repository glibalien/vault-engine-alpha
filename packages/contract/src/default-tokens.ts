/**
 * A schema default's date tokens (#842): `$now`, `$ctime` and `$mtime`, each with an optional
 * `:FORMAT` of `YYYY MM DD HH mm ss` (default `YYYY-MM-DD`).
 *
 * A note is completed with its kind's defaults by whoever writes it: the Engine for a note made
 * through a tool, the Obsidian plugin for a task it writes into the vault itself (the Engine's
 * watcher reads files and never writes them, so it cannot add a default to a note the plugin
 * made). Both read a default through this one function, so the two cannot drift.
 *
 * The caller says what time each token stands for and in which zone, as parts: the Engine
 * formats its host's clock, the plugin the vault's configured zone.
 */

/** A day and time as the parts a default is written with, each already padded. */
export interface DayTimeParts {
  YYYY: string;
  MM: string;
  DD: string;
  HH: string;
  mm: string;
  ss: string;
}

/** `$now`: when the note is written. `$ctime`: when it was made. `$mtime`: when it was last changed. */
export type DefaultToken = 'now' | 'ctime' | 'mtime';

const TOKEN = /^\$(ctime|mtime|now)(?::(.+))?$/;
const DEFAULT_FORMAT = 'YYYY-MM-DD';
const PARTS = ['YYYY', 'MM', 'DD', 'HH', 'mm', 'ss'] as const;

/** Which token a default is, when it is one; null for any other value. */
export function defaultToken(value: unknown): DefaultToken | null {
  if (typeof value !== 'string') return null;
  return (TOKEN.exec(value)?.[1] as DefaultToken | undefined) ?? null;
}

/**
 * A schema default as it is written into a note: a date token as the time `parts` gives for it,
 * in the token's format; anything else as it is.
 */
export function resolveDefaultToken(value: unknown, parts: (token: DefaultToken) => DayTimeParts): unknown {
  if (typeof value !== 'string') return value;
  const match = TOKEN.exec(value);
  if (!match) return value;
  const at = parts(match[1] as DefaultToken);
  let text = match[2] || DEFAULT_FORMAT;
  for (const part of PARTS) text = text.replaceAll(part, at[part]);
  return text;
}
