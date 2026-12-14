import type Database from 'better-sqlite3';
import { addCalendarDays, calendarDate, hostTimeZone, wikiTimeZone } from '../wiki/today.js';

/**
 * Days that follow today in a filter (#843): `$today`, `$today+7d`, `$today-1d`, wherever a field
 * is compared with a value (`eq`, `ne`, `gt`, `gte`, `lt`, `lte`).
 *
 * A filter saved with a fixed date is right on the day it was written and wrong after. These are
 * read as a day when the query runs, in the owner's time zone (`wikiTimeZone`), so "due before
 * today" means today on any day, for every caller: a saved view, a chat model, a bulk
 * `update-node`. The Engine is the one place they become a date. Clients send them as written.
 *
 * A value that only starts with `$` is text like any other (`$5 lunch`). One that is plainly meant
 * as a day and is not one of the three forms (`$tomorrow`, `$today+1w`) is refused, because
 * compared as text it would quietly match nothing.
 */

const RELATIVE_DAY = /^\$today(?:([+-])(\d{1,4})d)?$/;
/** Plainly meant as a day: `$today` or a word a caller reaches for in its place, as a whole word. */
const MEANT_AS_A_DAY = /^\$(?:today|tomorrow|yesterday|now|date|day)(?![A-Za-z])/i;

/** A value plainly meant as a day that is not one of the three forms. The message carries the
 *  `INVALID_PARAMS:` prefix the query builder's own refusals carry. */
export class UnknownRelativeDayError extends Error {
  constructor(readonly value: string) {
    super(`INVALID_PARAMS: "${value}" is not a day this filter can read. A day that follows today is written "$today", "$today+7d" or "$today-1d" (whole days only); any other day as a date, YYYY-MM-DD.`);
    this.name = 'UnknownRelativeDayError';
  }
}

/** The day a query read `$today` as, and the zone it was taken in. */
export interface RelativeDayUse {
  today: string;
  time_zone: string;
}

/** Reads the compared values of one query. Today is worked out once, at the first value that
 *  needs it, so every `$today` in a query is the same day. */
export class RelativeDays {
  private use: RelativeDayUse | null = null;

  constructor(private readonly db?: Database.Database, private readonly now: () => number = Date.now) {}

  /** A compared value as it is bound: one of the three forms as its date, anything else as given. */
  read(value: unknown): unknown {
    if (typeof value !== 'string' || !value.startsWith('$')) return value;
    const match = RELATIVE_DAY.exec(value);
    if (!match) {
      if (MEANT_AS_A_DAY.test(value)) throw new UnknownRelativeDayError(value);
      return value;
    }
    const shift = match[2] === undefined ? 0 : Number(match[2]) * (match[1] === '-' ? -1 : 1);
    return addCalendarDays(this.today().today, shift);
  }

  /** What `$today` was read as; null when the query held none. */
  used(): RelativeDayUse | null {
    return this.use;
  }

  private today(): RelativeDayUse {
    if (this.use === null) {
      const time_zone = this.zone();
      this.use = { today: calendarDate(this.now(), time_zone), time_zone };
    }
    return this.use;
  }

  /** The owner's zone; this host's for a query built with no database, or one with no settings yet. */
  private zone(): string {
    if (!this.db) return hostTimeZone();
    try { return wikiTimeZone(this.db); } catch { return hostTimeZone(); }
  }
}
