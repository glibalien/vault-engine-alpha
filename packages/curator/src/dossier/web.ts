import { vaultOf, type Config } from '../config.js';
import type { CoreDeps } from '../core.js';
import { fieldValue, truncate } from '../evidence.js';
import { recordDossierReadFallback } from '../fallbacks.js';
import { isCalendarDay } from '../prompts/dossier.js';
import type { DossierKind, DossierShape } from '../prompts/dossier.js';
import type { WebSearchResult } from '../types.js';
import type { DossierSubject } from './evidence.js';

/**
 * Web search for a dossier (#745). Owner's decisions (2026-11-29): a company's dossier may search
 * the web; a person's only when their note links them to a company, and the search then sends
 * their name with that company, so a family member or a friend is never searched for. It is asked
 * for with `build-dossier`'s `web` argument, which a live build writes on the subject note as
 * `dossier_web: true` (and `web: false` removes), so nightly rebuilds and later builds search too.
 * Code keeps a result only when its title, snippet or page text holds the subject's full name and,
 * for a person, the name of a company their note links them to. What the kept pages say goes in
 * its own section, "From the web", each line citing its page; the vault wins where they disagree.
 * A dry run never searches: nothing is spent before the build.
 */

/** The subject note's field that asks for the web, set by a live build's `web` argument. */
export const DOSSIER_WEB_FIELD = 'dossier_web';
/** The one section a line resting on a web page may go in, after the vault's sections. */
export const WEB_SECTION = 'From the web';
/** At most this many of the person's companies are named in the guard (the first is in the query). */
const MAX_COMPANIES = 3;

/** True when the note's field asks for the web: YAML `true`, or the text "true". */
export function asksForWeb(raw: unknown): boolean {
  const value = fieldValue(raw);
  return value === true || (typeof value === 'string' && value.trim().toLowerCase() === 'true');
}

/** What the web section holds, for the model, by the subject's kind. */
export function webSectionGuide(kind: DossierKind): string {
  return kind === 'person'
    ? 'what public web pages say about them that the vault doesn\'t: their current role and employer, and public news about them.'
    : 'what public web pages say about it that the vault doesn\'t: its business, size, leadership and recent news.';
}

/** The note's sections with the web section last, for a build (or a golden case) that shows pages. A
 *  list that already names it (the `dossierSections` setting) keeps its own, with its own guide. */
export function withWebSection(shape: DossierShape, kind: DossierKind): DossierShape {
  if (shape.sections.some(section => section.name.toLowerCase() === WEB_SECTION.toLowerCase())) return { noun: shape.noun, sections: shape.sections };
  return { noun: shape.noun, sections: [...shape.sections, { name: WEB_SECTION, guide: webSectionGuide(kind) }] };
}

export interface DossierWebPlan {
  /** The build asks for the web: its `web` argument, else the note's field. */
  readonly wanted: boolean;
  /** It will search. */
  readonly on: boolean;
  /** Why it won't, when it was asked to. */
  readonly reason: string | null;
  readonly query: string | null;
  /** Each kept result must hold one of these: the subject's title or an alias. */
  readonly names: readonly string[];
  /** For a person: the companies their note links them to; a kept result must hold one too. */
  readonly companies: readonly string[];
  /** Whom the pages must be about, as the prompt says it: "Dana Whitfield at Northwind". */
  readonly who: string;
}

/** The names in a field's value: link targets (before any `|` or `#`, the file name of a path) and plain text. */
export function namesIn(raw: unknown): string[] {
  const value = fieldValue(raw);
  const items = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
  const names: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const links = [...item.matchAll(/\[\[([^\]]+)\]\]/g)].map(match => match[1]!);
    for (const text of links.length > 0 ? links : [item]) {
      const name = text.split('|')[0]!.split('#')[0]!.replace(/^.*\//, '').replace(/\.md$/i, '').trim();
      if (name !== '' && !names.some(seen => sameText(seen, name))) names.push(name);
    }
  }
  return names;
}

function sameText(a: string, b: string): boolean {
  return a.normalize('NFC').trim().toLowerCase() === b.normalize('NFC').trim().toLowerCase();
}

