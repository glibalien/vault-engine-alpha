// What a dossier build says when one of its model calls fails: one plain sentence for the run's
// detail (which curator-status, the plugin's dialog and panel, the journal and AI callers all show),
// and one line for the server log with what the provider sent back. Before, the detail was
// "The model call failed (truncated); nothing was written." and the log said nothing at all.
import { SPEND_LIMIT_TEXT, safeDiagnostics, type DiagnosticResponse } from '../llm/diagnostics.js';
import { cutOffSampleOf } from '../llm/cut-off-sample.js';
import { StructuredCallFailure } from '../llm/types.js';

/** Which of the build's calls failed: the page, or the check of its lines against the subject's rules. */
export type DossierCall = 'page' | 'rule check';

export interface DossierCallInfo {
  readonly call: DossierCall;
  /** The call's output limit, reasoning included (the wiki home stage's). */
  readonly maxTokens: number;
  readonly model?: string;
  readonly durationMs?: number;
}

const tokens = (n: number): string => n.toLocaleString('en-US');

function lastResponse(error: StructuredCallFailure): DiagnosticResponse | undefined {
  const responses = safeDiagnostics(error.diagnostics)?.responses ?? [];
  return responses[responses.length - 1];
}

/** True when the cut-off call wrote no answer at all (it spent its limit reasoning); undefined when unknown. */
export function reasonedOnly(error: StructuredCallFailure): boolean | undefined {
  const response = lastResponse(error);
  if (response?.responseTextBytes !== undefined) return response.responseTextBytes === 0;
  if (response?.contentKind === 'null') return true;
  const output = error.usage?.output;
  if (response?.reasoningTokens !== undefined && output !== undefined && output > 0) return response.reasoningTokens >= output;
  return undefined;
}

const BUDGET_HINT = 'give the wiki home stage a reasoning budget below that limit '
  + '(wikiHomeReasoningBudget, with wikiHomeReasoningEffort at inherit)';

/** What a provider error that reached the build as it was thrown says, by its closed fields only. */
function providerError(error: unknown): { status?: number; kind: 'http' | 'timeout' | 'connection' | 'other'; name?: string; spendLimit: boolean } {
  try {
    const e = (typeof error === 'object' && error !== null ? error : {}) as { status?: unknown; message?: unknown };
    const name = Object.getPrototypeOf(error)?.constructor?.name as string | undefined;
    const status = typeof e.status === 'number' && Number.isInteger(e.status) ? e.status : undefined;
    const spendLimit = status !== undefined && typeof e.message === 'string' && SPEND_LIMIT_TEXT.test(e.message.slice(0, 2_000));
    const kind = status !== undefined ? 'http' : name === 'APIConnectionTimeoutError' ? 'timeout' : name === 'APIConnectionError' ? 'connection' : 'other';
    return { ...(status !== undefined ? { status } : {}), kind, ...(name ? { name } : {}), spendLimit };
  } catch {
    return { kind: 'other', spendLimit: false };
  }
}

function transportDetail(what: string, failure: { kind: string; status?: number | undefined; spendLimit?: boolean | undefined } | undefined): string | null {
  if (failure?.spendLimit) {
    return `The provider refused the call for ${what}: the key's spend limit or the account's credit ran out, so nothing was written. `
      + 'Raise the limit or add credit, then build it again.';
  }
  const why = failure?.kind === 'timeout' ? 'the provider didn\'t answer in time'
    : failure?.kind === 'connection' ? 'the connection to the provider dropped'
      : failure?.kind === 'http' && failure.status !== undefined ? `the provider refused it (HTTP ${failure.status})`
        : null;
  return why ? `The call for ${what} failed: ${why}, so nothing was written. Build it again.` : null;
}

