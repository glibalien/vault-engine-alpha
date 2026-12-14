// Charts on wiki pages (#550). Owner's choices (2026-12-13): code draws them, never the model,
// as Mermaid gantt charts that Obsidian renders. A timeline page's chart is read from the page's
// own dated entries, so it can't show a date the text doesn't; a project home's shows the coming
// due dates and meetings from the project's evidence. Each chart starts with `DRAWN_CHART_MARK`,
// so a later build finds it, takes it out of what a model reads, and draws it again.

import { marked, type Token, type Tokens } from 'marked';
import type { ThemedPageKind, TimelineItem } from './types.js';

/** The first line inside every chart code draws: a Mermaid comment, shown only in source mode. */
export const DRAWN_CHART_MARK = '%% vault-curator:';

/** The most entries a timeline page's chart shows: those nearest the build's day. */
export const TIMELINE_CHART_ROWS = 20;
/** The most coming items a home's chart shows. */
export const HOME_CHART_ROWS = 10;
const LABEL_CHARS = 56;

type GanttTag = 'done' | 'active' | 'crit';

export interface TimelineEntry {
  /** The `##` heading the entry sits under, or null before any. */
  readonly section: string | null;
  readonly start: string;
  /** The last day of a span, inclusive; null for a single day. */
  readonly end: string | null;
  /** The status word as written, lower-cased; null when the entry gives none. */
  readonly status: string | null;
  readonly label: string;
}

/** Remove the charts code drew. Everything else, other Mermaid blocks included, is left as written. */
export function withoutDrawnCharts(source: string): string {
  if (!source.includes(DRAWN_CHART_MARK)) return source;
  // The lexer reads Windows line ends as plain ones; so does this, so the check below holds.
  const markdown = lineEnds(source);
  const tokens = marked.lexer(markdown);
  // Every token keeps its source text, so this only fails on input the lexer normalized.
  if (tokens.map(token => token.raw).join('') !== markdown) return markdown;
  const kept: string[] = [];
  let removed = false;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (!isDrawnChart(token)) { kept.push(token.raw); continue; }
    removed = true;
    // The blank lines after a removed chart go with it.
    if (tokens[i + 1]?.type === 'space') i++;
  }
  if (!removed) return markdown;
  const text = kept.join('');
  return markdown.endsWith('\n') ? text.replace(/\n*$/, '\n') : text.replace(/\n+$/, '');
}

function isDrawnChart(token: Token): boolean {
  return token.type === 'code' && (token as Tokens.Code).lang?.trim() === 'mermaid'
    && (token as Tokens.Code).text.trimStart().startsWith(DRAWN_CHART_MARK);
}

/**
 * A written page with the chart its kind gets: a timeline page's dated entries, a stakeholder map's
 * relationships. A `relationships` block on a page of any other kind is taken out: it is data for a
 * chart, never text to show.
 */
export function withPageChart(body: string, kind: ThemedPageKind, today: string): string {
  if (kind === 'stakeholder-map') return withRelationshipChart(body);
  const text = takeRelationshipBlocks(body).text;
  return kind === 'timeline' ? withTimelineChart(text, today) : text;
}

// ---------------------------------------------------------------------------
// Timeline pages
// ---------------------------------------------------------------------------

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const ISO_DATE = '(\\d{4})-(\\d{2})-(\\d{2})';
const LONG_DATE = `${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})`;
const WEEKDAY = /^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+/i;
const LEADING_DATE = new RegExp(`^(?:${ISO_DATE}|${LONG_DATE})`, 'i');
// The end of a span: a full date, or only a day of the same month ("2026-11-10/11").
const SPAN_END = new RegExp(`^(?:\\s*(?:to|through|until|–|—|-|/)\\s*(?:${ISO_DATE}|${LONG_DATE})|[/–-](\\d{1,2})\\b(?![:/.-]\\d))`, 'i');
const TIME = /^(?:at\s+)?(?:\d{1,2}(?::\d{2})?\s*(?:[–—-]\s*\d{1,2}(?::\d{2})?\s*)?(?:am|pm)\b|\d{1,2}:\d{2}(?:\s*[–—-]\s*\d{1,2}:\d{2})?)(?:\s*(?:ET|CT|MT|PT|UTC|GMT|[ECMP][SD]T)\b)?/i;

