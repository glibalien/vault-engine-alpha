import { wikilinkParts } from '@vault/chat-ui/markdown';

/** A `[[wikilink]]` in a note's text: where it is, the note it opens and what it shows. */
export interface NoteLink {
  readonly from: number;
  readonly to: number;
  /** Where it goes, as written: the note and any `#heading` or `#^block` part, without the alias.
   *  Opening it goes there; looking the note up drops the part (Obsidian's getLinkpath). */
  readonly link: string;
  /** The note it opens, without a `#heading` or `^block` part. */
  readonly target: string;
  /** What it shows: its alias, or what is written. */
  readonly label: string;
}

const WIKILINK = /\[\[([^\]\n]+)\]\]/g;

/**
 * The wikilinks in `text`, which starts at `offset` in the note (#564). Embeds (`![[file]]`) are not
 * links, and a link to a heading of the same note (`[[#Heading]]`) names no other note. Whether a
 * match is a link at all (and not code, frontmatter or a comment) is the editor's syntax tree's to
 * say: the caller asks it.
 */
export function noteLinks(text: string, offset = 0): NoteLink[] {
  const links: NoteLink[] = [];
  for (const m of text.matchAll(WIKILINK)) {
    const at = m.index ?? 0;
    if (text[at - 1] === '!') continue;
    const inner = m[1] ?? '';
    const { target, text: label } = wikilinkParts(inner);
    if (target === '') continue;
    const bar = inner.indexOf('|');
    const link = (bar >= 0 ? inner.slice(0, bar) : inner).trim();
    links.push({ from: offset + at, to: offset + at + m[0].length, link, target, label });
  }
  return links;
}

/** Whether a selection range touches a link: then the editor shows its source, to be edited. */
export function touches(link: Pick<NoteLink, 'from' | 'to'>, ranges: ReadonlyArray<{ from: number; to: number }>): boolean {
  return ranges.some(range => range.from <= link.to && range.to >= link.from);
}
