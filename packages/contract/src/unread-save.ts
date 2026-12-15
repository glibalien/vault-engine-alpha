/**
 * A write the Engine refused because a note's file holds a save it has not read yet (#852, #856).
 *
 * The Engine writes a note whole from what it holds, so it refuses to write over a save its
 * watcher has not read: `CONTENT_HASH_MISMATCH` with `details.unread_file_change: true`. Nothing
 * was written, and the refusal clears by itself (the watcher reads a saved file 2.5 s after its
 * last change and 5 s after its first at the latest), so a caller waits and sends the same call
 * again. A call that named the version it read usually comes back stale after that wait: reading
 * the save moved the version, which is the truth, and each caller has its own way through it.
 *
 * The Curator and the installer use this. `@vault/query-core` has its own copy
 * (`afterUnreadSave`), because it may import no other workspace package: keep the waits in step.
 */

/** How long to wait before each further try: 6 s in all, past the Engine's 5 s at the latest. */
export const UNREAD_SAVE_WAITS_MS: readonly number[] = [1500, 2000, 2500];

/** A tool failure as a client holds it: the envelope's `error`, or an error object carrying its code and details. */
export interface ToolFailure {
  code?: unknown;
  details?: unknown;
}

/** Whether a tool failure is the Engine's refusal of a note whose file holds a save it has not read. */
export function isUnreadSaveRefusal(failure: ToolFailure | null | undefined): boolean {
  if (failure === null || failure === undefined || failure.code !== 'CONTENT_HASH_MISMATCH') return false;
  const details = failure.details;
  return typeof details === 'object' && details !== null && (details as Record<string, unknown>)['unread_file_change'] === true;
}

export type UnreadSaveSleep = (ms: number) => Promise<void>;
const sleepFor: UnreadSaveSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Run a call that throws a tool's failure; while what it throws is that refusal, wait and run it
 * again. Anything else is thrown at once, and the last refusal is thrown as it is, so a file the
 * Engine cannot read (broken frontmatter) still ends in the Engine's own refusal, which says so.
 */
export async function retryUnreadSave<T>(send: () => Promise<T>, sleep: UnreadSaveSleep = sleepFor): Promise<T> {
  for (const wait of UNREAD_SAVE_WAITS_MS) {
    try {
      return await send();
    } catch (error) {
      if (typeof error !== 'object' || !isUnreadSaveRefusal(error as ToolFailure)) throw error;
      await sleep(wait);
    }
  }
  return send();
}
