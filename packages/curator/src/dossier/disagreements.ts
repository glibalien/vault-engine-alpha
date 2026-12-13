// Vault facts a web page disagrees with, and whether the page kept them (#790).
//
// Rule 14 says the vault wins where a web page disagrees: write the vault's fact in its own section,
// leave the page's version out. The golden case `company-web-pages` (vault: headquartered in
// Rotterdam; one page: Hamburg) still lost the vault's fact from the whole page in 1 of 13 runs on
// the production home model after #791's rewording (6 of 20 before it), and nothing on the page
// showed it. Code can't tell that a page contradicts a fact (it only sees words), so the model,
// which already decides the vault wins, names each memory a page disagrees with in
// `web_disagreements` (owner, 2026-12-12), and code checks that each one's fact is on a line the
// page keeps. One that isn't, code writes itself (owner, the same day: "add the missing fact"):
// the memory as written, citing it, in the page's first section (where a contradicted identity
// fact, a headquarters or a role, goes), before the rule check, which reads it as it reads the
// model's lines. The Log names what code added, and any fact still missing after that.
import type { DossierLineOutput } from '../prompts/dossier.js';
import type { Memory } from '../types.js';
import { renderDossierLines, type DossierLineInput } from './page.js';
import { isPastFact } from './past.js';

/** A memory the model says a web page disagrees with, and the pages that do. */
export interface DossierDisagreement {
  readonly memory_id: number;
  readonly web_ids: readonly string[];
}

const unbracketed = (id: string): string => id.trim().replace(/^\[\s*/, '').replace(/\s*\]$/, '').trim();

/** The model's `web_disagreements`, read leniently as its lines are (the schema only advises on the
 *  OpenAI-compatible path): "m501" or "[m501]" for a memory, "[w3]" for a page; one entry per memory. */
export function parseDossierDisagreements(output: unknown): DossierDisagreement[] {
  const raw = output !== null && typeof output === 'object' ? (output as { web_disagreements?: unknown }).web_disagreements : undefined;
  if (!Array.isArray(raw)) return [];
  const pages = new Map<number, Set<string>>();
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object') continue;
    const { memory_id: memory, web_ids: web } = entry as { memory_id?: unknown; web_ids?: unknown };
    const id = typeof memory === 'number' ? memory : typeof memory === 'string' ? Number(unbracketed(memory).replace(/^m/i, '')) : NaN;
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    const refs = pages.get(id) ?? new Set<string>();
    for (const ref of Array.isArray(web) ? web : web === undefined || web === null ? [] : [web]) {
      if (typeof ref === 'string' && unbracketed(ref) !== '') refs.add(unbracketed(ref).toLowerCase());
    }
    pages.set(id, refs);
  }
  return [...pages].map(([memory_id, refs]) => ({ memory_id, web_ids: [...refs] }));
}

/** A memory a web page disagrees with, and the pages that do (the ones the build showed). */
export interface VaultFact {
  readonly memory: Memory;
  readonly web_ids: readonly string[];
}
/** A listed memory no line on the page cites. */
export type VaultFactLeftOut = VaultFact;
/** A listed memory code wrote a line for, and that line. */
export interface AddedVaultFact extends VaultFact {
  readonly line: DossierLineOutput;
}

/** The memories the lines cite that the page keeps (a line it drops holds no fact). */
function keptMemoryIds(lines: readonly DossierLineOutput[], lineInput: DossierLineInput): Set<number> {
  return new Set(renderDossierLines({ ...lineInput, lines }).flatMap(entry => lines[entry.index]!.memory_ids));
}

/** The listed memory, when code may write or name its fact: the build showed it and it is live (a
 *  page that disagrees with a past fact may be right). */
function listedFact(entry: DossierDisagreement, lineInput: DossierLineInput): VaultFact | null {
  const memory = lineInput.memories.get(entry.memory_id);
  if (!memory || isPastFact(memory)) return null;
  return { memory, web_ids: entry.web_ids.filter(ref => lineInput.web?.has(ref) ?? false) };
}

/**
 * The model's lines plus one of code's for each listed memory no kept line cites: the memory as
 * written, citing only it, in the page's first section that isn't the web section. Runs before the
 * rule check, so a rule on what may be said still leaves such a line out. With no section to put it
 * in, nothing is added and the fact is named as left out after.
 */