/** Status words and how the chart shows them. Anything else is drawn plain. */
const STATUS_TAGS: Readonly<Record<string, GanttTag | null>> = {
  occurred: 'done', done: 'done', completed: 'done', complete: 'done', resolved: 'done', closed: 'done',
  held: 'done', happened: 'done', delivered: 'done', signed: 'done', shipped: 'done', released: 'done',
  launched: 'done', recorded: 'done', reported: 'done',
  agreed: 'active', scheduled: 'active', confirmed: 'active', booked: 'active', committed: 'active',
  planned: 'active', pending: 'active', 'in progress': 'active',
  overdue: 'crit', missed: 'crit', slipped: 'crit', late: 'crit', blocked: 'crit',
  proposed: null, tentative: null, expected: null, target: null, targeted: null, requested: null,
  estimated: null, milestone: null, superseded: null, cancelled: null, canceled: null, postponed: null,
};
const STATUS_WORDS = Object.keys(STATUS_TAGS).sort((a, b) => b.length - a.length);
// A status sits in brackets, parentheses or a code span: "(agreed)", "[Occurred]", "`[occurred]`".
const BRACKETED = /[[(`]+\s*([^[\]()`\n]{1,60}?)\s*[\])`]+/g;

/**
 * The dated entries of a timeline page: top-level list items whose text starts with a full date
 * (2026-12-14, or December 14, 2026; bold or not, after an optional weekday), with an optional
 * span end and the first status word the entry gives in brackets. Entries dated another way
 * ("12/8", "Early December", a date only in a heading) are left out.
 */
export function timelineEntries(body: string): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  let section: string | null = null;
  for (const token of marked.lexer(body)) {
    if (token.type === 'heading' && (token as Tokens.Heading).depth <= 2) {
      section = (token as Tokens.Heading).depth === 2 ? plainText((token as Tokens.Heading).text) : null;
      continue;
    }
    if (token.type !== 'list') continue;
    for (const item of (token as Tokens.List).items) {
      const entry = timelineEntry(item.raw.split('\n')[0] ?? '', section);
      if (entry) entries.push(entry);
    }
  }
  return entries;
}

function timelineEntry(line: string, section: string | null): TimelineEntry | null {
  const plain = plainText(line.replace(/^\s*[-*+]\s+(?:\[[ xX]\]\s+)?/, ''));
  let rest = plain.replace(WEEKDAY, '');
  const date = LEADING_DATE.exec(rest);
  const start = date && dateOf(date, 1);
  if (!date || !start) return null;
  rest = rest.slice(date[0].length);
  let end: string | null = null;
  const span = SPAN_END.exec(rest);
  if (span) {
    end = span[7] !== undefined ? sameMonthDay(start, Number(span[7])) : dateOf(span, 1);
    if (end !== null && end > start) rest = rest.slice(span[0].length);
    else end = null;
  }
  const status = statusOf(plain);
  return { section, start, end, status: status?.word ?? null, label: labelOf(rest, status?.text ?? null) };
}

/** A date from a match of ISO_DATE then LONG_DATE, starting at group `at`; null when not a real day. */
function dateOf(match: RegExpExecArray, at: number): string | null {
  const [year, month, day] = match[at] !== undefined
    ? [Number(match[at]), Number(match[at + 1]), Number(match[at + 2])]
    : [Number(match[at + 5]), MONTHS.indexOf((match[at + 3] ?? '').slice(0, 3).toLowerCase()) + 1, Number(match[at + 4])];
  return isoDay(year, month, day);
}

function validDay(day: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return match !== null && isoDay(Number(match[1]), Number(match[2]), Number(match[3])) === day;
}

function sameMonthDay(start: string, day: number): string | null {
  return isoDay(Number(start.slice(0, 4)), Number(start.slice(5, 7)), day);
}

function isoDay(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || month < 1 || month > 12 || day < 1) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

function statusOf(plain: string): { word: string; text: string } | null {
  for (const match of plain.matchAll(BRACKETED)) {
    const inside = (match[1] ?? '').toLowerCase();
    const word = STATUS_WORDS.find(candidate => new RegExp(`^${candidate}\\b`).test(inside));
    if (word) return { word, text: match[0] };
  }
  return null;
}

function labelOf(rest: string, statusText: string | null): string {
  let text = (statusText ? rest.replace(statusText, ' ') : rest).replace(/\s+([.,;:])/g, '$1');
  text = text.replace(/^[\s.,:;|)\]–—-]+/, '').replace(TIME, '').replace(/^[\s.,:;|)\]–—-]+/, '');
  // The entry's first clause names it; the rest is detail the page gives.
  const clause = text.split(/(?<=[a-z0-9)'"’])[.;](?:\s|$)|\s\(|\s[–—]\s/i)[0] ?? '';
  return shorten(clause.trim());
}

/**
 * A timeline page's chart, drawn from its dated entries: at most `TIMELINE_CHART_ROWS`, those
 * nearest `today`, in the page's order under its `##` headings. Null with fewer than two entries.
 */