/** Whether this build searches, and with what: decided before anything is read or spent. */
export function dossierWebPlan(config: Pick<Config, 'vault'>, subject: Pick<DossierSubject, 'title' | 'kind' | 'node'>, wanted: boolean): DossierWebPlan {
  const names = [subject.title, ...namesIn(subject.node.fields?.['aliases'])].filter((name, index, all) =>
    all.findIndex(other => sameText(other, name)) === index);
  const off = (reason: string | null): DossierWebPlan => ({ wanted, on: false, reason, query: null, names, companies: [], who: subject.title });
  if (!wanted) return off(null);
  if (subject.kind !== 'person') return { wanted, on: true, reason: null, query: subject.title, names, companies: [], who: subject.title };
  const field = vaultOf(config).companyField;
  if (field === null) {
    return off('A person is searched for only with the company their note links them to, and the vault map names no company field.');
  }
  const companies = namesIn(subject.node.fields?.[field]).slice(0, MAX_COMPANIES);
  if (companies.length === 0) {
    return off(`A person is searched for only with the company their note links them to, and "${subject.title}" names none in ${field}.`);
  }
  return { wanted, on: true, reason: null, query: `${subject.title} ${companies[0]}`, names, companies,
    who: `${subject.title} at ${companies.join(' or ')}` };
}

/** One kept result, as the evidence shows it and a line cites it ("w2"). */
export interface DossierWebResult {
  readonly ref: string;
  readonly title: string;
  readonly url: string;
  /** The day the page was published, when the search gave one (YYYY-MM-DD). */
  readonly published: string | null;
  /** What the model reads: the snippet, then the fetched page cut at `webFetchCharCap` (the snippet
   *  alone when the page could not be read, or the page alone when it already holds the snippet). */
  readonly text: string;
  readonly truncated: boolean;
  /** The text's length in characters before the cut, when cut. */
  readonly originalChars: number | null;
}

export interface DossierWebSearch {
  readonly query: string;
  /** The kept results, in the search's order. */
  readonly results: readonly DossierWebResult[];
  /** Results the search gave with an http(s) address. */
  readonly found: number;
  /** Of those, the ones left out for not naming the subject (and, for a person, their company). */
  readonly leftOut: number;
  /** The search failed: why. The build goes on from the vault alone. */
  readonly failed: string | null;
  /** Results dropped to fit the Engine's capture limits. */
  readonly trimmed: number;
  /** The search provider that answered (`exa`, or a keyless backup, #539); null when the search failed. */
  readonly provider?: string | null;
}

/** Lower-cased, accents and punctuation folded to spaces, padded with a space at each end, so a
 *  name is found as whole words. */