export function addMissingVaultFacts(input: {
  readonly disagreements: readonly DossierDisagreement[];
  readonly lines: readonly DossierLineOutput[];
  readonly lineInput: DossierLineInput;
}): { readonly lines: readonly DossierLineOutput[]; readonly added: readonly AddedVaultFact[] } {
  const web = input.lineInput.webSection?.toLowerCase();
  const section = input.lineInput.sections.find(name => name.toLowerCase() !== web);
  if (input.disagreements.length === 0 || section === undefined) return { lines: input.lines, added: [] };
  const kept = keptMemoryIds(input.lines, input.lineInput);
  const added = input.disagreements.flatMap((entry): AddedVaultFact[] => {
    const fact = listedFact(entry, input.lineInput);
    return fact && !kept.has(fact.memory.id)
      ? [{ ...fact, line: { section, text: fact.memory.content, memory_ids: [fact.memory.id], note_ids: [] } }] : [];
  });
  return { lines: [...input.lines, ...added.map(fact => fact.line)], added };
}

/** The added facts the page writes: their line got past the rule check and the page keeps it. One the
 *  rule check left out is counted there, as a rule break, not as written. */
export function writtenVaultFacts(added: readonly AddedVaultFact[], shown: readonly DossierLineOutput[],
  lineInput: DossierLineInput): VaultFact[] {
  const kept = new Set(shown);
  return added.filter(fact => kept.has(fact.line) && renderDossierLines({ ...lineInput, lines: [fact.line] }).length === 1)
    .map(({ memory, web_ids }) => ({ memory, web_ids }));
}

/**
 * The listed memories whose fact is still on no kept line, after code added its own lines (only
 * when the page had no section to put one in, or the memory's text was empty). Left alone: a memory
 * the build didn't show (the model named a number it wasn't given), a past fact (it is no longer
 * true, so a page that disagrees may be right), and a memory whose line the rule check left out (a
 * rule on what may be said kept it off the page on purpose). `lines` are the lines the rule check
 * read (the model's and code's); `shown` are those it kept, the same objects.
 */
export function vaultFactsLeftOut(input: {
  readonly disagreements: readonly DossierDisagreement[];
  readonly lines: readonly DossierLineOutput[];
  readonly shown: readonly DossierLineOutput[];
  readonly lineInput: DossierLineInput;
}): VaultFactLeftOut[] {
  if (input.disagreements.length === 0) return [];
  const kept = keptMemoryIds(input.shown, input.lineInput);
  const shown = new Set(input.shown);
  const ruledOut = new Set(input.lines.filter(line => !shown.has(line)).flatMap(line => line.memory_ids));
  return input.disagreements.flatMap(entry => {
    const fact = listedFact(entry, input.lineInput);
    return fact && !kept.has(fact.memory.id) && !ruledOut.has(fact.memory.id) ? [fact] : [];
  });
}

/** How many facts the Log quotes; the rest are counted. */
const QUOTED = 3;

const quoted = (text: string): string => {
  const one = text.replace(/\s+/g, ' ').trim();
  return JSON.stringify(one.length > 80 ? `${one.slice(0, 79).trimEnd()}…` : one);
};

/** 'memory 501 ("…"), memory 502 ("…"), and 2 more'. */
function namedFacts(facts: readonly VaultFact[]): string {
  const named = facts.slice(0, QUOTED).map(entry => `memory ${entry.memory.id} (${quoted(entry.memory.content)})`);
  return `${named.join(', ')}${facts.length > QUOTED ? `, and ${facts.length - QUOTED} more` : ''}`;
}

const facts = (n: number): string => `${n} vault ${n === 1 ? 'fact' : 'facts'}`;

/** '; code wrote 1 vault fact a web page disagrees with, which no line included: memory 501 ("…")', or nothing. */
export function addedPhrase(added: readonly VaultFact[]): string {
  return added.length === 0 ? '' : `; code wrote ${facts(added.length)} a web page disagrees with, which no line included: ${namedFacts(added)}`;
}

/** '; a web page disagrees with 1 vault fact that no line includes: memory 501 ("…")', or nothing. */
export function leftOutPhrase(left: readonly VaultFactLeftOut[]): string {
  return left.length === 0 ? '' : `; a web page disagrees with ${facts(left.length)} that no line includes: ${namedFacts(left)}`;
}
