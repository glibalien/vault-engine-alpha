import type { CoreDeps } from '../core.js';
import { writeJournalEntry } from '../journal/writer.js';

/**
 * A dossier's own journal entry (#776), as an on-demand wiki build gets its own when it ends: the
 * actions and summaries recorded under `runRefs`, headed `label`. Before, an on-demand build or a
 * removal waited for the next nightly entry, whose model-written lede then told it as the sweep's
 * work. Best-effort, like every journal write: a failure warns and the events wait for the next entry.
 */
export async function journalDossierRuns(deps: CoreDeps, runRefs: readonly string[], label: string): Promise<void> {
  if (!deps.db || !deps.recorder || runRefs.length === 0) return;
  await writeJournalEntry(
    { engine: deps.engine, llm: deps.llm, config: deps.config, db: deps.db, recorder: deps.recorder, usage: deps.usage },
    { kind: 'run-refs', runRefs: [...runRefs] }, label,
  );
}
