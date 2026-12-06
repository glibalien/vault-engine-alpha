// The time a fact states (#773). Since #706 a memory drawn from a note is dated by that note, which
// is when the vault learned the fact, not when it became true: "left in early 2018" from a 2026
// note read as true since 2026. Owner's choices (2026-12-06): a memory whose source places it in
// time is dated by the first day of the period it states, and the wording is kept as written, so
// lists sort by the date and pages show "since early 2018", not an invented day. The memory sweeps
// give the wording (`true_since`), and the Engine's text pass reads it from a memory's own text.
// Both read it here, so they agree on what a time is.

export interface StatedTime {
  /** The time as written, trimmed: "early 2018", "July 2013", "2014". */
  readonly wording: string;
  /** The first day of the period it states (`YYYY-MM-DD`). */
  readonly day: string;
  /** The first day after that period (`YYYY-MM-DD`): a year's next January 1st, a month's next 1st. */
  readonly end: string;
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10,
  nov: 11, november: 11, dec: 12, december: 12,
};
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
/** "early", "mid", "late" and their hyphenated forms say where in the period, not another period. */
const PART = '(?:(?:early|mid|late)(?:\\s+|-))?';
const YEAR = '((?:19|20)\\d{2})';

const pad = (n: number): string => String(n).padStart(2, '0');

function validDay(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function period(year: number, month?: number, day?: number): { day: string; end: string } | null {
  if (month === undefined) return { day: `${year}-01-01`, end: `${year + 1}-01-01` };
  if (month < 1 || month > 12) return null;
  if (day === undefined) {
    return { day: `${year}-${pad(month)}-01`, end: month === 12 ? `${year + 1}-01-01` : `${year}-${pad(month + 1)}-01` };
  }
  if (!validDay(year, month, day)) return null;
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  return { day: `${year}-${pad(month)}-${pad(day)}`, end: next.toISOString().slice(0, 10) };
}

/** The forms a time may take, each whole: the reader for a wording given on its own, and the
 *  pieces `statedTimesIn` looks for after a preposition. Longest first. */
const FORMS: ReadonlyArray<{ pattern: string; read: (m: RegExpExecArray) => { day: string; end: string } | null }> = [
  // 2014-03-05, 2014-03
  { pattern: `${YEAR}-(\\d{2})-(\\d{2})`, read: m => period(Number(m[1]), Number(m[2]), Number(m[3])) },
  { pattern: `${YEAR}-(\\d{2})`, read: m => period(Number(m[1]), Number(m[2])) },
  // March 5, 2014 / March 5 2014
  { pattern: `${PART}${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+${YEAR}`, read: m => period(Number(m[3]), MONTHS[m[1]!.toLowerCase().replace('.', '')], Number(m[2])) },
  // 5 March 2014
  { pattern: `(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH}\\s+${YEAR}`, read: m => period(Number(m[3]), MONTHS[m[2]!.toLowerCase().replace('.', '')], Number(m[1])) },
  // early July 2013, July 2013
  { pattern: `${PART}${MONTH},?\\s+${YEAR}`, read: m => period(Number(m[2]), MONTHS[m[1]!.toLowerCase().replace('.', '')]) },
  // early 2018, mid-2018, 2014
  { pattern: `${PART}${YEAR}`, read: m => period(Number(m[1])) },
];

/**
 * Read a time given on its own ("early 2018", "July 2013", "2014-03-05"): its period's first day
 * and the first day after it. Null for anything else, a season or a quarter included.
 */
export function readStatedTime(text: string): StatedTime | null {
  const wording = text.trim().replace(/\s+/g, ' ');
  if (wording.length === 0 || wording.length > 40) return null;
  for (const form of FORMS) {
    const m = new RegExp(`^${form.pattern}$`, 'i').exec(wording);
    if (!m) continue;
    const read = form.read(m);
    return read === null ? null : { wording, ...read };
  }
  return null;
}

/** Every distinct year (1900–2099) a text names, as written or inside a date, in order. A text that
 *  names a year other than its stated time's ("from 2014 to 2018", "2014–2018") states a range or
 *  several times, which the backfill leaves alone (Codex, #801). */
export function yearsIn(text: string): number[] {
  const years = new Set<number>();
  for (const m of text.matchAll(/(?<!\d)((?:19|20)\d{2})(?!\d)/g)) years.add(Number(m[1]));
  return [...years];
}

/** Words that may follow a bare year and still leave it a time ("in 2014 as a lead", "in 2014, she"):
 *  any other lowercase word makes it a count ("in 2000 branches"). */
const AFTER_BARE_YEAR = new Set(['and', 'but', 'or', 'when', 'while', 'after', 'before', 'until', 'till', 'to', 'through',
  'as', 'at', 'with', 'for', 'on', 'by', 'from', 'in', 'the', 'a', 'an', 'she', 'he', 'they', 'we', 'it', 'i', 'you',
  'was', 'were', 'is', 'had', 'has', 'have', 'then', 'so', 'because', 'since', 'once', 'onward', 'onwards']);

const LEAD = '(?:as of|since|until|till|from|in|by|during|around|circa|early|mid|late)';

/**
 * The times a memory's own text states after a preposition ("As of 2020", "until early 2018",
 * "joined in July 2013", "in 2014"), each once, in the order they appear. A bare year followed by
 * a lowercase word other than a connective is a count, not a time ("in 2000 branches").
 */
export function statedTimesIn(text: string): StatedTime[] {
  const found = new Map<string, StatedTime>();
  const pieces = FORMS.map(form => form.pattern).join('|');
  const re = new RegExp(`\\b${LEAD}\\s+((?:${pieces}))(?=$|[^\\w-])`, 'gi');
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    const phrase = m[1]!;
    // A leading part ("early") belongs to the time; the lead word itself does not.
    const lead = m[0].slice(0, m[0].length - phrase.length).trim().toLowerCase();
    const wording = /^(early|mid|late)$/.test(lead) ? `${lead} ${phrase}` : phrase;
    const time = readStatedTime(wording) ?? readStatedTime(phrase);
    if (time === null) continue;
    if (/^(?:(?:early|mid|late)(?:\s+|-))?(?:19|20)\d{2}$/i.test(time.wording)) {
      const rest = text.slice(m.index + m[0].length);
      const word = /^\s*([A-Za-z]+)/.exec(rest)?.[1];
      const punctuated = /^\s*[,.;:)!?]/.test(rest);
      if (!punctuated && word !== undefined && /^[a-z]/.test(word) && !AFTER_BARE_YEAR.has(word)) continue;
    }
    const key = `${time.day}/${time.end}`;
    if (!found.has(key)) found.set(key, time);
  }
  return [...found.values()];
}
