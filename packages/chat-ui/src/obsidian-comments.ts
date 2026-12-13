import { codeRanges } from './markdown-blocks.js';

/**
 * Markdown without the comments Obsidian hides in Reading view and Live Preview (#818): HTML comments
 * (`<!-- … -->`) and Obsidian's own (`%% … %%`), inline or over several lines. The suite writes HTML
 * comments into notes itself (a wiki page's `<!-- ve:live:… -->` markers, a rule or dossier line's
 * `<!-- memory:ID -->`), and the renderer never renders raw HTML, so without this a comment showed as
 * text.
 *
 * - **Code is code.** Where the code is comes from the renderer's own parser (`codeRanges`: fenced and
 *   indented blocks, inline spans), so a marker inside code stays and Markdown's rules for where code
 *   starts and ends (CRLF, tables, quotes, lists, a span over line breaks) are its, not a guess. A
 *   comment the parser saw as raw HTML holds no code, so an unclosed `<!--` hides what follows, as
 *   Obsidian does.
 * - **Escapes:** outside code a backslash before punctuation makes it text, so `\<!--` and `\%%` are no
 *   comment.
 * - **Lines are kept.** A comment over several lines leaves its line breaks, so a comment on its own
 *   line still parts the paragraphs around it.
 */

/** ASCII punctuation, which a backslash escapes in Markdown (`\<` is a `<`). */
const ESCAPABLE = /[!-/:-@[-`{-~]/;

interface Span { start: number; end: number; percent: boolean }

/** Where the comments are, given where the code is: each `<!-- … -->` or `%% … %%` that starts outside
 *  code and an escape (one never closed runs to the end). Linear: each marker is looked up again only
 *  once passed. */
function commentSpans(text: string, code: ReadonlyArray<{ start: number; end: number }>): Span[] {
  const spans: Span[] = [];
  const nextOf: Record<string, number> = { '<!--': -2, '%%': -2, '\\': -2 };
  const nextAfter = (marker: string, from: number): number => {
    let at = nextOf[marker]!;
    if (at !== -1 && at < from) at = nextOf[marker] = text.indexOf(marker, from);
    return at < 0 ? text.length : at;
  };
  let next = 0;
  let at = 0;
  while (at < text.length) {
    while (next < code.length && code[next]!.end <= at) next++;
    const range = code[next];
    if (range && range.start <= at) { at = range.end; continue; }
    if (text[at] === '\\' && at + 1 < text.length && ESCAPABLE.test(text[at + 1]!)) { at += 2; continue; }
    const percent = text.startsWith('%%', at);
    if (percent || text.startsWith('<!--', at)) {
      const close = percent ? '%%' : '-->';
      const end = text.indexOf(close, at + (percent ? 2 : 4));
      const stop = end < 0 ? text.length : end + close.length;
      spans.push({ start: at, end: stop, percent });
      at = stop;
      continue;
    }
    at = Math.min(nextAfter('<!--', at + 1), nextAfter('%%', at + 1), nextAfter('\\', at + 1), range?.start ?? text.length);
  }
  return spans;
}

/** The text with each span's characters but its line breaks replaced by a letter, offsets kept. A letter,
 *  not a space: four leading spaces would read as an indented code block, and a letter starts no
 *  Markdown structure and delimits no code span. */
function masked(text: string, spans: readonly Span[]): string {
  let out = '';
  let at = 0;
  for (const span of spans) {
    out += text.slice(at, span.start) + text.slice(span.start, span.end).replace(/[^\r\n]/g, 'x');
    at = span.end;
  }
  return out + text.slice(at);
}

const sameSpans = (a: readonly Span[], b: readonly Span[]): boolean =>
  a.length === b.length && a.every((span, i) => span.start === b[i]!.start && span.end === b[i]!.end);

export function withoutComments(text: string): string {
  if (!text.includes('<!--') && !text.includes('%%')) return text;
  let spans = commentSpans(text, codeRanges(text));
  // The parser knows HTML comments, not Obsidian's: a backtick inside a %% comment can pair with one
  // outside it and make code of what follows. So parse again with the %% comments blanked, until the
  // comments found no longer move (Codex, #819).
  for (let pass = 0; pass < 3 && spans.some(span => span.percent); pass++) {
    const again = commentSpans(text, codeRanges(masked(text, spans.filter(span => span.percent))));
    if (sameSpans(again, spans)) break;
    spans = again;
  }
  let out = '';
  let at = 0;
  for (const span of spans) {
    out += text.slice(at, span.start) + text.slice(span.start, span.end).replace(/[^\r\n]/g, '');
    at = span.end;
  }
  return out + text.slice(at);
}
