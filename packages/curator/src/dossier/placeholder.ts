// A dossier's page before its first build (#762), as a wiki gets an empty home before its own.
// `startDossier` writes "<Name> Dossier" once the free checks pass, saying a build is under way,
// with `wiki_status: building`, so the vault and the plugin show the build from the start. The
// build then writes over it. A first build that never writes the page leaves it, marked `failed`,
// saying so and how to build it again (owner, 2026-11-29: keep it, over deleting it).
import type Database from 'better-sqlite3';
import type { CoreDeps } from '../core.js';
import { forgetDossierPlaceholder, isDossierPlaceholder, listDossierPlaceholders, getDossier, recordDossierPlaceholder } from '../db/dossiers.js';
import { hasDossierBuild } from '../db/dossier-builds.js';
import { wikiRootFor } from '../db/wiki-roots.js';
import { BUILD_TIME } from '../build-time.js';

export const PLACEHOLDER_BUILDING_TEXT =
  `_Curator is building this dossier. It fills in when the build is done: it ${BUILD_TIME.dossier}._`;

/** The placeholder's text once its first build ended without writing the page. */
export function placeholderFailedText(why: string): string {
  const reason = why.trim().replace(/\s+/g, ' ');
  return `_This dossier's first build did not finish. ${reason}${/[.!?]$/.test(reason) ? '' : '.'} `
    + 'Build it again from the wiki panel on this page or on its note, or with build-dossier._';
}

/** What a build cut off by a stopped Curator leaves on a placeholder the restart can't resume. */
export const CUT_OFF_REASON = 'The Curator stopped before it finished, and nothing was written.';

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Write the placeholder for `title`, or put the building text back on one a failed build left, and
 * stamp `building`. Best effort: a refusal is logged and the build writes the page anyway. An Engine
 * that would give the page another name (one from before #762 drops `title_suffix`) gets none, so a
 * dossier is never named "<Name> Wiki". Returns the page's id, or null when none was written.
 */
export async function writeDossierPlaceholder(deps: Pick<CoreDeps, 'engine'> & { db: Database.Database },
  subject: { id: string; title: string }, title: string): Promise<string | null> {
  try {
    const named = await deps.engine.dossierPlaceholder(subject.id, PLACEHOLDER_BUILDING_TEXT, true);
    if (named.title !== title) {
      console.warn(`[curator] dossier "${title}": this Engine would name its page "${named.title}", so no placeholder was written; deploy the Engine with this Curator`);
      return null;
    }
    const written = await deps.engine.dossierPlaceholder(subject.id, PLACEHOLDER_BUILDING_TEXT, false);
    if (!written.node_id) return null;
    recordDossierPlaceholder(deps.db, { nodeId: subject.id, pageTitle: written.title, homeId: written.node_id });
    await deps.engine.wikiStatus(subject.id, 'building');
    return written.node_id;
  } catch (error) {
    console.warn(`[curator] dossier "${title}": no placeholder page: ${message(error)}`);
    return null;
  }
}

/** A placeholder's first build ended without writing the page: say so on it. Its status is the
 *  caller's (`failed`). Only a page still a placeholder is touched: a build may have written it since.
 *  Best effort. */
export async function markPlaceholderFailed(deps: Pick<CoreDeps, 'engine'> & { db: Database.Database },
  subjectId: string, title: string, why: string): Promise<void> {
  if (!isDossierPlaceholder(deps.db, subjectId)) return;
  try {
    await deps.engine.dossierPlaceholder(subjectId, placeholderFailedText(why), false);
  } catch (error) {
    console.warn(`[curator] dossier "${title}": the placeholder could not say its build failed: ${message(error)}`);
  }
}

/**
 * Settle the placeholders no build is running for (in the build lane, beside the behind check):
 * one a build has since written is forgotten, one whose page is gone too, and one still reading
 * `building` (its build was cut off) becomes `failed`, saying so. Returns how many it marked failed.
 */
export async function settleDossierPlaceholders(deps: Pick<CoreDeps, 'engine'> & { db: Database.Database },
  log: (line: string) => void, stopped: () => boolean = () => false): Promise<number> {
  let failed = 0;
  for (const placeholder of listDossierPlaceholders(deps.db)) {
    if (stopped()) break;
    if (getDossier(deps.db, placeholder.nodeId) !== null) { forgetDossierPlaceholder(deps.db, placeholder.nodeId); continue; }
    // A wiki registered for the note since reuses its home: the page is the wiki's now (Codex, #777).
    if (wikiRootFor(deps.db, '', placeholder.nodeId)) { forgetDossierPlaceholder(deps.db, placeholder.nodeId); continue; }
    if (hasDossierBuild(deps.db, placeholder.nodeId)) continue;
    try {
      const page = await deps.engine.wikiStatus(placeholder.nodeId);
      if (page.home_node_id === null) { forgetDossierPlaceholder(deps.db, placeholder.nodeId); continue; }
      if (page.status !== 'building') continue;
      await deps.engine.wikiStatus(placeholder.nodeId, 'failed');
      await markPlaceholderFailed(deps, placeholder.nodeId, placeholder.pageTitle, CUT_OFF_REASON);
      failed += 1;
      log(`dossier "${placeholder.pageTitle}": its first build was cut off, so its page now says it failed`);
    } catch (error) {
      log(`dossier "${placeholder.pageTitle}": its placeholder could not be settled, tried again at the next check: ${message(error)}`);
    }
  }
  return failed;
}
