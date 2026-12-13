// One server-log line for a wiki build's model call that ran into its output limit (#806).
//
// Two production planner cut-offs (#805) looked alike in their token counts but may have been
// different problems: on 2026-12-07 a repair call reasoned 22,867 of its 24,000 tokens and then
// wrote a little answer (a loop?), and on 2026-12-10 a first plan reasoned 20,384 and was most of
// the way through a normal-length plan (real work that ran out of room?). A loop needs a reasoning
// budget and real work a larger cap, and nothing kept what the model was reasoning about. The
// OpenAI-compatible adapter already keeps a sample of every cut-off answer beside its failure
// (`cut-off-sample.ts`); dossiers log it (#767), and this does the same for every wiki-stage call:
// planner, adjudicator, pages and their rule checks, home, in full builds, requested pages and
// page rebuilds. It logs at the call, so a cut-off a fallback absorbed (#804's repair fallback)
// shows here too, though its run succeeds.
//
// The line goes to the server log only, never to the run record, the journal, the usage ledger,
// captures or checkpoints: the sample is model text about vault notes, kept on the host.
import { cutOffSampleOf, cutOffSamplePhrase } from './llm/cut-off-sample.js';
import { safeDiagnostics } from './llm/diagnostics.js';
import { StructuredCallFailure, type StructuredCallRequest } from './llm/types.js';

export interface WikiCutOffCall {
  /** The wiki the call was made for (the usage context's project), when known. */
  readonly wiki?: string | undefined;
  readonly runRef?: string | undefined;
  readonly durationMs?: number | undefined;
}

const count = (n: number): string => n.toLocaleString('en-US');
const field = (key: string, value: unknown): string | null =>
  value === undefined || value === null || value === '' ? null : `${key}=${String(value)}`;

/** The log line for a wiki-stage call cut off at its output limit; undefined for any other call or failure. */
export function wikiCutOffLog(req: StructuredCallRequest, error: unknown, call: WikiCutOffCall = {}): string | undefined {
  const context = req.wikiContext;
  if (!context || !(error instanceof StructuredCallFailure) || error.reason !== 'truncated') return undefined;
  const diagnostics = safeDiagnostics(error.diagnostics);
  const responses = diagnostics?.responses ?? [];
  const response = responses[responses.length - 1];
  const configuration = context.configuration as typeof context.configuration | undefined;
  const provider = configuration?.provider;
  // What the request carried: a budget (a stage's own or the default one) replaces the effort, so
  // the effort is named only when no budget went out.
  const budget = diagnostics?.reasoningBudget ?? configuration?.reasoningBudget;
  const parts = [
    field('stage', context.stage), field('target', context.target), field('attempt', context.attempt),
    field('model', req.model), field('reported_model', response?.reportedModel), field('provider', provider),
    field('max_tokens', req.maxTokens),
    budget !== undefined ? field('reasoning_budget', budget) : field('reasoning_effort', configuration?.reasoningEffort),
    field('output_tokens', error.usage?.output), field('reasoning_tokens', response?.reasoningTokens),
    field('answer_bytes', response?.responseTextBytes), field('finish_reason', response?.finishReason),
    field('request_id', response?.requestId), field('run', call.runRef),
    call.durationMs !== undefined ? field('after_s', Math.round(call.durationMs / 1000)) : null,
  ].filter((part): part is string => part !== null);
  const which = context.target ? `the ${context.stage} call for ${context.target}` : `the ${context.stage} call`;
  const wiki = call.wiki ? `wiki "${call.wiki}"` : 'wiki build';
  const line = `[curator] ${wiki}: ${which} was cut off at its ${count(req.maxTokens)}-token output limit (${parts.join(', ')})`;
  const sample = cutOffSampleOf(error);
  if (sample) return line + cutOffSamplePhrase(sample);
  return line + (provider === 'anthropic'
    ? '; no reasoning sample: the Anthropic adapter keeps none'
    : '; no reasoning sample was kept');
}
