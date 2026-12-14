import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from '@testing-library/react';
import { EditorState, EditorSelection, RangeSetBuilder, type Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { StreamLanguage } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { editorInfoField, editorLivePreviewField } from 'obsidian';
import { DEFAULT_VIEW_VOCABULARY } from '@vault/viz-ui';
import { ObsidianTaskChips } from '../../src/chips/task-chips.js';
import { chipReadingView, noteChipsExtension, type NoteChipDeps } from '../../src/chips/note-chips.js';

const FRONTMATTER: Record<string, Record<string, unknown>> = {
  'Tasks/Call the buyer.md': { types: ['task'], status: 'open' },
  'People/Avery.md': { types: ['person'] },
};

function deps(enabled = true) {
  const tfile = (path: string) => ({ path, basename: path.replace(/^.*\//, '').replace(/\.md$/, ''), extension: 'md' });
  const app = {
    metadataCache: {
      getFirstLinkpathDest: (linkpath: string) => Object.keys(FRONTMATTER).map(tfile).find(f => f.basename === linkpath) ?? null,
      getFileCache: (file: { path: string }) => ({ frontmatter: FRONTMATTER[file.path] }),
    },
  };
  const chips = new ObsidianTaskChips(app as never, {
    vault: () => ({ vocabulary: DEFAULT_VIEW_VOCABULARY, timeZone: null }), typeKey: () => 'types', notify: () => {},
    write: async () => {},
  });
  const open = vi.fn<(link: string, sourcePath: string) => void>();
  return { chips, enabled: () => enabled, open } satisfies NoteChipDeps;
}

/** Obsidian's Markdown mode names its tokens like this (a stream language, as Obsidian's is): link
 *  text is `hmd-internal-link`, a fenced block `hmd-codeblock`. A token becomes a syntax node only
 *  when it has a highlighting tag, as Obsidian's do. */
const markdownish = StreamLanguage.define<{ fence: boolean }>({
  tokenTable: { 'hmd-internal-link': tags.link, 'hmd-codeblock': tags.monospace, 'formatting-link': tags.processingInstruction },
  startState: () => ({ fence: false }),
  token(stream, state) {
    if (stream.sol() && stream.match('```')) { state.fence = !state.fence; stream.skipToEnd(); return 'hmd-codeblock'; }
    if (state.fence) { stream.skipToEnd(); return 'hmd-codeblock'; }
    if (stream.match('[[')) return 'formatting-link';
    if (stream.match(/^[^\]\n]+(?=\]\])/)) return 'hmd-internal-link';
    if (stream.match(']]')) return 'formatting-link';
    stream.next();
    return null;
  },
});

afterEach(() => { document.body.innerHTML = ''; });

describe('task chips in notes (#564)', () => {
  it('Reading view: a link to a task becomes a chip; other links stay', async () => {
    const el = document.createElement('div');
    el.innerHTML = '<p>Do <a class="internal-link" data-href="Call the buyer" href="Call the buyer">Call the buyer</a> with <a class="internal-link" data-href="Avery" href="Avery">Avery</a>.</p>';
    const addChild = vi.fn();
    const d = deps();
    act(() => chipReadingView(el, { sourcePath: 'Notes/Today.md', addChild } as never, d));
    expect(el.querySelectorAll('.vz-chip')).toHaveLength(1);
    expect(el.querySelector<HTMLInputElement>('.vz-chip-check')!.checked).toBe(false);
    expect(el.querySelector('a.internal-link')!.textContent).toBe('Avery');
    expect(addChild).toHaveBeenCalledTimes(1);
    act(() => el.querySelector<HTMLButtonElement>('.vz-chip-title')!.click());
    expect(d.open).toHaveBeenCalledWith('Call the buyer', 'Notes/Today.md');
  });

  it('Reading view: nothing changes with the setting off', () => {
    const el = document.createElement('div');
    el.innerHTML = '<a class="internal-link" data-href="Call the buyer">Call the buyer</a>';
    chipReadingView(el, { sourcePath: '', addChild: vi.fn() } as never, deps(false));
    expect(el.querySelector('.vz-chip')).toBeNull();
  });

  function editor(doc: string, cursor: number, d: NoteChipDeps, before: Extension[] = []) {
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: EditorSelection.cursor(cursor),
        extensions: [markdownish, editorLivePreviewField as never, editorInfoField as never, ...before, noteChipsExtension(d)],
      }),
      parent: document.body,
    });
    return view;
  }

  /** What Obsidian's own Live Preview does to a wikilink the cursor is not in: it hides the `[[`
   *  and the `]]`, each with a replacement of its own that starts where the chip's does. */
  const hidesBrackets = ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = this.build(view); }
    update(u: ViewUpdate): void { this.decorations = this.build(u.view); }
    build(view: EditorView): DecorationSet {
      const builder = new RangeSetBuilder<Decoration>();
      const doc = view.state.doc.toString();
      const { head } = view.state.selection.main;
      for (const match of doc.matchAll(/\[\[[^\]\n]+\]\]/g)) {
        const from = match.index, to = from + match[0].length;
        if (head >= from && head <= to) continue;
        builder.add(from, from + 2, Decoration.replace({}));
        builder.add(to - 2, to, Decoration.replace({}));
      }
      return builder.finish();
    }
  }, { decorations: plugin => plugin.decorations });

  it('Live Preview: links to tasks become chips, except in code and where the cursor is', () => {
    const doc = 'Do [[Call the buyer]] now, ask [[Avery]].\n```\n[[Call the buyer]]\n```\nEnd';
    let view!: EditorView;
    act(() => { view = editor(doc, doc.length, deps()); });
    expect(view.dom.querySelectorAll('.vz-chip')).toHaveLength(1);
    expect(view.dom.textContent).toContain('[[Avery]]');
    expect(view.dom.textContent).toContain('[[Call the buyer]]');
    // The cursor in the link: its source, to edit.
    act(() => { view.dispatch({ selection: EditorSelection.cursor(8) }); });
    expect(view.dom.querySelectorAll('.vz-chip')).toHaveLength(0);
    view.destroy();
  });

  it('Live Preview: a chip opens its link as written, heading and all', () => {
    const d = deps();
    let view!: EditorView;
    act(() => { view = editor('See [[Call the buyer#Next steps]].', 0, d); });
    act(() => view.dom.querySelector<HTMLButtonElement>('.vz-chip-title')!.click());
    expect(d.open).toHaveBeenCalledWith('Call the buyer#Next steps', 'Notes/Today.md');
    view.destroy();
  });

  it("Live Preview: a chip is still drawn after the cursor has been in its line, beside Obsidian's own hiding of the brackets", () => {
    // In Obsidian 1.15.1 the chip went blank once the cursor had visited its line, and a link that
    // became a task after it was first drawn never got one: with Obsidian's replacement of `[[`
    // first at the same place, the editor drew that one and nothing for the chip's. The chip's
    // replacement has precedence now, so it is the one drawn and the bracket ones fall inside it.
    // The editor here doesn't go blank the way Obsidian's did, so what this pins is the order:
    // nothing else is drawn in a chip's place.
    const doc = 'Intro\n- [[Call the buyer]]\nSee [[Call the buyer]] and [[Avery]] too.';
    let view!: EditorView;
    act(() => { view = editor(doc, 0, deps(), [hidesBrackets]); });
    const chips = () => view.dom.querySelectorAll('.vz-chip').length;
    expect(chips()).toBe(2);
    // A replacement with no widget is drawn as an empty span of its own.
    const others = () => [...view.dom.querySelectorAll('.cm-line')].map(line => line.querySelectorAll(':scope > span:empty:not(.vz-chip-host)').length);
    // Only the link that is no task keeps its two hidden brackets.
    expect(others()).toEqual([0, 0, 2]);
    for (const inside of [doc.indexOf('Call'), doc.lastIndexOf('Call')]) {
      act(() => { view.dispatch({ selection: EditorSelection.cursor(inside) }); });
      expect(chips()).toBe(1);
      act(() => { view.dispatch({ selection: EditorSelection.cursor(0) }); });
      expect(chips()).toBe(2);
      expect(others()).toEqual([0, 0, 2]);
    }
    // The link text is never left hidden with no chip in its place.
    expect(view.dom.textContent).toContain('Call the buyer');
    expect(view.dom.textContent).toContain('Avery');
    view.destroy();
  });

  it('Live Preview: no chips with the setting off', () => {
    let view!: EditorView;
    act(() => { view = editor('Do [[Call the buyer]] now.', 0, deps(false)); });
    expect(view.dom.querySelector('.vz-chip')).toBeNull();
    view.destroy();
  });
});
