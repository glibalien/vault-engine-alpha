/**
 * What an answer that ran into its output limit looked like, for the server log only.
 *
 * A cut-off answer is rejected with closed diagnostics that never hold its text, and they could
 * not say why it ran on: on 2026-11-29 a production dossier call spent all 32,000 of its output
 * tokens reasoning and wrote no answer, and nothing kept what it was reasoning about. The sample
 * lives beside the error, never on it, so nothing that keeps or serializes a failure (the usage
 * ledger, capture records, request checkpoints, run records) can carry the text.
 */
export interface CutOffSample {
  /** The reasoning text the provider returned (OpenRouter's `reasoning`, else `reasoning_content`). */
  readonly reasoningChars: number;
  readonly reasoningStart: string;
  /** Empty when the whole reasoning fits in `reasoningStart`. */
  readonly reasoningEnd: string;
  readonly answerChars: number;
  readonly answerStart: string;
}

export const CUT_OFF_SAMPLE_CHARS = { reasoningStart: 1_000, reasoningEnd: 2_000, answerStart: 1_000 } as const;

const samples = new WeakMap<object, CutOffSample>();

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Keep the start and end of a cut-off message's reasoning and the start of its answer. Never throws. */
export function keepCutOffSample(error: object, message: unknown): void {
  try {
    const m = (typeof message === 'object' && message !== null ? message : {}) as
      { reasoning?: unknown; reasoning_content?: unknown; content?: unknown };
    const reasoning = text(m.reasoning) || text(m.reasoning_content);
    const answer = text(m.content);
    const { reasoningStart: head, reasoningEnd: tail, answerStart } = CUT_OFF_SAMPLE_CHARS;
    samples.set(error, {
      reasoningChars: reasoning.length,
      reasoningStart: reasoning.slice(0, head),
      reasoningEnd: reasoning.length > head + tail ? reasoning.slice(-tail) : reasoning.slice(head),
      answerChars: answer.length,
      answerStart: answer.slice(0, answerStart),
    });
  } catch { /* The sample is for the log; it never changes how the call fails. */ }
}

const count = (n: number): string => n.toLocaleString('en-US');

/** The sample as the tail of a server-log line: the reasoning's start and end, then the answer's start.
 *  Dossier and wiki-build failure lines share it, so both read the same. */
export function cutOffSamplePhrase(sample: CutOffSample): string {
  const reasoning = sample.reasoningChars === 0
    ? '; no reasoning text came back'
    : `; its reasoning (${count(sample.reasoningChars)} characters) began ${JSON.stringify(sample.reasoningStart)}`
      + (sample.reasoningEnd ? ` and ended ${JSON.stringify(sample.reasoningEnd)}` : '');
  const answer = sample.answerChars === 0
    ? '; no answer text'
    : `; its answer (${count(sample.answerChars)} characters) began ${JSON.stringify(sample.answerStart)}`;
  return reasoning + answer;
}

/** The sample kept for this failure, or for one it wraps (`cause`). */
export function cutOffSampleOf(error: unknown): CutOffSample | undefined {
  let current = error;
  for (let depth = 0; depth < 4 && typeof current === 'object' && current !== null; depth++) {
    const sample = samples.get(current);
    if (sample) return sample;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}
