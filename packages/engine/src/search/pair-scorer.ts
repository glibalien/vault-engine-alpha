// src/search/pair-scorer.ts
//
// The merge scorer of the #775 trial: a cross-encoder that reads two memories together and
// scores how alike they are. It runs in the embedder's worker (`embedder-worker.ts`), loaded on
// the first score request, so it costs nothing until the trial is on and is freed with the
// worker when idle. Measured on production's merge history (2026-12-06): AUC 0.876 between
// duplicates and distinct pairs, against 0.743 for the embedder's distance; about 30 ms a pair.

import { AutoModelForSequenceClassification, AutoTokenizer, env } from '@huggingface/transformers';
import { PAIR_SCORER_MODEL } from './embedder-protocol.js';
const MAX_LENGTH = 512;
const BATCH = 16;

type Loaded = { score(as: string[], bs: string[]): Promise<number[]> };

let loading: Promise<Loaded> | null = null;

function load(offline: boolean): Promise<Loaded> {
  loading ??= (async () => {
    const allowed = env.allowRemoteModels;
    env.allowRemoteModels = !offline;
    try {
      const options = { revision: 'main', local_files_only: offline };
      const tokenizer = await AutoTokenizer.from_pretrained(PAIR_SCORER_MODEL, options);
      const model = await AutoModelForSequenceClassification.from_pretrained(PAIR_SCORER_MODEL, { ...options, dtype: 'q8' });
      return {
        async score(as: string[], bs: string[]): Promise<number[]> {
          const inputs = tokenizer(as, { text_pair: bs, padding: true, truncation: true, max_length: MAX_LENGTH });
          const { logits } = await model(inputs) as { logits: { tolist(): number[][] } };
          return logits.tolist().map(row => row[0]!);
        },
      };
    } finally {
      env.allowRemoteModels = allowed;
    }
  })();
  // A failed load (no network, say) is tried again on the next request.
  loading.catch(() => { loading = null; });
  return loading;
}

/** One score per pair: the model's logit, read in both orders and averaged, as the eval scored. */
export async function scorePairs(pairs: ReadonlyArray<readonly [string, string]>, offline: boolean): Promise<number[]> {
  const scorer = await load(offline);
  const scores: number[] = [];
  for (let i = 0; i < pairs.length; i += BATCH) {
    const batch = pairs.slice(i, i + BATCH);
    const as = batch.map(p => p[0]);
    const bs = batch.map(p => p[1]);
    const ab = await scorer.score(as, bs);
    const ba = await scorer.score(bs, as);
    batch.forEach((_, k) => scores.push((ab[k]! + ba[k]!) / 2));
  }
  return scores;
}
