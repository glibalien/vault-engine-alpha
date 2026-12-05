// Silent fallbacks (#757): paths that carry on with less instead of failing. Before, each one's
// only trace was a log line, so a broken key could go unnoticed for weeks (after #539 every Exa
// failure is answered by Bing). The Engine and the Curator each keep a record of them; this module
// is what both share, so they word them the same way: the vocabulary, how a failure's text is
// classified, how a record's rows group, and the line each group reads as. The Curator journal
// and curator-status show the lines, and so does the Engine's usage-report.

/** Where a fallback happened. Add a service here, and a line for it in `fallbackLine`. */
export const FALLBACK_SERVICES = [
  // Engine: a search provider failed and the next one answered, or none did.
  'web-search',
  // Engine: create-memory's merge check failed, so the memory was added without merging.
  'memory-consolidation',
  // Engine: a stored setting could not be read, so the built-in defaults served.
  'settings',
  // Curator: a wiki was built without its memories, because reading them failed.
  'wiki-memories',
  // Curator: a wiki home was built without its related-note leads (gap-fill), because reading them failed.
  'wiki-gap-fill',
  // Curator: a model setting matched no enabled model, so another model was used.
  'model-setting',
  // Curator (#770): a dossier's dry run could not read what recent web searches cost, so its
  // estimate used the default.
  'dossier-search-cost',
  // Curator (#770): a person's company's aliases could not be read, so web results were matched
  // by the company's name alone.
  'dossier-aliases',
  // Curator (#770, the #772 lookup): a dossier could not check whether its links name notes the
  // vault has, so those links were kept as written.
  'dossier-links',
] as const;
export type FallbackService = typeof FALLBACK_SERVICES[number];

/** One fallback, as it happened. */
export interface FallbackEvent {
  service: FallbackService;
  /** What failed: a provider (`exa`), a setting, a wiki's memories. */
  failed: string;
  /** What was used instead: a provider (`bing`), or a short phrase (`nothing`, `the home model`). */
  fallback: string;
  /** A short, stable reason (`HTTP 402`, `timeout`, `blocked`); see `classifyFailure`. */
  reason: string;
  /** True when it won't fix itself: a paid provider refusing the key or the credit, a setting that
   *  matches nothing. Shown as "needs attention". */
  attention: boolean;
  /** The failure's own text, cleaned by `cleanFailureDetail`. Never a query, a prompt or a note. */
  detail?: string | null;
}

/** What `fallback` says when no other provider answered a search. */
export const NO_FALLBACK = 'nothing';

/** HTTP answers from a paid provider that mean the key or its credit is the problem. */
const ATTENTION_STATUSES = new Set([401, 402, 403]);
const ATTENTION_WORDS = /\b(?:credits?|quota|insufficient|billing|payment required|key limit|invalid api key|unauthori[sz]ed|authentication)\b/i;

/**
 * A short reason for a failure's text, and whether it needs attention. `paid` says the failing
 * service bills a key (Exa, a model provider): only then do 401/402/403 and words about credit or
 * keys need attention. A free backup refusing a search (blocked) is passed as its own reason by the
 * caller, never classified from its text.
 */
export function classifyFailure(message: string, opts: { paid: boolean }): { reason: string; attention: boolean } {
  const status = httpStatusOf(message);
  const keyTrouble = opts.paid && ((status !== null && ATTENTION_STATUSES.has(status)) || ATTENTION_WORDS.test(message));
  if (status !== null) return { reason: `HTTP ${status}`, attention: keyTrouble };
  if (keyTrouble) return { reason: 'key or credit refused', attention: true };
  if (/time[d ]?\s?out|timeout|aborted/i.test(message)) return { reason: 'timeout', attention: false };
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|EPIPE|socket hang up|network|connect/i.test(message)) {
    return { reason: 'network error', attention: false };
  }
  return { reason: 'error', attention: false };
}

