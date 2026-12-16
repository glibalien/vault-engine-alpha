import { parseYaml } from 'obsidian';

const BOM = '﻿';

/** A note's frontmatter, read from its text (a leading byte-order mark aside, as Engine reads it);
 *  nothing for a note with none, or none that reads. */
export function frontmatterIn(text: string): Record<string, unknown> {
  const block = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text.startsWith(BOM) ? text.slice(1) : text)?.[1];
  if (block === undefined) return {};
  try {
    const parsed: unknown = parseYaml(block);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
}