export function timelineChart(entries: readonly TimelineEntry[], today: string): string | null {
  const usable = entries.filter(entry => entry.label !== '');
  if (usable.length < 2) return null;
  const distance = (entry: TimelineEntry) => Math.abs(dayNumber(entry.end !== null && entry.end < today ? entry.end : entry.start) - dayNumber(today));
  const chosen = new Set([...usable]
    .sort((a, b) => distance(a) - distance(b) || b.start.localeCompare(a.start))
    .slice(0, TIMELINE_CHART_ROWS));
  const rows = usable.filter(entry => chosen.has(entry));
  const lines: string[] = [];
  let section: string | null | undefined;
  for (const entry of rows) {
    if (entry.section !== section && entry.section !== null) lines.push(`  section ${ganttText(entry.section)}`);
    section = entry.section;
    const tag = entry.status === null ? null : STATUS_TAGS[entry.status] ?? null;
    const label = entry.status === 'cancelled' || entry.status === 'canceled' ? shorten(`${entry.label} (cancelled)`) : entry.label;
    lines.push(`  ${ganttTask(label)} :${ganttTiming(tag, entry.start, entry.end)}`);
  }
  const days = rows.flatMap(entry => [entry.start, entry.end ?? entry.start]).map(dayNumber);
  return ganttBlock(
    `${DRAWN_CHART_MARK} drawn from this page's dated entries at each build; edit the entries, not this chart`,
    Math.max(...days) - Math.min(...days), lines);
}

/**
 * A timeline page's body with its chart: any chart drawn before is replaced, and the new one goes
 * before the first `##` heading, or at the end when there is none. A page that has a Mermaid chart
 * of its own keeps it and gets none drawn.
 */
export function withTimelineChart(body: string, today: string): string {
  const page = withoutDrawnCharts(lineEnds(body));
  // A page with a Mermaid chart of its own (a requested page's writer may draw one) gets no second.
  if (hasMermaid(page)) return page;
  const chart = timelineChart(timelineEntries(page), today);
  return chart === null ? page : insertBeforeFirstSection(page, chart);
}

function insertBeforeFirstSection(body: string, block: string): string {
  const tokens = marked.lexer(body);
  if (tokens.map(token => token.raw).join('') !== body) return `${body.trimEnd()}\n\n${block}\n`;
  const at = tokens.findIndex(token => token.type === 'heading' && (token as Tokens.Heading).depth === 2);
  if (at === -1) return `${body.trimEnd()}\n\n${block}\n`;
  const before = tokens.slice(0, at).map(token => token.raw).join('').trimEnd();
  const after = tokens.slice(at).map(token => token.raw).join('');
  return before === '' ? `${block}\n\n${after}` : `${before}\n\n${block}\n\n${after}`;
}

// ---------------------------------------------------------------------------
// Project homes
// ---------------------------------------------------------------------------

/**
 * A project's dated tasks and meetings without the tasks already done. The Engine lists recently
 * done tasks in the timeline as past milestones whatever their due date, so one finished early
 * would show as still coming due (Codex, #830).
 */
export function openTimeline(evidence: {
  readonly signals_detail?: { readonly timeline: readonly TimelineItem[] };
  readonly tasks?: Readonly<Record<string, ReadonlyArray<{ readonly id: string }>>>;
}): TimelineItem[] {
  const done = new Set((evidence.tasks?.['done_recent'] ?? []).map(task => task.id));
  return (evidence.signals_detail?.timeline ?? []).filter(item => item.type !== 'task' || !done.has(item.id));
}

