import { editorInfoField, editorLivePreviewField, MarkdownRenderChild, type MarkdownFileInfo, type MarkdownPostProcessorContext } from 'obsidian';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Prec, RangeSetBuilder, StateEffect, type EditorState, type Extension, type StateField } from '@codemirror/state';
import { Decoration, ViewPlugin, WidgetType, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { TaskChip, TaskChipProvider, isTask } from '@vault/viz-ui';
import type { ObsidianTaskChips } from './task-chips.js';
import { noteLinks, touches } from './note-links.js';

/**
 * Task chips inside notes (#564, behind the "Task chips in notes" setting): a link to a task, in
 * Live Preview and in Reading view, is drawn as the same chip chat and Boards draw, from the same
 * source. A link the cursor is in shows its source, so it can be edited as before.
 */

export interface NoteChipDeps {
  readonly chips: ObsidianTaskChips;
  /** The "Task chips in notes" setting, read each time a note is drawn. */
  enabled(): boolean;
  /** Open a link as clicking it in the note does. */
  open(link: string, sourcePath: string): void;
}

/** Draw a chip into `host`; returns the unmount. The fallback (the note stopped being a task) is the
 *  plain link. */
function mountChip(host: HTMLElement, deps: NoteChipDeps, link: string, label: string, sourcePath: string): () => void {
  const root = createRoot(host);
  const open = () => deps.open(link, sourcePath);
  const fallback = (
    <a className="internal-link" href={link} data-href={link} onClick={e => { e.preventDefault(); open(); }}>{label}</a>
  );
  // At once, so the editor measures the chip and not an empty span.
  flushSync(() => root.render(
    <TaskChipProvider source={deps.chips}>
      <TaskChip link={link} sourcePath={sourcePath} label={label} onOpen={open} fallback={fallback} />
    </TaskChipProvider>,
  ));
  // Later, never in the middle of a React or editor update.
  return () => queueMicrotask(() => root.unmount());
}

class ChipChild extends MarkdownRenderChild {
  constructor(el: HTMLElement, private readonly unmount: () => void) { super(el); }
  override onunload(): void { this.unmount(); }
}

/** Reading view: each rendered link to a task becomes a chip. */
export function chipReadingView(el: HTMLElement, ctx: MarkdownPostProcessorContext, deps: NoteChipDeps): void {
  if (!deps.enabled()) return;
  const vocabulary = deps.chips.vocabulary();
  for (const a of Array.from(el.querySelectorAll<HTMLAnchorElement>('a.internal-link'))) {
    const link = a.getAttribute('data-href') ?? a.getAttribute('href');
    if (!link) continue;
    const facts = deps.chips.facts(link, ctx.sourcePath);
    if (!facts || !isTask(facts, vocabulary)) continue;
    const host = document.createElement('span');
    host.className = 'vz-chip-host';
    a.replaceWith(host);
    ctx.addChild(new ChipChild(host, mountChip(host, deps, link, a.textContent ?? link, ctx.sourcePath)));
  }
}

const unmounts = new WeakMap<HTMLElement, () => void>();

class ChipWidget extends WidgetType {
  constructor(readonly link: string, readonly label: string, readonly sourcePath: string, readonly deps: NoteChipDeps) { super(); }
  override eq(other: ChipWidget): boolean {
    return other.link === this.link && other.label === this.label && other.sourcePath === this.sourcePath;
  }
  toDOM(): HTMLElement {
    const host = document.createElement('span');
    host.className = 'vz-chip-host';
    unmounts.set(host, mountChip(host, this.deps, this.link, this.label, this.sourcePath));
    return host;
  }
  override destroy(dom: HTMLElement): void {
    unmounts.get(dom)?.();
    unmounts.delete(dom);
  }
  /** The chip's clicks are the chip's: the editor doesn't move the cursor into the link. */
  override ignoreEvent(): boolean { return true; }
}

/** One of Obsidian's editor fields, or undefined when the editor has none (not a note's editor).
 *  Cast: obsidian.d.ts takes @codemirror/state's CommonJS types and this file its ESM ones, which
 *  TypeScript holds apart though they are one package at runtime. */
function obsidianField<T>(state: EditorState, field: unknown): T | undefined {
  return state.field(field as StateField<T>, false);
}
const livePreview = (state: EditorState): boolean => obsidianField<boolean>(state, editorLivePreviewField) === true;

/** Draw the chips again: a note, the vault map or the setting changed. */
const redraw = StateEffect.define<null>();

/**
 * Live Preview: links to tasks in view, except one the cursor is in, are replaced by chips. Only a
 * wikilink the editor's syntax tree reads as one: never text in code, frontmatter or a comment.
 *
 * At the highest precedence. Obsidian hides a link's `[[` and `]]` with replacements of its own,
 * and its `[[` one starts where the chip's does. With Obsidian's first, the editor drew that one
 * and then nothing for the chip's whenever it redrew the line from there on: the link went blank
 * once the cursor had visited its line, and a link that became a task after it was first drawn
 * never got a chip (seen in Obsidian 1.15.1, #814). With the chip's first, it is the one drawn and
 * the bracket replacements fall inside it.
 */
export function noteChipsExtension(deps: NoteChipDeps): Extension {
  return Prec.highest(ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    private queued = false;
    private destroyed = false;
    private readonly unsubscribe: () => void;

    constructor(readonly view: EditorView) {
      this.decorations = this.build();
      this.unsubscribe = deps.chips.subscribe(() => {
        if (this.queued) return;
        this.queued = true;
        // Outside whatever update told the source: the editor takes no dispatch in the middle of one.
        queueMicrotask(() => {
          this.queued = false;
          if (!this.destroyed) this.view.dispatch({ effects: redraw.of(null) });
        });
      });
    }

    update(u: ViewUpdate): void {
      if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged
        || livePreview(u.startState) !== livePreview(u.state)
        || u.transactions.some(t => t.effects.some(e => e.is(redraw)))) {
        this.decorations = this.build();
      }
    }

    destroy(): void {
      this.destroyed = true;
      this.unsubscribe();
    }

    build(): DecorationSet {
      const { state } = this.view;
      if (!deps.enabled() || !livePreview(state)) return Decoration.none;
      const sourcePath = obsidianField<MarkdownFileInfo>(state, editorInfoField)?.file?.path ?? '';
      const vocabulary = deps.chips.vocabulary();
      const tree = syntaxTree(state);
      const builder = new RangeSetBuilder<Decoration>();
      for (const { from, to } of this.view.visibleRanges) {
        for (const link of noteLinks(state.doc.sliceString(from, to), from)) {
          if (touches(link, state.selection.ranges)) continue;
          if (!tree.resolveInner(link.from + 2, 1).name.includes('hmd-internal-link')) continue;
          const facts = deps.chips.facts(link.target, sourcePath);
          if (!facts || !isTask(facts, vocabulary)) continue;
          // The link as written, so opening a chip for `[[Task#Next steps]]` goes to the heading.
          builder.add(link.from, link.to, Decoration.replace({ widget: new ChipWidget(link.link, link.label, sourcePath, deps) }));
        }
      }
      return builder.finish();
    }
  }, { decorations: plugin => plugin.decorations }));
}
