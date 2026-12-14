import { resolveDefaultToken, type DayTimeParts } from '@vault/contract';

export interface FileContext {
  mtimeMs: number;
  createdAtMs?: number | null;
}

/**
 * If `defaultValue` is a date token ($ctime, $mtime, $now), resolve it
 * to a formatted date string. Otherwise return unchanged.
 *
 * $ctime reads from the DB `created_at` column (via fileCtx.createdAtMs),
 * NOT from filesystem birthtime (which is unreliable with atomic writes).
 *
 * The token rule itself is `@vault/contract`'s `resolveDefaultToken` (#842), which the Obsidian
 * plugin reads a default through as well when it writes a task note, so the two cannot drift.
 * What is the Engine's own is the time each token stands for, on this host's clock.
 */
export function resolveDefaultValue(
  defaultValue: unknown,
  fileCtx: FileContext | null,
): unknown {
  return resolveDefaultToken(defaultValue, (token) => {
    const timestampMs = token === 'ctime' ? fileCtx?.createdAtMs ?? Date.now()
      : token === 'mtime' ? fileCtx?.mtimeMs ?? Date.now()
        : Date.now();
    return hostParts(new Date(timestampMs));
  });
}

/** A time as its parts on this host's clock. */
function hostParts(date: Date): DayTimeParts {
  const two = (n: number): string => String(n).padStart(2, '0');
  return {
    YYYY: String(date.getFullYear()),
    MM: two(date.getMonth() + 1),
    DD: two(date.getDate()),
    HH: two(date.getHours()),
    mm: two(date.getMinutes()),
    ss: two(date.getSeconds()),
  };
}