/**
 * The items a project home's chart shows: due dates and meetings from `today` on, at most
 * `HOME_CHART_ROWS`, soonest first. A request saves these, so a resumed one draws the same chart.
 */
export function chartedUpcoming(items: readonly TimelineItem[], today: string): TimelineItem[] {
  return items
    .map(item => ({ item, day: item.date.slice(0, 10), label: upcomingLabel(item) }))
    .filter(entry => validDay(entry.day) && entry.day >= today && entry.label !== '')
    .sort((a, b) => a.day.localeCompare(b.day) || a.label.localeCompare(b.label))
    .slice(0, HOME_CHART_ROWS)
    .map(({ item }) => ({ id: item.id, title: item.title, date: item.date, type: item.type }));
}

function upcomingLabel(item: TimelineItem): string {
  return shorten(plainText(item.title).replace(/^\d{4}-\d{2}-\d{2}\b[\s_:–—-]*/, '').trim());
}

/** A project home's chart of what is coming (`chartedUpcoming`); null with fewer than two items. */
export function upcomingChart(items: readonly TimelineItem[], today: string): string | null {
  const coming = chartedUpcoming(items, today);
  if (coming.length < 2) return null;
  const lines: string[] = [];
  for (const [type, heading] of [['meeting', 'Meetings'], ['task', 'Due']] as const) {
    const rows = coming.filter(item => item.type === type);
    if (rows.length === 0) continue;
    lines.push(`  section ${heading}`);
    for (const row of rows) lines.push(`  ${ganttTask(upcomingLabel(row))} :${ganttTiming(null, row.date.slice(0, 10), null)}`);
  }
  const days = coming.map(item => dayNumber(item.date.slice(0, 10)));
  return ganttBlock(`${DRAWN_CHART_MARK} the project's coming meetings and due dates, drawn at each build`,
    Math.max(...days) - Math.min(...days), lines);
}

/** A home's Now section with its chart after the text; any chart drawn before is replaced. */
export function withUpcomingChart(now: string, items: readonly TimelineItem[], today: string): string {
  const text = withoutDrawnCharts(now);
  const chart = upcomingChart(items, today);
  return chart === null ? text : `${text.trimEnd()}\n\n${chart}`;
}

// ---------------------------------------------------------------------------
// Stakeholder maps
// ---------------------------------------------------------------------------

/** The fenced block a stakeholder map's writer gives its relationships in; code turns it into a chart. */
export const RELATIONSHIPS_FENCE = 'relationships';
/** The most relationships a chart shows. */
export const RELATIONSHIP_CHART_EDGES = 12;
const NAME_CHARS = 80;
const RELATION_CHARS = 40;

export interface Relationship {
  readonly from: string;
  readonly relation: string;
  readonly to: string;
}

/**
 * A stakeholder map's body with its relationships drawn: the writer's `relationships` blocks are
 * taken out, and their lines (`Name | relationship | Name`) become a flowchart under the page's
 * `## Relationships` heading, or at its end when it has none. A line is drawn only when both names
 * appear in the page's text, at most `RELATIONSHIP_CHART_EDGES`, and a chart needs two. A chart
 * drawn before is replaced; a page with a Mermaid chart of its own keeps it and gets none drawn.
 */
export function withRelationshipChart(body: string): string {
  const { text, relationships } = takeRelationshipBlocks(withoutDrawnCharts(lineEnds(body)));
  if (hasMermaid(text)) return text;
  const chart = relationshipChart(groundedRelationships(relationships, text));
  if (chart === null) return text;
  const tokens = marked.lexer(text);
  if (tokens.map(token => token.raw).join('') !== text) return `${text.trimEnd()}\n\n${chart}\n`;
  const at = tokens.findIndex(token => token.type === 'heading' && (token as Tokens.Heading).depth === 2
    && /^relationships$/i.test(plainText((token as Tokens.Heading).text)));
  if (at === -1) return `${text.trimEnd()}\n\n${chart}\n`;
  const before = tokens.slice(0, at + 1).map(token => token.raw).join('').trimEnd();
  const after = tokens.slice(at + 1).map(token => token.raw).join('').replace(/^\n+/, '');
  return after === '' ? `${before}\n\n${chart}\n` : `${before}\n\n${chart}\n\n${after}`;
}

