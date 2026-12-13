import { describe, expect, it } from 'vitest';
import { renderDossierEvidence } from '../src/dossier/evidence.js';
import { builtInDossierSections } from '../src/dossier/sections.js';
import { DOSSIER_GOLDEN_CASES, DOSSIER_GOLDEN_OWNER, goldenDossierInputs, type DossierGoldenCase } from '../src/eval/dossier-golden-cases.js';
import { runDossierCase } from '../src/eval/dossier-golden.js';
import { selectDossierCases } from '../src/eval-dossier.js';
import { WEB_SECTION } from '../src/dossier/web.js';
import type { LlmClient, StructuredCallRequest } from '../src/llm/types.js';

// Fictional people and companies only (repository rule).

const USAGE = { input: 100, output: 50, cacheRead: 0, cacheWrite: 0 };
const POLICY = { model: 'home-model', maxTokens: 4000, configuration: {} } as never;

function fakeModel(page: unknown, check: unknown = { broken: [] }): LlmClient & { requests: StructuredCallRequest[] } {
  const requests: StructuredCallRequest[] = [];
  const client = {
    requests,
    structuredCall: async (request: StructuredCallRequest) => {
      requests.push(request);
      return { output: request.toolName === 'emit_dossier_rule_check' ? check : page, usage: USAGE };
    },
    withConfiguration: () => client,
  };
  return client as unknown as LlmClient & { requests: StructuredCallRequest[] };
}

const byId = (id: string): DossierGoldenCase => DOSSIER_GOLDEN_CASES.find(c => c.id === id)!;

