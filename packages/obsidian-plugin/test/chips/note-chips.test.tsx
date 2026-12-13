import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from '@testing-library/react';
import { EditorState, EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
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

  function editor(doc: string, cursor: number, d: NoteChipDeps) {
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: EditorSelection.cursor(cursor),
        extensions: [markdownish, editorLivePreviewField as never, editorInfoField as never, noteChipsExtension(d)],
      }),
      parent: document.body,
    });
    return view;
  }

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

  it('Live Preview: no chips with the setting off', () => {
    let view!: EditorView;
    act(() => { view = editor('Do [[Call the buyer]] now.', 0, deps(false)); });
    expect(view.dom.querySelector('.vz-chip')).toBeNull();
    view.destroy();
  });
});
