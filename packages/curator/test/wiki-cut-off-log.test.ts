import { afterEach, describe, expect, it, vi } from 'vitest';
import type OpenAI from 'openai';
import { UsageReporter } from '../src/usage-reporter.js';
import { OpenAiCompatLlmClient } from '../src/llm/openai-compat.js';
import { keepCutOffSample } from '../src/llm/cut-off-sample.js';
import { StructuredCallFailure, type LlmClient, type StructuredCallRequest, type WikiCallContext } from '../src/llm/types.js';
import { withWikiCallContext } from '../src/wiki-output-policy.js';
import { wikiCutOffLog } from '../src/wiki-cut-off-log.js';

const REQ: StructuredCallRequest = {
  model: 'deepseek/deepseek-v4.1-flash', maxTokens: 4000,
  system: 'SYS', user: 'EVIDENCE', toolName: 'emit_topology_plan', toolDescription: 'd', schema: { type: 'object' },
};

const PLANNER: WikiCallContext = {
  stage: 'planner', target: 'planner:0', attempt: 0, policyVersion: 1, maxTokens: 4000,
  configuration: { provider: 'openrouter', reasoningEffort: 'high' },
};

function cutOffCompletion(message: Record<string, unknown>) {
  return {
    id: 'gen-806', model: 'deepseek/deepseek-v4.1-flash-2026',
    choices: [{ message, finish_reason: 'length' }],
    usage: { prompt_tokens: 100, completion_tokens: 4000, completion_tokens_details: { reasoning_tokens: 3900 } },
  };
}

function adapterReturning(completion: unknown): LlmClient {
  const create = vi.fn().mockResolvedValue(completion);
  return new OpenAiCompatLlmClient({ chat: { completions: { create } } } as unknown as OpenAI, { provider: 'openrouter' });
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected promise to reject');
}

function reporterWith(recordUsage = vi.fn().mockResolvedValue(undefined)) {
  const reporter = new UsageReporter({ recordUsage }, { provider: 'openrouter', experiment: null, variant: null });
  reporter.setContext({ project: 'Project Atlas', runRef: 'run-806' });
  return { reporter, recordUsage };
}

const cutOffLines = (warn: { mock: { calls: unknown[][] } }) =>
  warn.mock.calls.map(call => String(call[0])).filter(line => line.includes('was cut off at its'));

afterEach(() => {
  vi.restoreAllMocks();
});

