import type { LlmConfiguration } from './types.js';

/**
 * A reasoning budget for calls that set none, so a model that reasons in circles still answers.
 *
 * On a reasoning model the output limit covers the reasoning and the answer together. Nothing
 * kept room for the answer, so a model that looped spent the whole limit reasoning and the call
 * failed with no answer: on production from 2026-11-01 to 11-30, 104 calls on eight call sites
 * (a dossier twice in a row on 11-30, 8.5 minutes each at 32,000 tokens; the samples showed
 * the model re-reading its rules, "I'm going to write the JSON now. For real this time.").
 * A larger limit only lets it loop longer, and Qwen 3.7 Plus ignores reasoning effort levels.
 *
 * What works is OpenRouter's `reasoning.max_tokens`: since the journal lede got a budget of
 * 1,000 (#431), Qwen 3.7 Plus stopped at the budget on all 38 lede calls (11-11 to 11-30) and
 * then wrote its answer, where before it reasoned 1,000 to 2,564. So a call that sets no budget
 * of its own gets one here: the answer keeps a quarter of the output limit (at least
 * `minAnswerRoom`), and reasoning may have the rest. Measured answers on production (11-12 to
 * 11-30, Qwen 3.7 Plus) were at most 2,450 tokens, on calls with limits of 16,000 and more, and
 * at most 1,167 elsewhere; the budget never lowers the room an answer has, it only stops the
 * reasoning. A budget set by the caller (a wiki stage setting, the lede) is used as it is.
 */
export const DEFAULT_REASONING_BUDGET = {
  /** The share of the output limit kept for the answer. */
  answerShare: 0.25,
  /** The least room kept for the answer, whatever the limit. */
  minAnswerRoom: 1_000,
  /** No default below this: a call with a limit under 2,000 keeps its reasoning as it was. */
  minBudget: 1_000,
} as const;

/** Model ids (OpenRouter's, by prefix) whose provider stops reasoning at the budget and then
 *  lets the model answer. Only what has been measured: Qwen 3.7 Plus on production (above).
 *
 *  DeepSeek V4.1 Flash is measured and left out (#805, 2026-12-12): it does not stop at
 *  `reasoning.max_tokens`. On a task that made it reason long, under a 32,000-token limit,
 *  calls went past every budget tried (500, 4,000, 16,000, 24,000), and with 24,000 one call
 *  in three still reasoned to the full limit and wrote no answer, as unbudgeted calls did in two
 *  of four. Budgets of 4,000 and 8,000 finished all four of their calls, at 7,193 to 14,484
 *  reasoning tokens, which may be luck. Effort levels did not hold it either (`low` ran to the
 *  limit in two of three). Six upstream hosts served the calls, and budgets were exceeded on
 *  Wafer, Relace and InferenceNet alike. So a budget there would change the request without
 *  bounding the reasoning. */
const BUDGET_STOPS_REASONING = ['qwen/'] as const;

/** The budget a call carries when it sets none, or undefined to send it as before: another
 *  provider or model, reasoning turned off (`none`), or a limit too small to split. */
export function defaultReasoningBudget(provider: LlmConfiguration['provider'], model: string, maxTokens: number,
  reasoningEffort: string | undefined): number | undefined {
  if (provider !== 'openrouter' || reasoningEffort === 'none') return undefined;
  if (!BUDGET_STOPS_REASONING.some(prefix => model.startsWith(prefix))) return undefined;
  if (!Number.isSafeInteger(maxTokens) || maxTokens <= 0) return undefined;
  const { answerShare, minAnswerRoom, minBudget } = DEFAULT_REASONING_BUDGET;
  const budget = maxTokens - Math.max(minAnswerRoom, Math.ceil(maxTokens * answerShare));
  return budget >= minBudget ? budget : undefined;
}
