import { markdownBlocks, withoutComments, type MarkdownBlock } from '@vault/chat-ui/markdown';

/**
 * The start of a note's Markdown for the One note view's collapsed card (#637; owner, 2026-12-12: cut at
 * block boundaries). It used to be the first 6 lines left after stripping, so it could stop part way
 * through a table or a code block. Now it keeps whole blocks, as the renderer parses them (so `## Tasks`
 * straight above its list, with no blank line between, is two blocks): as many as `blocks` of them that
 * aren't headings, and it never ends on a heading. A list keeps its first `items` items and a table its
 * header and first `items` rows, cut at an item or row boundary, after which nothing more is kept. Link
 * reference and footnote definitions (`[guide]: https://…`, `[^1]: Source.`) from the part left out are
 * kept at the end, so a `[Docs][guide]` link or a `[^1]` in the kept part still renders as one. A link
 * definition shows nothing and a footnote shows only when the kept part cites it, so a part left out
 * that holds nothing else is not a cut.
 */

export const BODY_SNIPPET_BLOCKS = 3;
export const BODY_SNIPPET_ITEMS = 6;

/** Definitions, which show nothing where they are written: a link's, or a footnote's (shown in a list at
 *  the end, and only when something cites it). */
const isDefinition = (block: MarkdownBlock): boolean => block.type === 'definition' || block.type === 'footnoteDefinition';
/** Blocks that don't count toward the limit: headings (never shown last) and definitions. */
const isFree = (block: MarkdownBlock): boolean => block.type === 'heading' || isDefinition(block);

/** Where a list or table must end to keep `items` items or rows, or null when it fits. */
function capOf(block: MarkdownBlock, items: number): number | null {
  const keep = block.type === 'list' ? items : block.type === 'table' ? items + 1 : null;
  return keep !== null && block.parts.length > keep ? block.parts[keep - 1]!.end : null;
}

/** The text up to `end`, then the definitions that come after it, each its own block: a line straight
 *  after a footnote would read as more of it. */
function excerpt(text: string, blocks: readonly MarkdownBlock[], end: number): string {
  const kept = text.slice(0, end).trimEnd();
  const definitions = blocks.filter(block => isDefinition(block) && block.start >= end)
    .map(block => text.slice(block.start, block.end));
  return [kept, ...definitions].filter(part => part !== '').join('\n\n');
}

export function snippetMarkdown(text: string, limits: { readonly blocks: number; readonly items: number } =
  { blocks: BODY_SNIPPET_BLOCKS, items: BODY_SNIPPET_ITEMS }): { readonly text: string; readonly cut: boolean } {
  // Comments are hidden (#818), so a block of comments alone (a wiki page's live-section markers) is none.
  text = withoutComments(text);
  const blocks = markdownBlocks(text);
  let shown = 0;
  let kept = 0;
  for (const [i, block] of blocks.entries()) {
    if (kept >= limits.blocks) break;
    if (!isFree(block)) {
      kept++;
      const cap = capOf(block, limits.items);
      if (cap !== null) return { text: excerpt(text, blocks, cap), cut: true };
    }
    shown = i + 1;
  }
  // Never end on a heading, nor on the definitions after one (excerpt() adds them back).
  while (shown > 0 && isFree(blocks[shown - 1]!)) shown--;
  // A note of headings alone shows its first.
  const end = (shown > 0 ? blocks[shown - 1] : blocks.find(block => block.type === 'heading'))?.end ?? 0;
  const cut = blocks.some(block => block.start >= end && !isDefinition(block));
  return { text: excerpt(text, blocks, end), cut };
}
