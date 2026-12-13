const EMBED_RE = /!\[\[([^\]\n]+)\]\]/g;
const WIKILINK_RE = /\[\[([^\]\n]+)\]\]/g;
const VAULT_PREFIX = 'vault://node/';
/** Fenced code blocks (``` or ~~~) and inline code spans, which may run over lines but not past a
 *  blank line (a paragraph's end): their text is never converted. */
const CODE_RE = /(```[\s\S]*?```|~~~[\s\S]*?~~~|`(?:[^`\n]|\n(?![ \t]*\n))*`)/g;

/**
 * A wikilink's parts, from what sits between its brackets: the note it opens and the text it shows.
 * `[[Note|the buyer]]` opens Note and shows its alias; `[[Note#Section]]` and `[[Note#^block]]` open
 * Note and show "Note" (#637: the alias was shown as part of the title, and so was the heading).
 * A link to a heading of the same note (`[[#Section]]`) opens nothing: its target is empty.
 */
export function wikilinkParts(inner: string): { target: string; text: string } {
  const bar = inner.indexOf('|');
  const written = (bar >= 0 ? inner.slice(0, bar) : inner).trim();
  const alias = bar >= 0 ? inner.slice(bar + 1).trim() : '';
  const hash = written.indexOf('#');
  const target = (hash >= 0 ? written.slice(0, hash) : written).trim();
  return { target, text: alias || target || written.replace(/^#\^?/, '') };
}

/** Square brackets and backslashes escaped, so a link's text can't end the link. */
const linkText = (text: string): string => text.replace(/[[\]\\]/g, c => `\\${c}`);

function toLink(inner: string, embed: boolean): string {
  const { target, text } = wikilinkParts(inner);
  if (!target) return linkText(text);
  // An embed shows its file: with include_embeds off nothing is inlined, so it is a link to the file.
  const shown = embed ? target.replace(/^.*\//, '') : text;
  return `[${linkText(shown)}](${VAULT_PREFIX}${encodeURIComponent(target)})`;
}

/** Convert [[Title]] into a markdown link with a custom vault:// scheme so react-markdown renders an <a>:
 *  aliases and headings as `wikilinkParts` reads them, and an embed (`![[file]]`) as a link to its file,
 *  never as an image. Code spans and fenced code blocks are left untouched: only plain-text segments
 *  are converted. */
export function wikilinksToMarkdownLinks(text: string): string {
  return text.split(CODE_RE)
    .map((seg, i) => (i % 2 === 1 ? seg : seg
      .replace(EMBED_RE, (_m, inner: string) => toLink(inner, true))
      .replace(WIKILINK_RE, (_m, inner: string) => toLink(inner, false))))
    .join('');
}

/** Decode a vault://node/<title> href back to its title, or null if it isn't one. */
export function parseVaultHref(href: string): string | null {
  if (typeof href !== 'string' || !href.startsWith(VAULT_PREFIX)) return null;
  try { return decodeURIComponent(href.slice(VAULT_PREFIX.length)); } catch { return null; }
}
