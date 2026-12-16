import { editorInfoField, editorLivePreviewField, MarkdownRenderChild, type MarkdownFileInfo, type MarkdownPostProcessorContext } from 'obsidian';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Prec, RangeSetBuilder, StateEffect, type EditorState, type Extension, type StateField } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { NOTE_CHIP_CLASS, TaskChip, TaskChipProvider, isTask, noteChipAttributes } from '@vault/viz-ui';
import type { ObsidianTaskChips } from './task-chips.js';
import { noteLinks, touches } from './note-links.js';

/**
 * Task chips inside notes (#564, behind the "Task chips in notes" setting): a link to a task, in
 * Live Preview and in Reading view, is drawn as the same chip chat and Boards draw, from the same
 * source. A link the cursor is in shows its source, so it can be edited as before.
 *
 * With "Chips for every type" on (#869), a link to a note of any other type the vault defines is a
 * chip too, and a lighter one: the link Obsidian drew stays and is given the type's icon, and a
 * project's status or a meeting's day, as attributes the stylesheet draws. So the link opens,
 * previews on hover, takes a modifier key and has Obsidian's own right-click menu as before, it
 * wraps with its sentence, and a note with a hundred links has no component of its own for each.
 */

export interface NoteChipDeps {
  readonly chips: ObsidianTaskChips;
  /** Whether notes have chips: "Task chips in notes" or "Chips for every type", read each time a
   *  note is drawn. Which links get one besides tasks is the chips' to say (`noteChips`). */
  enabled(): boolean;
  /** Open a link as clicking it in the note does; `event` is the click, whose modifier keys can ask
   *  for another tab. */
  open(link: string, sourcePath: string, event?: MouseEvent): void;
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

const CHIP_ATTRIBUTES = ['data-icon', 'data-detail', 'title'] as const;

/** Make a rendered link a chip, or (null) the plain link again. What Obsidian put on it stays. */
function setChip(a: HTMLAnchorElement, attributes: Readonly<Record<string, string>> | null): void {
  a.classList.toggle(NOTE_CHIP_CLASS, attributes !== null);
  for (const attribute of CHIP_ATTRIBUTES) {
    const value = attributes?.[attribute];
    if (value === undefined) a.removeAttribute(attribute);
    else if (a.getAttribute(attribute) !== value) a.setAttribute(attribute, value);
  }
}

/**
 * Reading view, for links that are no task's chip: make each a chip or a plain link as the notes
 * and the types change. A section is rendered once, and the types can land after it (at startup),
 * as a project's status can change while it is open.
 */
function followNoteChips(links: ReadonlyArray<{ a: HTMLAnchorElement; link: string }>, sourcePath: string, deps: NoteChipDeps): () => void {
  const chips = new Set<HTMLAnchorElement>();
  const draw = () => {
    const chipOf = deps.chips.noteChips();
    for (const { a, link } of links) {
      const facts = chipOf === null ? null : deps.chips.facts(link, sourcePath);
      const state = facts === null || chipOf === null ? null : chipOf(facts);
      if (state !== null) { setChip(a, noteChipAttributes(link, state)); chips.add(a); }
      else if (chips.delete(a)) setChip(a, null);
    }
  };
  draw();
  return deps.chips.subscribe(draw);
}

/** Reading view: each rendered link to a task becomes a chip, and with "Chips for every type" each
 *  link to a note of a type the vault defines. */
export function chipReadingView(el: HTMLElement, ctx: MarkdownPostProcessorContext, deps: NoteChipDeps): void {
  if (!deps.enabled()) return;
  const vocabulary = deps.chips.vocabulary();
  const others: Array<{ a: HTMLAnchorElement; link: string }> = [];
  for (const a of Array.from(el.querySelectorAll<HTMLAnchorElement>('a.internal-link'))) {
    const link = a.getAttribute('data-href') ?? a.getAttribute('href');
    if (!link) continue;
    const facts = deps.chips.facts(link, ctx.sourcePath);
    if (!facts || !isTask(facts, vocabulary)) { others.push({ a, link }); continue; }
    const host = document.createElement('span');
    host.className = 'vz-chip-host';
    a.replaceWith(host);
    ctx.addChild(new ChipChild(host, mountChip(host, deps, link, a.textContent ?? link, ctx.sourcePath)));
  }
  if (others.length > 0 && deps.chips.types() !== null) ctx.addChild(new ChipChild(el, followNoteChips(others, ctx.sourcePath, deps)));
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

/** Where marks go that keep in one piece. The editor is the one Obsidian brings, and an old Obsidian
 *  has one from before there was such a place: there the marks go with the others. */
const OUTER = (EditorView as Partial<Pick<typeof EditorView, 'outerDecorations'>>).outerDecorations ?? EditorView.decorations;

/** Draw the chips again: a note, the vault map or the setting changed. */
const redraw = StateEffect.define<null>();

/**
 * Live Preview: links to tasks in view, except one the cursor is in, are replaced by chips. Only a
 * wikilink the editor's syntax tree reads as one: never text in code, frontmatter or a comment.
 * A link to a note of another type (#869) is not replaced but marked: the mark is the chip, and the
 * link in it stays Obsidian's.
 *
 * The marks are outer decorations, so theirs is the outer element. An inner one is cut into pieces
 * wherever another mark begins or ends inside the link (a match of the search in the note, the
 * brackets while they show), and each piece drew the icon again (seen in Obsidian 1.15.1, where the
 * lowest precedence was not enough: Obsidian's own marks were outside it still). The icon and the
 * detail are then outside the link Obsidian opens, so a click on them is taken here.
 *
 * At the highest precedence. Obsidian hides a link's `[[` and `]]` with replacements of its own,
 * and its `[[` one starts where the chip's does. With Obsidian's first, the editor drew that one
 * and then nothing for the chip's whenever it redrew the line from there on: the link went blank
 * once the cursor had visited its line, and a link that became a task after it was first drawn
 * never got a chip (seen in Obsidian 1.15.1, #814). With the chip's first, it is the one drawn and
 * the bracket replacements fall inside it.
 */
export function noteChipsExtension(deps: NoteChipDeps): Extension {
  const plugin = ViewPlugin.fromClass(class {
    decorations: DecorationSet = Decoration.none;
    /** The chips of notes that are no task: marks around their links. */
    marks: DecorationSet = Decoration.none;
    private queued = false;
    private destroyed = false;
    private readonly unsubscribe: () => void;

    constructor(readonly view: EditorView) {
      this.build();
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
        this.build();
      }
    }

    destroy(): void {
      this.destroyed = true;
      this.unsubscribe();
    }

    /** The note the editor is open on, which its links are looked up from. */
    sourcePath(): string {
      return obsidianField<MarkdownFileInfo>(this.view.state, editorInfoField)?.file?.path ?? '';
    }

    build(): void {
      const { state } = this.view;
      this.decorations = this.marks = Decoration.none;
      if (!deps.enabled() || !livePreview(state)) return;
      const sourcePath = this.sourcePath();
      const vocabulary = deps.chips.vocabulary();
      const chipOf = deps.chips.noteChips();
      const tree = syntaxTree(state);
      const builder = new RangeSetBuilder<Decoration>();
      const marks = new RangeSetBuilder<Decoration>();
      for (const { from, to } of this.view.visibleRanges) {
        for (const link of noteLinks(state.doc.sliceString(from, to), from)) {
          if (touches(link, state.selection.ranges)) continue;
          if (!tree.resolveInner(link.from + 2, 1).name.includes('hmd-internal-link')) continue;
          const facts = deps.chips.facts(link.target, sourcePath);
          if (!facts) continue;
          if (!isTask(facts, vocabulary)) {
            const chip = chipOf?.(facts) ?? null;
            if (chip !== null) marks.add(link.from, link.to, Decoration.mark({ attributes: { ...noteChipAttributes(link.target, chip), 'data-link': link.link } }));
            continue;
          }
          // The link as written, so opening a chip for `[[Task#Next steps]]` goes to the heading.
          builder.add(link.from, link.to, Decoration.replace({ widget: new ChipWidget(link.link, link.label, sourcePath, deps) }));
        }
      }
      this.decorations = builder.finish();
      this.marks = marks.finish();
    }
  }, {
    decorations: value => value.decorations,
    provide: of => OUTER.of(view => view.plugin(of)?.marks ?? Decoration.none),
    eventHandlers: {
      // The press would put the cursor in the link, which shows its source in the chip's place.
      mousedown(event) {
        if (event.button !== 0 || chipLink(event) === null) return false;
        event.preventDefault();
        return true;
      },
      click(event) {
        const link = chipLink(event);
        if (link === null) return false;
        deps.open(link, this.sourcePath(), event);
        return true;
      },
    },
  });
  return Prec.highest(plugin);
}

/** The link of the chip whose icon or detail was clicked; null for a click on anything else, the
 *  link inside a chip included: that one is Obsidian's. */
function chipLink(event: MouseEvent): string | null {
  // Not `instanceof HTMLElement`: a note in a window of its own has that window's elements.
  const target = event.target as HTMLElement | null;
  return target?.classList?.contains(NOTE_CHIP_CLASS) ? target.getAttribute('data-link') : null;
}