/** The HTTP status a failure's text names: "HTTP 402", "status 429", or an SDK's leading "403 …". */
function httpStatusOf(message: string): number | null {
  const match = /\bHTTP (\d{3})\b/i.exec(message)
    ?? /\bstatus(?: code)?:? (\d{3})\b/i.exec(message)
    ?? /^(\d{3})\b/.exec(message.trim());
  if (!match) return null;
  const status = Number(match[1]);
  return status >= 400 && status <= 599 ? status : null;
}

/** A failure's text fit to keep: addresses removed (a provider's key-management link names the
 *  key), whitespace collapsed, at most 300 characters. */
export function cleanFailureDetail(text: string): string {
  const clean = text.replace(/https?:\/\/\S+/g, '<url>').replace(/\s+/g, ' ').trim();
  return clean.length > 300 ? `${clean.slice(0, 299)}…` : clean;
}

/** Fallbacks of one kind over a span of time, as reports show them. */
export interface FallbackGroup {
  service: string;
  failed: string;
  reason: string;
  attention: boolean;
  count: number;
  first_at: string;
  last_at: string;
  /** What was used instead, with how many times each. */
  fell_back_to: Record<string, number>;
  /** The latest failure's own text. */
  detail: string | null;
  /** The group in a plain sentence. */
  line: string;
}

const SERVICE_LABELS: Record<string, string> = {
  'web-search': 'web search', 'memory-consolidation': 'memory merging', settings: 'settings',
  'wiki-memories': 'wiki memories', 'wiki-gap-fill': 'wiki leads', 'model-setting': 'model settings',
  'dossier-search-cost': 'dossier estimates', 'dossier-aliases': 'dossier aliases', 'dossier-links': 'dossier links',
};
/** A service in a few plain words, for a summary line ("wiki memories 30"). */
export function fallbackServiceLabel(service: string): string {
  return SERVICE_LABELS[service] ?? service;
}

const SEARCH_PROVIDER_NAMES: Record<string, string> = {
  exa: 'Exa', searxng: 'SearXNG', bing: 'Bing', duckduckgo: 'DuckDuckGo',
};
const providerName = (id: string): string => SEARCH_PROVIDER_NAMES[id] ?? id;
const times = (n: number): string => (n === 1 ? 'once' : `${n} times`);

/** A group in a plain sentence, e.g. "Web search: Exa failed 14 times (HTTP 402). Instead: Bing 12,
 *  DuckDuckGo 2." */
export function fallbackLine(group: Omit<FallbackGroup, 'line'>): string {
  const { failed, reason, count } = group;
  const instead = Object.entries(group.fell_back_to).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  switch (group.service) {
    case 'web-search': {
      const verb = reason === 'no results' ? 'found no results' : reason === 'blocked' ? 'refused the search' : 'failed';
      const answered = instead.map(([by, n]) => (by === NO_FALLBACK ? `no answer ${n}` : `${providerName(by)} ${n}`));
      return `Web search: ${providerName(failed)} ${verb} ${times(count)}${verb === 'failed' ? ` (${reason})` : ''}. Instead: ${answered.join(', ')}.`;
    }
    case 'memory-consolidation':
      return `Memory merging: ${failed} failed ${times(count)} (${reason}). Those memories were added without merging; replay-memory-consolidation can merge them later.`;
    case 'settings':
      return `Settings: ${failed} could not be read ${times(count)} (${reason}). The built-in defaults were used.`;
    case 'wiki-memories':
      return `Wiki builds: the memories for ${failed} could not be read ${times(count)} (${reason}). The wiki was built without them.`;
    case 'wiki-gap-fill':
      return `Wiki builds: the related-note leads for ${failed} could not be read ${times(count)} (${reason}). The home was built without them.`;
    case 'model-setting':
      return `Model settings: ${failed} matches no enabled model (seen ${times(count)}). ${capitalized(instead.map(([by]) => by).join(' or '))} was used instead.`;
    case 'dossier-search-cost':
      return `Dossier estimates: what recent web searches cost could not be read ${times(count)} (${reason}). The default estimate was used.`;
    case 'dossier-aliases':
      return `Dossiers: the aliases of ${failed} could not be read ${times(count)} (${reason}). Web results were matched by its name alone.`;
    case 'dossier-links':
      return `Dossiers: whether the links on ${failed} name notes the vault has could not be checked ${times(count)} (${reason}). Those links were kept as written.`;
    default:
      return `${group.service}: ${failed} failed ${times(count)} (${reason}). Used instead: ${instead.map(([by, n]) => `${by} ${n}`).join(', ')}.`;
  }
}