/** The relationships a writer gave, and the page without the blocks that gave them. */
export function takeRelationshipBlocks(source: string): { text: string; relationships: Relationship[] } {
  if (!source.includes('```')) return { text: source, relationships: [] };
  const body = lineEnds(source);
  const tokens = marked.lexer(body);
  if (tokens.map(token => token.raw).join('') !== body) return { text: source, relationships: [] };
  const relationships: Relationship[] = [];
  const kept: string[] = [];
  let removed = false;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.type !== 'code' || (token as Tokens.Code).lang?.trim().toLowerCase() !== RELATIONSHIPS_FENCE) { kept.push(token.raw); continue; }
    removed = true;
    for (const line of (token as Tokens.Code).text.split('\n')) {
      const relationship = relationshipLine(line);
      if (relationship) relationships.push(relationship);
    }
    if (tokens[i + 1]?.type === 'space') i++;
  }
  if (!removed) return { text: source, relationships };
  const text = kept.join('');
  return { text: body.endsWith('\n') ? text.replace(/\n*$/, '\n') : text.replace(/\n+$/, ''), relationships };
}

function relationshipLine(line: string): Relationship | null {
  // A link's alias pipe is not a field separator: links become the words they show first (Codex, #830).
  const parts = plainText(line.replace(/^\s*[-*+]\s+/, '')).split('|').map(part => plainText(part));
  if (parts.length !== 3) return null;
  const [from = '', relation = '', to = ''] = parts;
  if (!from || !relation || !to || from.toLowerCase() === to.toLowerCase()) return null;
  if (from.length > NAME_CHARS || to.length > NAME_CHARS) return null;
  return { from, relation: shortenTo(relation, RELATION_CHARS), to };
}

/** Lines whose two names both appear in the page's text, each pair once, at most the chart's share. */
function groundedRelationships(relationships: readonly Relationship[], page: string): Relationship[] {
  const text = ` ${comparable(plainText(page))} `;
  const seen = new Set<string>();
  const kept: Relationship[] = [];
  for (const relationship of relationships) {
    const key = `${comparable(relationship.from)}|${comparable(relationship.relation)}|${comparable(relationship.to)}`;
    if (seen.has(key)) continue;
    if (![relationship.from, relationship.to].every(name => text.includes(` ${comparable(name)} `))) continue;
    seen.add(key);
    kept.push(relationship);
    if (kept.length === RELATIONSHIP_CHART_EDGES) break;
  }
  return kept;
}

