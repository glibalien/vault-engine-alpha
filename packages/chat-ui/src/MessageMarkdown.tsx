import type { PreviewRef } from './preview-ref.js';
import { VaultMarkdown } from './vault-markdown.js';

/** A message's Markdown: the shared vault renderer (GFM, safe links, [[wikilinks]] as preview buttons,
 *  Obsidian's callouts, highlights and tags; #637). */
export function MessageMarkdown({ text, onOpenPreview }: {
  text: string;
  onOpenPreview?: (ref: PreviewRef) => void;
}) {
  return <VaultMarkdown text={text} {...(onOpenPreview ? { onOpenPreview } : {})} />;
}
