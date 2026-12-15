import { describe, expect, it } from "vitest";
import { isRelativeDay, relativeDayLabel, relativeDayOffset, relativeDayToken } from "../src/relative-days.js";
import * as queryCore from "../src/index.js";

/** The three forms a filter may hold, and what is not one. Engine reads them (#843); here they are
 *  only recognised and put into words. */
const FORMS: Array<[text: string, is: boolean]> = [
  ["$today", true],
  ["$today+1d", true],
  ["$today+7d", true],
  ["$today-1d", true],
  ["$today-30d", true],
  ["$today+0d", true],
  ["$today+365d", true],
  ["today", false],
  ["$Today", false],
  ["$today+7", false],
  ["$today + 7d", false],
  ["$today+7w", false],
  ["$today+1d ", false],
  ["$tomorrow", false],
  ["2026-12-30", false],
  ["", false],
];

describe("days that follow today, as a view shows them (#814, #843)", () => {
  it.each(FORMS)("%j is one: %j", (text, is) => {
    expect(isRelativeDay(text)).toBe(is);
    expect(relativeDayLabel(text) !== null).toBe(is);
  });

  it("reads as words for a chip", () => {
    expect(["$today", "$today+0d", "$today+1d", "$today-1d", "$today+7d", "$today-30d", "2026-12-30"].map(relativeDayLabel))
      .toEqual(["today", "today", "tomorrow", "yesterday", "today + 7 days", "today − 30 days", null]);
    expect(isRelativeDay(7)).toBe(false);
    expect(isRelativeDay(null)).toBe(false);
  });

  it("works out no date here: that is Engine's, so nothing that does is exported", () => {
    expect(Object.keys(queryCore).filter(name => /relativeDay|RelativeDays/i.test(name)).sort())
      .toEqual(["isRelativeDay", "relativeDayLabel", "relativeDayOffset", "relativeDayToken"]);
  });

  it("writes and reads a count of days from today, for the date editor (#846)", () => {
    expect([0, 1, -1, 7, -30, 9999].map(relativeDayToken)).toEqual(["$today", "$today+1d", "$today-1d", "$today+7d", "$today-30d", "$today+9999d"]);
    for (const n of [0, 1, -1, 7, -30, 9999]) expect(relativeDayOffset(relativeDayToken(n))).toBe(n);
    expect(["$today+0d", "$today-0d", "2026-12-30", "", null, 7].map(relativeDayOffset)).toEqual([0, 0, null, null, null, null]);
    for (const bad of [0.5, 10000, -10000, Number.NaN]) expect(() => relativeDayToken(bad)).toThrow(RangeError);
    // Every token it writes is one Engine reads.
    expect([0, 1, -1, 9999].map(relativeDayToken).every(isRelativeDay)).toBe(true);
  });
});