/** Lower case, punctuation as spaces: "Dana Whitfield's" holds "dana whitfield". */
function comparable(text: string): string {
  return text.toLowerCase().replace(/['’]s\b/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** A flowchart of `relationships`, each name once; null with fewer than two. */
export function relationshipChart(relationships: readonly Relationship[]): string | null {
  if (relationships.length < 2) return null;
  const ids = new Map<string, string>();
  const nodes: string[] = [];
  const id = (name: string): string => {
    const key = comparable(name);
    let found = ids.get(key);
    if (found === undefined) {
      found = `n${ids.size + 1}`;
      ids.set(key, found);
      nodes.push(`  ${found}["${flowText(name)}"]`);
    }
    return found;
  };
  const edges = relationships.map(r => `  ${id(r.from)} -->|"${flowText(r.relation)}"| ${id(r.to)}`);
  return ['```mermaid', `${DRAWN_CHART_MARK} drawn from the relationships the sources state, at each build; edit the page, not this chart`,
    'flowchart LR', ...nodes, ...edges, '```'].join('\n');
}

/**
 * The relationships a chart drawn by `relationshipChart` shows, as the block a writer gives them in,
 * so a rewrite of the page carries them forward. Text without such a chart is returned as it is.
 */
export function relationshipChartsAsBlocks(source: string): string {
  if (!source.includes(DRAWN_CHART_MARK)) return source;
  // The lexer reads Windows line ends as plain ones; so does this, so the check below holds (Codex, #830).
  const markdown = lineEnds(source);
  const tokens = marked.lexer(markdown);
  if (tokens.map(token => token.raw).join('') !== markdown) return markdown;
  return tokens.map(token => {
    if (!isDrawnChart(token)) return token.raw;
    const lines = (token as Tokens.Code).text.split('\n');
    if (!lines.some(line => line.trim() === 'flowchart LR')) return token.raw;
    const names = new Map<string, string>();
    for (const line of lines) {
      const node = /^\s*(n\d+)\["(.*)"\]$/.exec(line);
      if (node) names.set(node[1]!, node[2]!);
    }
    const rows = lines.flatMap(line => {
      const edge = /^\s*(n\d+) -->\|"(.*)"\| (n\d+)$/.exec(line);
      const from = edge && names.get(edge[1]!);
      const to = edge && names.get(edge[3]!);
      return edge && from && to ? [`${from} | ${edge[2]} | ${to}`] : [];
    });
    return rows.length === 0 ? token.raw : ['```' + RELATIONSHIPS_FENCE, ...rows, '```'].join('\n');
  }).join('');
}

function hasMermaid(markdown: string): boolean {
  return marked.lexer(markdown).some(token => token.type === 'code' && (token as Tokens.Code).lang?.trim() === 'mermaid');
}

/** Text a quoted flowchart label holds as plain words. */
function flowText(text: string): string {
  return text.replace(/<\/?[a-z][^<>]*>/gi, '').replace(/"/g, "'").replace(/[`|]/g, '').replace(/#/g, '').replace(/\s+/g, ' ').trim() || '…';
}

// ---------------------------------------------------------------------------
// Mermaid
// ---------------------------------------------------------------------------

function ganttBlock(mark: string, spanDays: number, lines: readonly string[]): string {
  // Day labels stop saying which year once a chart spans most of one.
  const axis = spanDays > 300 ? '%b %Y' : '%b %d';
  return ['```mermaid', mark, 'gantt', '  dateFormat YYYY-MM-DD', `  axisFormat ${axis}`, ...lines, '```'].join('\n');
}

function ganttTiming(tag: GanttTag | null, start: string, end: string | null): string {
  const days = end === null ? 0 : dayNumber(end) - dayNumber(start) + 1;
  const tags = [...(tag ? [tag] : []), ...(days === 0 ? ['milestone'] : [])];
  return [...tags, start, `${days}d`].join(', ');
}

// Words a gantt line may not start with: Mermaid would read a task named so as a statement.
const GANTT_KEYWORDS = /^(?:section|title|dateformat|axisformat|tickinterval|excludes|includes|todaymarker|weekday|weekend|inclusiveenddates|topaxis|accTitle|accDescr|click|displaymode)\b/i;

function ganttTask(label: string): string {
  const text = ganttText(label);
  // A zero-width space in front keeps such a name a task; it doesn't show.
  return GANTT_KEYWORDS.test(text) ? `​${text}` : text;
}

/** Text Mermaid's gantt reads as plain words: no colon (it ends a task's name), `#`, `;` or `%`. */
function ganttText(text: string): string {
  return text.replace(/<\/?[a-z][^<>]*>/gi, '').replace(/\s*:\s*/g, ' – ').replace(/;/g, ',').replace(/[#%]/g, '').replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ').trim() || '…';
}

function plainText(markdown: string): string {
  return markdown
    .replace(/!?\[\[([^\]|]*)\|([^\]]*)\]\]/g, '$2')
    .replace(/!?\[\[([^\]]*)\]\]/g, (_link, target: string) => target.replace(/#\^?/, ' › '))
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)/g, '')
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,;:!?]|$)/g, '$1$2')
    .replace(/<[^>\n]+>/g, match => (/^<\/?[a-z][^>]*>$/i.test(match) ? '' : match))
    .replace(/\s+/g, ' ')
    .trim();
}

function shorten(text: string): string {
  return shortenTo(text, LABEL_CHARS);
}

function shortenTo(text: string, chars: number): string {
  const clean = text.replace(/[\s.,;:–—-]+$/, '');
  if (clean.length <= chars) return clean;
  const cut = clean.slice(0, chars - 1).replace(/\s+\S*$/, '');
  return `${(cut || clean.slice(0, chars - 1)).replace(/[\s.,;:–—-]+$/, '')}…`;
}

/** Windows and old Mac line ends as plain ones, as the Markdown lexer reads them. */
function lineEnds(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

function dayNumber(day: string): number {
  return Math.round(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
}
