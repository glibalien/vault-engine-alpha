import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';

/**
 * A Markdown text's top-level blocks, as the renderer parses them (#637): so a caller can cut the text
 * between blocks, or between a list's items or a table's rows, and never in the middle of one. A line
 * scan can't tell where a block ends when no blank line marks it (`## Tasks` straight above its list,
 * `Notes:` above `- one`); the parser can.
 */
export interface MarkdownBlock {
  /** The mdast type: `heading`, `paragraph`, `list`, `table`, `code`, `blockquote`, `definition`, … */
  readonly type: string;
  /** Character offsets into the text, end exclusive. */
  readonly start: number;
  readonly end: number;
  /** A list's items, or a table's rows with its header row first; otherwise empty. */
  readonly parts: readonly { readonly start: number; readonly end: number }[];
}

interface Positioned {
  type: string;
  children?: Positioned[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}

/** Built on first use, so a bundle that never cuts a note can drop the parser. */
let parser: ReturnType<typeof makeParser> | undefined;
function makeParser() { return unified().use(remarkParse).use(remarkGfm); }

const span = (node: Positioned): { start: number; end: number } | null => {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  return start === undefined || end === undefined ? null : { start, end };
};

export function markdownBlocks(text: string): MarkdownBlock[] {
  const root = (parser ??= makeParser()).parse(text) as unknown as Positioned;
  const blocks: MarkdownBlock[] = [];
  for (const node of root.children ?? []) {
    const at = span(node);
    if (!at) continue;
    const parts = node.type === 'list' || node.type === 'table'
      ? (node.children ?? []).flatMap(child => span(child) ?? [])
      : [];
    blocks.push({ type: node.type, ...at, parts });
  }
  return blocks;
}

/**
 * Where the text's code is, as the renderer parses it: every fenced or indented code block and every
 * inline code span, by character offsets (end exclusive), in order. `withoutComments` (#818) leaves
 * these alone, so it reads code exactly as Markdown does (CRLF, tables, quotes and lists included).
 */
export function codeRanges(text: string): Array<{ start: number; end: number }> {
  // A note is drawn again with the same text (a re-render, the preview and the full view), and a
  // parse costs as much as the renderer's own (a long GFM table takes seconds), so keep the last few.
  const cached = rangeCache.get(text);
  if (cached) return cached;
  const root = (parser ??= makeParser()).parse(text) as unknown as Positioned;
  const ranges: Array<{ start: number; end: number }> = [];
  const walk = (node: Positioned): void => {
    if (node.type === 'code' || node.type === 'inlineCode') {
      const at = span(node);
      if (at) ranges.push(at);
      return;
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(root);
  ranges.sort((a, b) => a.start - b.start);
  rangeCache.set(text, ranges);
  if (rangeCache.size > RANGE_CACHE_SIZE) rangeCache.delete(rangeCache.keys().next().value!);
  return ranges;
}

const RANGE_CACHE_SIZE = 8;
const rangeCache = new Map<string, Array<{ start: number; end: number }>>();

