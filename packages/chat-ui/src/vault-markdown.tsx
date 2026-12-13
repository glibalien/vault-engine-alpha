import Markdown, { defaultUrlTransform, type Options } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { PreviewRef } from './preview-ref.js';
import { wikilinksToMarkdownLinks, parseVaultHref } from './chat-wikilinks.js';
import { useRenderVaultLink } from './vault-links.js';
import { withoutComments } from './obsidian-comments.js';

/**
 * A note's or a message's Markdown, as one renderer for chat and the board's One note view (#637):
 * GFM (tables, task lists with read-only boxes, strikethrough), safe links, [[wikilinks]] as preview
 * buttons (aliases and headings read as Obsidian reads them, an embed as a link to its file), and the
 * Obsidian syntax plain Markdown lacks: callouts, `==highlights==` and `#tags`. Comments are hidden, as
 * Obsidian hides them (`withoutComments`, #818); any other raw HTML in the text is never rendered
 * (react-markdown's default) and shows as text.
 */

type Plugin = NonNullable<Options['remarkPlugins']>[number];

/** The few fields of an mdast node the plugin below reads and writes. `data.hName` and
 *  `data.hProperties` are how mdast tells hast which element to make. */
interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
  data?: Record<string, unknown>;
}

/** `> [!note] Title` (or `[!warning]-`, folded): the marker and kind at the start of a quote; the title
 *  is the rest of its first line. */
const CALLOUT_RE = /^\[!([A-Za-z][\w-]*)\][+-]?[ \t]*/;
/** `==text==`, or a `#tag` (letters, digits, `_`, `-`, `/`, at least one of them not a digit) after
 *  the start of the text, a space or an opening bracket or quote. */
const INLINE_RE = /==([^=\n](?:[^=\n]|=(?!=))*?)==|(^|[\s(\[{"'])#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu;

const element = (hName: string, className: string | null, children: MdNode[]): MdNode => ({
  // An mdast node mdast-util-to-hast knows how to walk; `hName` makes it the element asked for.
  type: 'emphasis', data: { hName, ...(className ? { hProperties: { className: [className] } } : {}) }, children,
});

function splitText(value: string): MdNode[] {
  const out: MdNode[] = [];
  let last = 0;
  for (const m of value.matchAll(INLINE_RE)) {
    const start = m.index ?? 0;
    const from = m[1] !== undefined ? start : start + (m[2] ?? '').length;
    if (from > last) out.push({ type: 'text', value: value.slice(last, from) });
    out.push(m[1] !== undefined
      ? element('mark', 'vm-mark', [{ type: 'text', value: m[1] }])
      : element('span', 'vm-tag', [{ type: 'text', value: `#${m[3] ?? ''}` }]));
    last = start + m[0].length;
  }
  if (out.length === 0) return [{ type: 'text', value }];
  if (last < value.length) out.push({ type: 'text', value: value.slice(last) });
  return out;
}

/** Highlights and tags in text, never inside code (code nodes hold a value, not text children) nor
 *  inside a link's text (a URL's `#fragment`, a wikilink's title). */
function inlineMarks(node: MdNode): void {
  if (!node.children || node.type === 'link' || node.type === 'linkReference') return;
  node.children = node.children.flatMap(child => {
    if (child.type === 'text' && typeof child.value === 'string') return splitText(child.value);
    inlineMarks(child);
    return [child];
  });
}

/** A callout's title and the rest of its first paragraph: the inline nodes up to the paragraph's first
 *  line break are the title, formatting kept (`[!note] **Important** [[Plan]]`), and the rest is body. */
function splitTitle(inline: MdNode[]): { title: MdNode[]; body: MdNode[] } {
  const title: MdNode[] = [];
  for (let i = 0; i < inline.length; i++) {
    const node = inline[i]!;
    if (node.type === 'break') return { title, body: inline.slice(i + 1) };
    const nl = node.type === 'text' && typeof node.value === 'string' ? node.value.indexOf('\n') : -1;
    if (nl >= 0) {
      if (nl > 0) title.push({ type: 'text', value: node.value!.slice(0, nl) });
      const rest = node.value!.slice(nl + 1);
      return { title, body: [...(rest ? [{ type: 'text', value: rest }] : []), ...inline.slice(i + 1)] };
    }
    title.push(node);
  }
  return { title, body: [] };
}

/** A blockquote whose first line is `[!kind] Title` becomes a titled callout block. */
function callout(quote: MdNode): void {
  const first = quote.children?.[0];
  const lead = first?.type === 'paragraph' ? first.children?.[0] : undefined;
  if (!first?.children || lead?.type !== 'text' || typeof lead.value !== 'string') return;
  const m = CALLOUT_RE.exec(lead.value);
  if (!m) return;
  const kind = (m[1] ?? 'note').toLowerCase();
  const rest = lead.value.slice(m[0].length);
  const { title, body } = splitTitle([...(rest ? [{ ...lead, value: rest }] : []), ...first.children.slice(1)]);
  const end = title[title.length - 1];
  if (end?.type === 'text' && typeof end.value === 'string') end.value = end.value.trimEnd();
  const blank = title.every(node => node.type === 'text' && !node.value?.trim());
  if (body.length > 0) first.children = body;
  else quote.children!.shift();
  quote.data = { ...quote.data, hName: 'div', hProperties: { className: ['vm-callout', `vm-callout-${kind}`], dataCallout: kind } };
  quote.children!.unshift({ type: 'paragraph', data: { hName: 'div', hProperties: { className: ['vm-callout-title'] } },
    children: blank ? [{ type: 'text', value: kind.charAt(0).toUpperCase() + kind.slice(1) }] : title });
}

function callouts(node: MdNode): void {
  for (const child of node.children ?? []) {
    callouts(child);
    if (child.type === 'blockquote') callout(child);
  }
}

/** Obsidian's callouts, highlights and tags, after GFM has parsed the text. */
const remarkObsidian: Plugin = () => (tree: unknown) => {
  const root = tree as MdNode;
  callouts(root);
  inlineMarks(root);
};

const REMARK_PLUGINS = [remarkGfm, remarkObsidian];

/** Preserve the internal vault:// scheme (parsed into a preview button below);
 *  sanitize every other URL via react-markdown's default (strips javascript:/data:/etc.). */
function safeUrlTransform(url: string): string {
  return url.startsWith('vault://') ? url : defaultUrlTransform(url);
}

/** Markdown as the vault writes it. `className` wraps it in a div, for a host's own styling. */
export function VaultMarkdown({ text, onOpenPreview, className }: {
  text: string;
  onOpenPreview?: (ref: PreviewRef) => void;
  className?: string;
}) {
  const renderLink = useRenderVaultLink();
  const rendered = (
    <Markdown
      remarkPlugins={REMARK_PLUGINS}
      urlTransform={safeUrlTransform}
      components={{
        a: ({ href, children }) => {
          const title = parseVaultHref(href ?? '');
          if (title && onOpenPreview) {
            const open = () => onOpenPreview({ title });
            const element = <button type="button" className="wl-ref" onClick={open}>{children}</button>;
            return renderLink ? renderLink({ title, label: children, open, element }) : element;
          }
          // A link within the text (a footnote and its way back) stays in the page.
          if (href?.startsWith('#')) return <a href={href}>{children}</a>;
          return <a href={href} target="_blank" rel="noreferrer">{children}</a>;
        },
      }}
    >
      {wikilinksToMarkdownLinks(withoutComments(text))}
    </Markdown>
  );
  return className === undefined ? rendered : <div className={className}>{rendered}</div>;
}