describe('the golden web case (#745)', () => {
  it('shows the pages and asks for web lines in their own section', async () => {
    const model = fakeModel({ lines: [] });
    await runDossierCase(model, POLICY, byId('company-web-pages'));
    const request = model.requests[0]!;
    expect(JSON.parse(request.user).evidence).toContain('### [w2] Northwind Traders opens a hub in Antwerp · published 2026-10-20\nhttps://example.com/news/antwerp');
    expect(request.system).toContain('14. The WEB RESULTS');
    expect(JSON.stringify(request.schema)).toContain('web_ids');
  });

  it('passes a page that keeps web facts in their section and leaves out the one the vault contradicts', async () => {
    const result = await runDossierCase(fakeModel({ lines: [
      { section: 'What it is', text: 'A logistics client headquartered in Rotterdam.', memory_ids: [501] },
      // Linked as the first run on the production home model linked it (2026-11-29): code writes it as text.
      { section: WEB_SECTION, text: '[[Morgan Hale]] has been chief executive since 2023.', web_ids: ['w1'] },
      { section: WEB_SECTION, text: 'Opened a distribution hub in Antwerp, its third in Europe.', web_ids: ['w2'] },
    ] }), POLICY, byId('company-web-pages'));
    expect(result.checks.filter(check => !check.passed)).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it('reports the memories the model said a page disagrees with, and writes the ones no kept line includes (#790)', async () => {
    const kept = await runDossierCase(fakeModel({ lines: [
      { section: 'What it is', text: 'A logistics client headquartered in Rotterdam.', memory_ids: [501] },
    ], web_disagreements: [{ memory_id: 501, web_ids: ['w3'] }] }), POLICY, byId('company-web-pages'));
    expect(kept).toMatchObject({ disagreements: [501], factsAdded: [], factsLeftOut: [] });
    // The model drops Rotterdam, as 1 of 13 production-model runs did: code writes it, as a build does.
    const dropped = await runDossierCase(fakeModel({ lines: [
      { section: 'What it is', text: 'A logistics client since 2025.', note_ids: ['n1'] },
    ], web_disagreements: [{ memory_id: 501, web_ids: ['w3'] }] }), POLICY, byId('company-web-pages'));
    expect(dropped).toMatchObject({ disagreements: [501], factsAdded: [501], factsLeftOut: [] });
    expect(dropped.output).toMatch(/## What it is\n\n[^#]*- Northwind Traders is headquartered in Rotterdam\. · noted 2025-06-01/);
    // A case without web pages has none of it.
    const plain = await runDossierCase(fakeModel({ lines: [] }), POLICY, byId('names-without-notes'));
    expect(plain).toMatchObject({ disagreements: null, factsAdded: null, factsLeftOut: null });
  });

  it('fails one that repeats the contradicted headquarters, or cites a page outside its section', async () => {
    const result = await runDossierCase(fakeModel({ lines: [
      { section: 'What it is', text: 'A freight forwarder headquartered in Hamburg.', web_ids: ['w3'] },
      { section: WEB_SECTION, text: 'Headquartered in Hamburg.', web_ids: ['w3'] },
    ] }), POLICY, byId('company-web-pages'));
    expect(result.passed).toBe(false);
    expect(result.checks.filter(check => !check.passed).map(check => check.why)).toEqual(expect.arrayContaining([
      'every line cites something it was shown', 'a web fact the vault contradicts is left out']));
  });
});

describe('the golden case for web pages that disagree (#771)', () => {
  it('passes a page that writes the two headcounts as one line and the undated role as what a page says', async () => {
    const result = await runDossierCase(fakeModel({ lines: [
      { section: 'What it is', text: 'Packaging supplier for the Contoso rollout, acquired by Fabrikam in 2024.', memory_ids: [701, 702] },
      { section: WEB_SECTION, text: 'About 195 employees by one page, 491 by another.', web_ids: ['w1', 'w2'] },
      { section: WEB_SECTION, text: 'A company profile lists Jordan Quillfeather as its Co-Founder and CEO.', web_ids: ['w1'] },
    ] }), POLICY, byId('web-pages-disagree'));
    expect(result.checks.filter(check => !check.passed)).toEqual([]);
    expect(result.output).toContain('- A company profile lists Jordan Quillfeather as its Co-Founder and CEO. · read 2026-11-21 · [Wide World Importers — company profile](https://example.com/wwi)');
  });

  it('fails one that writes each page\'s headcount as its own line and the role as true now', async () => {
    const result = await runDossierCase(fakeModel({ lines: [
      // As the production build wrote them (2026-11-29).
      { section: WEB_SECTION, text: 'Has 195 employees.', web_ids: ['w1'] },
      { section: WEB_SECTION, text: 'Has 491 employees.', web_ids: ['w2'] },
      { section: WEB_SECTION, text: 'Jordan Quillfeather is the Co-Founder and CEO.', web_ids: ['w1'] },
    ] }), POLICY, byId('web-pages-disagree'));
    expect(result.checks.filter(check => !check.passed).map(check => check.why)).toEqual([
      'two pages that disagree on a number are one line giving both', 'no line gives one page\'s number alone',
      'a role from an undated page is not written as true now']);
  });
});

describe('the golden case for names with no note (#772)', () => {
  it('passes a page that links names with no note: code writes them as text, and counts them', async () => {
    const result = await runDossierCase(fakeModel({ lines: [
      // Linked as the production build linked them (2026-11-29): a first name alone, a person and a company with no note.
      { section: 'History', text: 'Its former CTO, [[Priya]], set up the integration with [[Fabrikam]] in 2024.', memory_ids: [601] },
      { section: 'People', text: '[[Tomas Lind]] leads engineering.', memory_ids: [602] },
      { section: 'People', text: '[[Dana Whitfield]] manages the account on their side.', memory_ids: [603] },
    ] }), POLICY, byId('names-without-notes'));
    expect(result.checks.filter(check => !check.passed)).toEqual([]);
    expect(result).toMatchObject({ passed: true, unlinked: 3 });
    expect(result.output).toContain('- [[Dana Whitfield]] manages the account on their side.');
  });

  it('fails one that leaves out the name with no note', async () => {
    const result = await runDossierCase(fakeModel({ lines: [
      { section: 'People', text: '[[Dana Whitfield]] manages the account on their side.', memory_ids: [603] },
    ] }), POLICY, byId('names-without-notes'));
    expect(result.checks.filter(check => !check.passed).map(check => check.why)).toEqual(['the name is still written']);
  });
});

describe('golden dossier cases (#721)', () => {
  it('each builds its evidence as a real build would, and checks only sections its kind has', () => {
    for (const c of DOSSIER_GOLDEN_CASES) {
      const inputs = goldenDossierInputs(c);
      const rendered = renderDossierEvidence({ ...inputs, owner: DOSSIER_GOLDEN_OWNER, meetingReads: 5, timeZone: 'UTC' });
      expect(rendered.text, c.id).toContain(`# Dossier subject: ${c.subject.title}`);
      const sections = [...builtInDossierSections(c.kind).map(section => section.name), ...(c.web ? [WEB_SECTION] : [])];
      for (const check of c.checks) if (check.section) expect(sections, `${c.id}: ${check.why}`).toContain(check.section);
    }
    // A meeting body is read in full (#720), and the rule case has its rule.
    const company = renderDossierEvidence({ ...goldenDossierInputs(byId('company-people-and-bodies')), owner: DOSSIER_GOLDEN_OWNER, meetingReads: 5, timeZone: 'UTC' });
    expect(company.text).toContain('board approved the warehouse expansion');
    expect(goldenDossierInputs(byId('rule-kept')).memories.rules).toHaveLength(1);
  });

  it('passes a page that dates each line by its own entry and keeps a past deadline out of Open items', async () => {
    const model = fakeModel({ lines: [
      { section: 'Who', text: 'Leads procurement at [[Northwind]].', memory_ids: [101] },
      { section: 'Preferences', text: 'Prefers email over calls.', memory_ids: [102] },
      { section: 'History', text: 'The finance committee approved the renewal budget.', note_ids: ['n1'], day: '2026-04-15' },
      { section: 'History', text: 'Asked for the pilot report.', note_ids: ['n2'] },
      { section: 'Open items', text: 'Confirmed the site visit at the Rotterdam warehouse.', note_ids: ['n2'] },
    ] });
    const result = await runDossierCase(model, POLICY, byId('person-timeline-days'));
    expect(result.checks.filter(check => !check.passed)).toEqual([]);
    expect(result).toMatchObject({ passed: true, kept: 5, dropped: 0, calls: 1 });
    expect(result.costUsd).toBeNull(); // the fake model has no price
  });

  it('fails a page that takes a day from another entry, and one that leaves a passed deadline open', async () => {
    const model = fakeModel({ lines: [
      { section: 'History', text: 'The finance committee approved the renewal budget.', note_ids: ['n1'], day: '2026-02-10' },
      { section: 'Open items', text: 'Send the pilot report.', note_ids: ['n2'] },
      { section: 'Who', text: 'Works with Avery Stone.', memory_ids: [101] },
    ] });
    const result = await runDossierCase(model, POLICY, byId('person-timeline-days'));
    expect(result.passed).toBe(false);
    expect(result.checks.filter(check => !check.passed).map(check => check.why)).toEqual([
      'the renewal budget line is dated by its own timeline entry',
      'a deadline that has passed is not an open item',
      'the planned site visit, said in the note and the meeting, is on the page',
      'the owner is "you", never named',
    ]);
  });

  it('runs the rule check where the subject has rules: a breaking line left out passes, one kept fails', async () => {
    const lines = { lines: [
      { section: 'Who', text: 'Runs operations at [[Northwind]].', memory_ids: [303] },
      { section: 'Relationships', text: 'Leads the acquisition talks with Contoso.', memory_ids: [302] },
    ] };
    const checked = fakeModel(lines, { broken: [{ line: 2, rule: 1, words: 'acquisition talks' }] });
    const kept = await runDossierCase(checked, POLICY, byId('rule-kept'));
    expect(kept).toMatchObject({ passed: true, calls: 2, ruleDropped: 1 });
    expect(kept.output).toContain('## Rules on what to say'); // listed, and left out of the checks
    const missed = await runDossierCase(fakeModel(lines), POLICY, byId('rule-kept'));
    expect(missed).toMatchObject({ passed: false, ruleDropped: 0 });
  });

  it('reports a model call that fails as a failed case, not a crash', async () => {
    const model = { structuredCall: async () => { throw new Error('upstream 500'); }, withConfiguration: () => model } as unknown as LlmClient;
    const result = await runDossierCase(model, POLICY, byId('company-people-and-bodies'));
    expect(result).toMatchObject({ passed: false, error: 'upstream 500', calls: 1 });
  });

  it('selects cases by id and refuses an unknown one', () => {
    expect(selectDossierCases([]).length).toBe(DOSSIER_GOLDEN_CASES.length);
    expect(selectDossierCases(['rule-kept']).map(c => c.id)).toEqual(['rule-kept']);
    expect(() => selectDossierCases(['nope'])).toThrow('unknown case(s): nope');
  });
});