describe('wiki cut-off log (#806)', () => {
  it('logs a planner call cut off at its limit: the wiki, the stage and target, the model, the cap, the tokens and the sample', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { reporter, recordUsage } = reporterWith();
    const reasoning = `START_MARKER ${'Wait, maybe the timeline page should merge. '.repeat(100)}END_MARKER`;
    const llm = withWikiCallContext(reporter.wrap(adapterReturning(cutOffCompletion({ content: '{"actions":[{"op":', reasoning }))), PLANNER);

    const error = await rejectionOf(llm.structuredCall({ ...REQ, malformedOutputPolicy: 'fail-closed-redacted' }));

    expect(error).toBeInstanceOf(StructuredCallFailure);
    expect(error).toMatchObject({ reason: 'truncated' });
    const lines = cutOffLines(warn);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(new RegExp('^\\[curator\\] wiki "Project Atlas": the planner call for planner:0 was cut off at its '
      + '4,000-token output limit \\(stage=planner, target=planner:0, attempt=0, model=deepseek/deepseek-v4\\.1-flash, '
      + 'reported_model=deepseek/deepseek-v4\\.1-flash-2026, provider=openrouter, max_tokens=4000, reasoning_effort=high, '
      + 'output_tokens=4000, reasoning_tokens=3900, answer_bytes=18, finish_reason=length, request_id=gen-806, run=run-806, after_s=\\d+\\)'));
    expect(lines[0]).toContain(`; its reasoning (${reasoning.length.toLocaleString('en-US')} characters) began "START_MARKER Wait,`);
    expect(lines[0]).toMatch(/ and ended "[^"]*END_MARKER"; its answer \(18 characters\) began "\{\\"actions\\":\[\{\\"op\\":"$/);
    // The usage ledger still gets its row, and never the model's text.
    await vi.waitFor(() => expect(recordUsage).toHaveBeenCalledOnce());
    expect(JSON.stringify(recordUsage.mock.calls)).not.toContain('MARKER');
    expect(JSON.stringify(recordUsage.mock.calls)).not.toContain('timeline page');
  });

  it('names the budget the request carried, a page target and the attempt', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { reporter } = reporterWith();
    const page: WikiCallContext = { stage: 'page', target: 'node-123:rules', attempt: 1, policyVersion: 1, maxTokens: 4000,
      configuration: { provider: 'openrouter', reasoningEffort: null, reasoningBudget: 3000 } };
    const llm = withWikiCallContext(reporter.wrap(adapterReturning(cutOffCompletion({ content: null, reasoning: 'short' }))), page);

    await rejectionOf(llm.structuredCall({ ...REQ, toolName: 'emit_rule_check' }));

    const [line] = cutOffLines(warn);
    expect(line).toContain('the page call for node-123:rules was cut off');
    expect(line).toContain('stage=page, target=node-123:rules, attempt=1,');
    expect(line).toContain('reasoning_budget=3000,');
    expect(line).not.toContain('reasoning_effort=');
    expect(line).toMatch(/; its reasoning \(5 characters\) began "short"; no answer text$/);
  });

  it('names the default budget a Qwen call carried in place of its configured effort', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { reporter } = reporterWith();
    const home: WikiCallContext = { stage: 'home', attempt: 0, policyVersion: 1, maxTokens: 4000,
      configuration: { provider: 'openrouter', reasoningEffort: 'high' } };
    const llm = withWikiCallContext(reporter.wrap(adapterReturning(cutOffCompletion({ content: null, reasoning: 'r' }))), home);

    await rejectionOf(llm.structuredCall({ ...REQ, model: 'qwen/qwen3.7-plus', toolName: 'emit_wiki_sections' }));

    const [line] = cutOffLines(warn);
    expect(line).toContain('the home call was cut off');
    expect(line).toContain('max_tokens=4000, reasoning_budget=3000,');
    expect(line).not.toContain('reasoning_effort=');
  });

  it('says so when no sample was kept, naming the Anthropic adapter when the call went there', () => {
    const failure = new StructuredCallFailure('structured call failed (reason=truncated)',
      { input: 10, output: 4000, cacheRead: 0, cacheWrite: 0 }, 'truncated');
    const home: WikiCallContext = { stage: 'home', attempt: 0, policyVersion: 1, maxTokens: 4000,
      configuration: { provider: 'anthropic', reasoningEffort: null } };
    expect(wikiCutOffLog({ ...REQ, wikiContext: home }, failure, { wiki: 'Project Atlas' }))
      .toBe('[curator] wiki "Project Atlas": the home call was cut off at its 4,000-token output limit (stage=home, attempt=0, '
        + 'model=deepseek/deepseek-v4.1-flash, provider=anthropic, max_tokens=4000, output_tokens=4000); '
        + 'no reasoning sample: the Anthropic adapter keeps none');
    expect(wikiCutOffLog({ ...REQ, wikiContext: PLANNER }, failure))
      .toMatch(/^\[curator\] wiki build: the planner call for planner:0 was cut off .*; no reasoning sample was kept$/);
  });

  it('logs nothing for a call outside a wiki build, a wiki call that failed another way, or one that answered', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { reporter } = reporterWith();
    // A dossier, a memory sweep or any other call: no wiki context (dossiers log their own line).
    await rejectionOf(reporter.wrap(adapterReturning(cutOffCompletion({ content: null, reasoning: 'r' }))).structuredCall(REQ));
    // A wiki call whose answer wasn't JSON.
    const malformed = { choices: [{ message: { content: '{not json' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5 } };
    await rejectionOf(withWikiCallContext(reporter.wrap(adapterReturning(malformed)), PLANNER)
      .structuredCall({ ...REQ, malformedOutputPolicy: 'fail-closed-redacted' }));
    // A wiki call that answered.
    const answered = { choices: [{ message: { content: '{"actions":[]}' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5 } };
    await withWikiCallContext(reporter.wrap(adapterReturning(answered)), PLANNER).structuredCall(REQ);

    expect(cutOffLines(warn)).toEqual([]);
    expect(wikiCutOffLog(REQ, new StructuredCallFailure('cut', undefined, 'truncated'))).toBeUndefined();
    expect(wikiCutOffLog({ ...REQ, wikiContext: PLANNER }, new Error('truncated'))).toBeUndefined();
  });

  it('never changes how the call fails, even when the log line cannot be written', async () => {
    vi.spyOn(console, 'warn').mockImplementation((line: unknown) => {
      if (String(line).includes('was cut off at its')) throw new Error('log sink down');
    });
    const { reporter } = reporterWith();
    const failure = new StructuredCallFailure('synthesis output truncated', { input: 1, output: 4000, cacheRead: 0, cacheWrite: 0 }, 'truncated');
    keepCutOffSample(failure, { reasoning: 'thinking', content: null });
    const llm = withWikiCallContext(reporter.wrap({ structuredCall: async () => { throw failure; } }), PLANNER);

    await expect(llm.structuredCall(REQ)).rejects.toBe(failure);
  });
});