function capitalized(text: string): string {
  return text.length === 0 ? text : text[0]!.toUpperCase() + text.slice(1);
}

// ---- what both records share ------------------------------------------------------------------

// The Engine and the Curator each keep the record in a `fallback_events` table of their own
// database (this package knows no storage). A row counts the fallbacks of one kind in at most
// `FALLBACK_COALESCE_MS` from its `first_at`, so a failure repeated every second makes one row a
// minute; reports read rows by when they began.

/** How long a row keeps counting before the next fallback of its kind starts a new one. A row is
 *  complete once this has passed since its `first_at`: a report ending `settledUntil(now)` counts
 *  each fallback exactly once across consecutive reports, which the Curator's journal relies on
 *  when it reads the Engine's record. */
export const FALLBACK_COALESCE_MS = 60_000;
/** Rows older than this are deleted as new ones are written. */
export const FALLBACK_RETENTION_DAYS = 90;

/** The end of a report that only reads complete rows. */
export function settledUntil(now: Date = new Date()): string {
  return new Date(now.getTime() - 2 * FALLBACK_COALESCE_MS).toISOString();
}

/** One kind of fallback, as a record's query sums its rows: what failed, why, what was used
 *  instead, and the latest detail among those rows. */
export interface FallbackKindRow {
  service: string;
  failed: string;
  reason: string;
  fallback: string;
  attention: number | boolean;
  count: number;
  first_at: string;
  last_at: string;
  detail: string | null;
}

/** A record's kinds as groups by service, what failed and why; the ones needing attention first,
 *  then the most frequent. `limit` caps the groups. */
export function groupFallbacks(rows: readonly FallbackKindRow[], limit = 50): { groups: FallbackGroup[]; group_count: number } {
  const byKind = new Map<string, Omit<FallbackGroup, 'line'> & { detailAt: string }>();
  for (const row of rows) {
    const key = JSON.stringify([row.service, row.failed, row.reason]);
    const attention = row.attention === true || row.attention === 1;
    const group = byKind.get(key);
    if (!group) {
      byKind.set(key, {
        service: row.service, failed: row.failed, reason: row.reason, attention,
        count: row.count, first_at: row.first_at, last_at: row.last_at,
        fell_back_to: { [row.fallback]: row.count }, detail: row.detail, detailAt: row.detail === null ? '' : row.last_at,
      });
      continue;
    }
    group.attention ||= attention;
    group.count += row.count;
    if (row.first_at < group.first_at) group.first_at = row.first_at;
    if (row.last_at > group.last_at) group.last_at = row.last_at;
    group.fell_back_to[row.fallback] = (group.fell_back_to[row.fallback] ?? 0) + row.count;
    if (row.detail !== null && row.last_at >= group.detailAt) {
      group.detail = row.detail;
      group.detailAt = row.last_at;
    }
  }
  const groups = [...byKind.values()]
    .sort((a, b) => Number(b.attention) - Number(a.attention) || b.count - a.count || a.service.localeCompare(b.service))
    .slice(0, limit)
    .map(({ detailAt: _detailAt, ...group }) => ({ ...group, line: fallbackLine(group) }));
  return { groups, group_count: byKind.size };
}
