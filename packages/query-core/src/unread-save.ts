/**
 * Waiting for the Engine to read a save (#852).
 *
 * The Engine refuses to update a note whose file holds a save it has not read yet: it writes a
 * note whole from what it holds, so the write would put the note back as it was before the save.
 * The refusal is `CONTENT_HASH_MISMATCH` with `details.unread_file_change`, and it clears by
 * itself, because the Engine reads a saved file 2.5 s after its last change and 5 s after its
 * first at the latest. A view should not make its user click twice for that, so the client waits
 * and sends the same call again.
 *
 * What comes back after the wait is the Engine's answer to the note as saved. A call that named
 * the version it read is then usually refused as stale (`STALE_NODE`): reading the save moved the
 * version. That is the truth, and each view already has its own way through it.
 *
 * `@vault/contract` has the same rule for the Curator and the installer (`retryUnreadSave`,
 * #856). This package may import no other workspace package, so it keeps this copy: keep the
 * waits in step.
 */
import type { Envelope } from './types.js';

/** How long to wait before each further try: 6 s in all, past the Engine's 5 s at the latest. */
export const UNREAD_SAVE_WAITS_MS: readonly number[] = [1500, 2000, 2500];

/** Whether the Engine refused a write because the note's file holds a save it has not read. */
export function isUnreadSave(env: Envelope<unknown>): boolean {
  return !env.ok && env.error.code === 'CONTENT_HASH_MISMATCH' && env.error.details?.['unread_file_change'] === true;
}

export type Sleep = (ms: number) => Promise<void>;
const sleepFor: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Send a write; while the Engine answers that the note holds a save it has not read, wait and
 * send it again. The last answer is returned as it is, so a file the Engine cannot read (broken
 * frontmatter) still ends in the Engine's own refusal, which says so.
 */
export async function afterUnreadSave<T>(send: () => Promise<Envelope<T>>, sleep: Sleep = sleepFor): Promise<Envelope<T>> {
  let env = await send();
  for (const wait of UNREAD_SAVE_WAITS_MS) {
    if (!isUnreadSave(env)) return env;
    await sleep(wait);
    env = await send();
  }
  return env;
}
