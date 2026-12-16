import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from '@testing-library/react';
import { EditorState, EditorSelection, Prec, RangeSetBuilder, type Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { StreamLanguage } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { editorInfoField, editorLivePreviewField } from 'obsidian';
import { DEFAULT_VIEW_VOCABULARY, noteTypesByName, type NoteType } from '@vault/viz-ui';
import { ObsidianTaskChips } from '../../src/chips/task-chips.js';
import { chipReadingView, noteChipsExtension, type NoteChipDeps } from '../../src/chips/note-chips.js';

const FRONTMATTER: Record<string, Record<string, unknown>> = {
  'Tasks/Call the buyer.md': { types: ['task'], status: 'open' },
  'People/Avery.md': { types: ['person'] },
};

/** Notes as Obsidian has them, and chips over them: for tasks only, or (with `types`) for every
 *  type in that list, which a test can change. */
function deps(enabled = true, types: { list: NoteType[] } | null = null, notes: typeof FRONTMATTER = FRONTMATTER) {
  const tfile = (path: string) => ({ path, basename: path.replace(/^.*\//, '').replace(/\.md$/, ''), extension: 'md' });
  const app = {
    metadataCache: {
      getFirstLinkpathDest: (linkpath: string) => Object.keys(notes).map(tfile).find(f => f.basename === linkpath) ?? null,
      getFileCache: (file: { path: string }) => ({ frontmatter: notes[file.path] }),
    },
  };
  const chips = new ObsidianTaskChips(app as never, {
    vault: () => ({ vocabulary: DEFAULT_VIEW_VOCABULARY, timeZone: null }), typeKey: () => 'types', notify: () => {},
    write: async () => {},
    types: () => noteTypesByName(types?.list ?? []), everyType: () => types !== null,
  });
  const open = vi.fn<(link: string, sourcePath: string, event?: MouseEvent) => void>();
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

  function editor(doc: string, cursor: number, d: NoteChipDeps, before: Extension[] = [], after: Extension[] = []) {
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: EditorSelection.cursor(cursor),
        extensions: [markdownish, editorLivePreviewField as never, editorInfoField as never, ...before, noteChipsExtension(d), ...after],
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

  describe('chips for every type (#869)', () => {
    const PERSON: NoteType = { name: 'person', label: 'Person', icon: '👤' };
    const PROJECT: NoteType = { name: 'project', label: 'Project', icon: '🎯' };
    const notes = (): typeof FRONTMATTER => ({
      ...FRONTMATTER,
      'Projects/Project Alpha.md': { types: ['project'], status: 'open' },
      'Notes/Scratch.md': { types: ['jotting'] },
    });
    const rendered = (...titles: string[]) => {
      const el = document.createElement('div');
      el.innerHTML = `<p>${titles.map(title => `<a class="internal-link" data-href="${title}" href="${title}">${title}</a>`).join(', ')}.</p>`;
      return el;
    };
    const chipTexts = (el: Element) => [...el.querySelectorAll('.vz-note-chip')].map(chip => `${chip.getAttribute('data-icon')} ${chip.textContent}`);

    it("Reading view: the link Obsidian drew is the chip, with its type's icon; a task has its own chip", () => {
      const el = rendered('Call the buyer', 'Avery', 'Project Alpha', 'Scratch');
      const avery = el.querySelector('[data-href="Avery"]');
      act(() => chipReadingView(el, { sourcePath: 'Notes/Today.md', addChild: vi.fn() } as never, deps(true, { list: [PERSON, PROJECT] }, notes())));
      expect(chipTexts(el)).toEqual(['👤 Avery', '🎯 Project Alpha']);
      // The link itself is the chip: Obsidian's own click, hover and menu handling finds it as before.
      expect(el.querySelector('.vz-note-chip')).toBe(avery);
      expect(avery!.className).toBe('internal-link vz-note-chip');
      expect(el.querySelector('[data-icon="🎯"]')!.getAttribute('data-detail')).toBe('open');
      expect(el.querySelectorAll('.vz-chip')).toHaveLength(1);
      // A note of no defined type: the plain link, with nothing around it.
      expect(el.querySelector('[data-href="Scratch"]')!.outerHTML).toBe('<a class="internal-link" data-href="Scratch" href="Scratch">Scratch</a>');
    });

    it('Reading view: chips come when the types are first known, follow the note, and go with the types', () => {
      const types = { list: [] as NoteType[] };
      const files = notes();
      const d = deps(true, types, files);
      const el = rendered('Project Alpha');
      const before = el.innerHTML;
      const children: Array<{ onunload(): void }> = [];
      chipReadingView(el, { sourcePath: '', addChild: (child: { onunload(): void }) => { children.push(child); } } as never, d);
      expect(el.innerHTML).toBe(before);
      types.list = [PROJECT];
      d.chips.changed();
      expect(chipTexts(el)).toEqual(['🎯 Project Alpha']);
      files['Projects/Project Alpha.md'] = { types: ['project'], status: 'done' };
      d.chips.changed();
      expect(el.querySelector('.vz-note-chip')!.getAttribute('data-detail')).toBe('done');
      files['Projects/Project Alpha.md'] = { types: ['project'] };
      d.chips.changed();
      expect(el.querySelector('.vz-note-chip')!.hasAttribute('data-detail')).toBe(false);
      types.list = [];
      d.chips.changed();
      expect(el.innerHTML).toBe(before);
      // The section goes: nothing follows the notes for it any more.
      for (const child of children) child.onunload();
      types.list = [PROJECT];
      d.chips.changed();
      expect(el.innerHTML).toBe(before);
    });

    it('Live Preview: the link is marked, not replaced, except in code and where the cursor is', () => {
      const doc = 'Ask [[Avery|Av]] on [[Project Alpha#Plan]], [[Scratch]].\n```\n[[Avery]]\n```\nEnd';
      const files = notes();
      const types = { list: [PERSON, PROJECT] };
      const d = deps(true, types, files);
      let view!: EditorView;
      act(() => { view = editor(doc, doc.length, d); });
      const drawn = () => [...view.dom.querySelectorAll('.vz-note-chip')].map(chip => chip.textContent);
      // What the editor holds is all still there: only an element around each link is new.
      expect(drawn()).toEqual(['[[Avery|Av]]', '[[Project Alpha#Plan]]']);
      expect(view.dom.querySelector('.vz-note-chip')!.getAttribute('title')).toBe('Avery: Person');
      act(() => { view.dispatch({ selection: EditorSelection.cursor(doc.indexOf('Avery')) }); });
      expect(drawn()).toEqual(['[[Project Alpha#Plan]]']);
      view.destroy();
    });

    it("Live Preview: one element for each link, whatever else marks a part of it", () => {
      // In Obsidian 1.15.1 a search match in a link cut a chip that was the inner element into
      // pieces, and each drew the icon again. Obsidian's marks come at the lowest precedence, after
      // a plugin's: only an outer decoration is outside those.
      const matches = Prec.lowest(EditorView.decorations.of(Decoration.set([Decoration.mark({ class: 'match' }).range(12, 15)])));
      let view!: EditorView;
      act(() => { view = editor('Intro\nSee [[Avery]] and [[Avery]].', 0, deps(true, { list: [PERSON] }, notes()), [hidesBrackets], [matches]); });
      expect([...view.dom.querySelectorAll('.vz-note-chip')].map(chip => chip.textContent)).toEqual(['Avery', 'Avery']);
      expect(view.dom.querySelector('.vz-note-chip .match')!.textContent).toBe('Ave');
      view.destroy();
    });

    it("Live Preview: a click on a chip's icon opens the link as written, and leaves the cursor where it was", () => {
      const d = deps(true, { list: [PROJECT] }, notes());
      let view!: EditorView;
      act(() => { view = editor('Intro\nOn [[Project Alpha#Plan|the plan]].', 0, d); });
      // The icon is drawn by the chip's own element, outside the link inside it.
      const chip = view.dom.querySelector<HTMLElement>('.vz-note-chip')!;
      const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      act(() => { chip.dispatchEvent(press); chip.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true })); });
      expect(press.defaultPrevented).toBe(true);
      expect(view.state.selection.main.head).toBe(0);
      expect(d.open).toHaveBeenCalledTimes(1);
      expect(d.open).toHaveBeenCalledWith('Project Alpha#Plan', 'Notes/Today.md', expect.objectContaining({ ctrlKey: true }));
      view.destroy();
    });

    it('Live Preview: chips follow the notes and the types', async () => {
      const files = notes();
      const types = { list: [] as NoteType[] };
      const d = deps(true, types, files);
      let view!: EditorView;
      act(() => { view = editor('On [[Project Alpha]].', 0, d); });
      expect(view.dom.querySelector('.vz-note-chip')).toBeNull();
      types.list = [PROJECT];
      await act(async () => { d.chips.changed(); });
      expect(view.dom.querySelector('.vz-note-chip')!.getAttribute('data-detail')).toBe('open');
      files['Projects/Project Alpha.md'] = { types: ['project'], status: 'done' };
      await act(async () => { d.chips.changed(); });
      expect(view.dom.querySelector('.vz-note-chip')!.getAttribute('data-detail')).toBe('done');
      view.destroy();
    });
  });
});