function words(text: string): string {
  return ` ${text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
}

/** A company's legal ending, which a page often leaves out ("Northwind Traders, Inc." as "Northwind Traders"). */
const LEGAL_ENDING = / (?:inc|incorporated|llc|ltd|limited|corp|corporation|co|company|plc|gmbh|ag|sa|lp|llp)$/;

/** The ways a name can be written on a page, folded: itself, and a company's without its legal ending. */
function forms(name: string, company: boolean): string[] {
  const folded = words(name).trim();
  if (folded === '') return [];
  const bare = company ? folded.replace(LEGAL_ENDING, '') : folded;
  return [...new Set([folded, ...(bare.length >= 3 ? [bare] : [])])];
}

/** Whether a result is about the subject: it holds one of its names and, for a person, one of their companies. */
export function aboutSubject(text: string, names: readonly string[], companies: readonly string[], subjectIsCompany: boolean): boolean {
  const page = words(text);
  const holds = (list: readonly string[], company: boolean): boolean =>
    list.some(name => forms(name, company).some(form => page.includes(` ${form} `)));
  return holds(names, subjectIsCompany) && (companies.length === 0 || holds(companies, true));
}

/** A day from a search result's published date, when it is a real one. */
function publishedDay(published: string | undefined): string | null {
  const day = published?.trim().slice(0, 10) ?? '';
  return isCalendarDay(day) ? day : null;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A company's aliases, from its note when exactly one note has its title. Best effort. */
async function companyAliases(engine: Pick<CoreDeps['engine'], 'findNodesByExactTitle' | 'getNode'>, company: string): Promise<string[]> {
  try {
    const found = await engine.findNodesByExactTitle(company, 2);
    if (found.length !== 1) return [];
    const node = await engine.getNode(found[0]!.id, { includeEmbeds: false });
    return namesIn(node.fields?.['aliases']);
  } catch (error) {
    console.warn(`[curator] dossier: aliases of "${company}" unavailable: ${message(error)}`);
    recordDossierReadFallback('dossier-aliases', `"${company}"`, 'matched by its name alone', error);
    return [];
  }
}

/**
 * The search a build makes: one `web-search` through the Engine, the first `webFetchTop` results
 * read in full (`fetch-url`, each cut at `webFetchCharCap`), the rest by their snippets; then code
 * keeps the results about the subject. A failed search is no failed build: it says why and the
 * dossier is built from the vault. A page that can't be fetched keeps its snippet.
 */
export async function searchDossierWeb(engine: Pick<CoreDeps['engine'], 'webSearch' | 'fetchUrl' | 'findNodesByExactTitle' | 'getNode'>,
  config: Pick<Config, 'webSearchResults' | 'webFetchTop' | 'webFetchCharCap'>, plan: DossierWebPlan & { readonly query: string },
  subjectIsCompany: boolean): Promise<DossierWebSearch> {
  let raw: WebSearchResult[];
  let provider: string;
  try {
    ({ results: raw, provider } = await engine.webSearch(plan.query, config.webSearchResults));
  } catch (error) {
    return { query: plan.query, results: [], found: 0, leftOut: 0, failed: message(error).slice(0, 300), trimmed: 0, provider: null };
  }
  const valid = raw.filter(result => {
    try {
      const url = new URL(result.url);
      return url.protocol === 'http:' || url.protocol === 'https:';
    } catch { return false; }
  });
  const companies = [...plan.companies];
  for (const company of plan.companies) for (const alias of await companyAliases(engine, company)) companies.push(alias);
  const cap = Math.max(1, config.webFetchCharCap);
  const read = await Promise.all(valid.map(async (result, index) => {
    const snippet = (result.snippet ?? '').trim();
    let page = '';
    if (index < config.webFetchTop) {
      try {
        page = (await engine.fetchUrl(result.url)).content?.trim() ?? '';
      } catch {
        // The snippet stands.
      }
    }
    if (page === '') {
      const cut = snippet.length > cap;
      return { result, shown: cut ? truncate(snippet, cap) : snippet, truncated: cut, originalChars: cut ? snippet.length : null };
    }
    // The snippet stays beside the fetched page: it can hold what ties the result to the subject
    // when the page's readable text is navigation, or that passage falls past the cut (Codex, #765).
    const cut = page.length > cap;
    const pageShown = cut ? truncate(page, cap) : page;
    const withSnippet = snippet !== '' && !pageShown.includes(snippet);
    const shown = withSnippet ? `${snippet}\n\n${pageShown}` : pageShown;
    return { result, shown, truncated: cut, originalChars: cut ? (withSnippet ? snippet.length + 2 : 0) + page.length : null };
  }));
  const kept: DossierWebResult[] = [];
  for (const item of read) {
    if (!aboutSubject(`${item.result.title}\n${item.shown}`, plan.names, companies, subjectIsCompany)) continue;
    kept.push({ ref: `w${kept.length + 1}`, title: item.result.title.trim() || new URL(item.result.url).hostname, url: item.result.url,
      published: publishedDay(item.result.published), text: item.shown, truncated: item.truncated, originalChars: item.originalChars });
  }
  return { query: plan.query, results: kept, found: valid.length, leftOut: valid.length - kept.length, failed: null, trimmed: 0, provider };
}

/** What the dry run adds to the request for the web, in bytes, at most: every result's title, address
 *  and snippet, and the pages read in full at their cap (a character can be 4 bytes). */
export function webBytesBound(config: Pick<Config, 'webSearchResults' | 'webFetchTop' | 'webFetchCharCap'>): number {
  const perResult = 600; // heading, ref, title, address
  const snippet = 1_500 * 4; // the Engine's snippet cap, in characters
  const fetched = Math.min(config.webFetchTop, config.webSearchResults);
  // Every result keeps its snippet; a page read in full adds its text beside it.
  return config.webSearchResults * (perResult + snippet) + fetched * config.webFetchCharCap * 4 + 400;
}

/** The same, as the estimate takes it: pages of about a third of the cap, one byte a character. */
export function webBytesEstimate(config: Pick<Config, 'webSearchResults' | 'webFetchTop' | 'webFetchCharCap'>): number {
  const fetched = Math.min(config.webFetchTop, config.webSearchResults);
  return config.webSearchResults * (400 + 600) + fetched * Math.ceil(config.webFetchCharCap * 0.75) + 400;
}