/** The run's detail for a failed model call, in plain words: what happened, what it left, what to try. */
export function modelFailureDetail(error: unknown, info: DossierCallInfo): string {
  const what = info.call === 'page' ? 'the page' : 'the rule check';
  if (!(error instanceof StructuredCallFailure)) {
    // A provider error the adapter passed on as thrown (a call that is not fail-closed, like the rule check).
    return transportDetail(what, providerError(error))
      ?? `The call for ${what} failed (${String((error as { message?: unknown } | null)?.message ?? error).slice(0, 300)}), so nothing was written.`;
  }
  const limit = `${tokens(info.maxTokens)}-token output limit`;
  switch (error.reason) {
    case 'truncated': {
      const only = reasonedOnly(error);
      if (only === true) {
        return `The model spent its whole ${limit} reasoning and never wrote ${what}, so nothing was written. `
          + `Build it again; if it keeps happening, ${BUDGET_HINT}.`;
      }
      if (only === false) {
        const reasoning = lastResponse(error)?.reasoningTokens, output = error.usage?.output;
        const mostlyReasoning = reasoning !== undefined && output !== undefined && output > 0 && reasoning * 2 >= output;
        return `The model's answer for ${what} ran past its ${limit} and was cut off, so nothing was written. `
          + `Build it again; if it keeps happening, raise wikiHomeMaxTokens${mostlyReasoning ? ` or ${BUDGET_HINT}` : ''}.`;
      }
      return `The model ran into its ${limit} before it finished ${what}, so nothing was written. `
        + `Build it again; if it keeps happening, raise wikiHomeMaxTokens or ${BUDGET_HINT}.`;
    }
    case 'content_filtered':
      return `The provider's content filter stopped the model's answer for ${what}, so nothing was written.`;
    case 'refused':
      return `The model refused to write ${what}, so nothing was written.`;
    case 'no_choices': case 'empty_content': case 'invalid_content_type': case 'missing_tool_use': case 'invalid_tool_use_count':
      return `The model sent back no usable answer for ${what}, so nothing was written. Build it again.`;
    case 'malformed_json': case 'invalid_page_envelope':
      return `The model's answer for ${what} wasn't in the form asked for, so nothing was written. Build it again.`;
    case 'provider_prompt_too_large':
      return `The request for ${what} was larger than the model allows, so nothing was written.`;
    case 'provider_dispatch_failed':
      return `The call for ${what} wasn't sent: Curator couldn't set it up for the wiki home model, so nothing was written. `
        + 'Check that its provider has an API key and, if wikiHomeReasoningBudget is set, that the model is on OpenRouter, '
        + 'wikiHomeReasoningEffort is at inherit and the budget is below wikiHomeMaxTokens.';
    case 'provider_transport_failed':
      return transportDetail(what, safeDiagnostics(error.diagnostics)?.failure)
        ?? `The call for ${what} failed: the provider couldn't be reached, so nothing was written. Build it again.`;
    case 'provenance_capture_failed':
      return `The Engine couldn't record the inputs of ${what} before the call, so nothing was written. Build it again.`;
    default:
      return `The model call for ${what} failed, so nothing was written. Build it again.`;
  }
}

const field = (key: string, value: unknown): string | null => value === undefined || value === null || value === '' ? null : `${key}=${String(value)}`;

/** One server-log line for a failed model call: the provider's closed diagnostics, then, for an answer
 *  cut off at its limit, the start and end of its reasoning and the start of its answer. */
export function modelFailureLog(title: string, error: unknown, info: DossierCallInfo): string {
  if (!(error instanceof StructuredCallFailure)) {
    // The adapter already logged an HTTP rejection's reason; this names the call it belonged to.
    const e = providerError(error);
    const parts = [field('error', e.name ?? 'unknown'), field('provider_failure', [e.kind, e.status].filter(v => v !== undefined).join(' ')),
      field('model', info.model), field('max_tokens', info.maxTokens),
      info.durationMs !== undefined ? field('after_s', Math.round(info.durationMs / 1000)) : null].filter((part): part is string => part !== null);
    return `[curator] dossier "${title}": the ${info.call} call failed (${parts.join(', ')})`;
  }
  const response = lastResponse(error);
  const failure = safeDiagnostics(error.diagnostics)?.failure;
  const parts = [
    field('reason', error.reason ?? 'unknown'), field('finish_reason', response?.finishReason), field('model', info.model),
    field('reported_model', response?.reportedModel), field('max_tokens', info.maxTokens), field('output_tokens', error.usage?.output),
    field('reasoning_tokens', response?.reasoningTokens), field('answer_bytes', response?.responseTextBytes),
    field('request_id', response?.requestId ?? failure?.requestId),
    failure ? field('provider_failure', [failure.kind, failure.status, failure.code, failure.upstream].filter(v => v !== undefined).join(' ')) : null,
    info.durationMs !== undefined ? field('after_s', Math.round(info.durationMs / 1000)) : null,
  ].filter((part): part is string => part !== null);
  let line = `[curator] dossier "${title}": the ${info.call} call failed (${parts.join(', ')})`;
  const sample = cutOffSampleOf(error);
  if (sample) {
    line += sample.reasoningChars === 0
      ? '; no reasoning text came back'
      : `; its reasoning (${tokens(sample.reasoningChars)} characters) began ${JSON.stringify(sample.reasoningStart)}`
        + (sample.reasoningEnd ? ` and ended ${JSON.stringify(sample.reasoningEnd)}` : '');
    line += sample.answerChars === 0 ? '; no answer text' : `; its answer (${tokens(sample.answerChars)} characters) began ${JSON.stringify(sample.answerStart)}`;
  }
  return line;
}
