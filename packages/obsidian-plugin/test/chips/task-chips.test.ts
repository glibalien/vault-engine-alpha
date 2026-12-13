import { describe, expect, it, vi } from 'vitest';
import { Menu } from 'obsidian';
import { DEFAULT_VIEW_VOCABULARY } from '@vault/viz-ui';
import { ObsidianTaskChips } from '../../src/chips/task-chips.js';

type Frontmatter = Record<string, unknown>;

/** The test stub's menu (test/__stubs__/obsidian.ts): what it would show. */
interface StubItem { title: string; checked: boolean | null; isLabel: boolean; click: (() => void) | null }
interface StubMenu { items: Array<StubItem | 'separator'>; at: { x: number; y: number } | null }
const lastMenu = (): StubMenu => (Menu as unknown as { last: StubMenu }).last;

/** Obsidian as the chips read it: files by path, their frontmatter, and processFrontMatter. */
function fakeApp(files: Record<string, Frontmatter>, write?: (path: string, fn: (fm: Frontmatter) => void) => Promise<void>) {
  const tfile = (path: string) => ({ path, basename: path.replace(/^.*\//, '').replace(/\.md$/, ''), extension: 'md' });
  const all = () => Object.keys(files).map(tfile);
  return {
    metadataCache: {
      getFirstLinkpathDest: (linkpath: string) => all().find(f => f.basename === linkpath || f.path === `${linkpath}.md`) ?? null,
      getFileCache: (file: { path: string }) => ({ frontmatter: files[file.path] }),
    },
    fileManager: {
      processFrontMatter: vi.fn(async (file: { path: string }, fn: (fm: Frontmatter) => void) => {
        if (write) return write(file.path, fn);
        const fm = { ...files[file.path] };
        fn(fm);
        files[file.path] = fm;
      }),
    },
    vault: { getMarkdownFiles: all },
    workspace: { openLinkText: vi.fn() },
  };
}

function chipsFor(app: ReturnType<typeof fakeApp>, typeKey = 'types') {
  const notify = vi.fn();
  const chips = new ObsidianTaskChips(app as never, {
    vault: () => ({ vocabulary: DEFAULT_VIEW_VOCABULARY, timeZone: null }),
    typeKey: () => typeKey,
    notify,
  });
  return { chips, notify };
}

const FILES = (): Record<string, Frontmatter> => ({
  'Tasks/Call the buyer.md': { types: ['task'], status: 'open', priority: 'high' },
  'Tasks/Send the deck.md': { types: ['task'], status: 'waiting', priority: 'low' },
  'People/Avery.md': { types: ['person'] },
});

describe('ObsidianTaskChips: task chips from the frontmatter Obsidian has (#564)', () => {
  it("reads the note a link opens, its types under Engine's type key", () => {
    const { chips } = chipsFor(fakeApp({ 'Call the buyer.md': { kind: '[[task]]', status: 'open' } }), 'kind');
    expect(chips.facts('Call the buyer#Notes', 'Notes/Today.md')).toEqual({ types: ['task'], fields: { kind: '[[task]]', status: 'open' } });
    expect(chips.facts('Nobody')).toBeNull();
  });

  it('ticks by setting the frontmatter field, shown at once and kept until Obsidian reads the file back', async () => {
    const files = FILES();
    let finish!: () => void;
    const app = fakeApp(files, (path, fn) => new Promise<void>(resolve => {
      finish = () => { const fm = { ...files[path] }; fn(fm); files[path] = fm; resolve(); };
    }));
    const { chips } = chipsFor(app);
    const heard = vi.fn();
    chips.subscribe(heard);
    const seen = chips.facts('Call the buyer')!;
    const done = chips.setFields('Call the buyer', undefined, { status: 'done' }, seen);
    expect(chips.facts('Call the buyer')!.fields['status']).toBe('done');
    expect(heard).toHaveBeenCalled();
    finish();
    await done;
    expect(files['Tasks/Call the buyer.md']).toMatchObject({ status: 'done', priority: 'high' });
    files['Tasks/Call the buyer.md'] = { ...files['Tasks/Call the buyer.md'] };
    chips.fileChanged('Tasks/Call the buyer.md');
    expect(chips.facts('Call the buyer')!.fields['status']).toBe('done');
  });

  it('writes nothing when the field changed elsewhere to a value the chip did not show', async () => {
    const files = FILES();
    const { chips, notify } = chipsFor(fakeApp(files));
    const seen = chips.facts('Call the buyer')!;
    files['Tasks/Call the buyer.md'] = { ...files['Tasks/Call the buyer.md'], status: 'in-progress' };
    await chips.setFields('Call the buyer', undefined, { status: 'done' }, seen);
    expect(files['Tasks/Call the buyer.md']!['status']).toBe('in-progress');
    expect(chips.facts('Call the buyer')!.fields['status']).toBe('in-progress');
    expect(notify).toHaveBeenCalledWith('“Call the buyer” changed elsewhere: status is now “in-progress”. Nothing was changed.');
  });

  it('takes an edit that already landed (the file holds the value asked for)', async () => {
    const files = FILES();
    const { chips, notify } = chipsFor(fakeApp(files));
    const seen = chips.facts('Call the buyer')!;
    files['Tasks/Call the buyer.md'] = { ...files['Tasks/Call the buyer.md'], status: 'done' };
    await chips.setFields('Call the buyer', undefined, { status: 'done' }, seen);
    expect(notify).not.toHaveBeenCalled();
  });

  it('drops the edit and says so when the write fails', async () => {
    const { chips, notify } = chipsFor(fakeApp(FILES(), async () => { throw new Error('disk full'); }));
    await chips.setFields('Call the buyer', undefined, { status: 'done' }, chips.facts('Call the buyer')!);
    expect(chips.facts('Call the buyer')!.fields['status']).toBe('open');
    expect(notify).toHaveBeenCalledWith("Couldn't update “Call the buyer”: disk full");
  });

  it("offers the map's statuses then any other in use, the priorities in use lowest first, and opening the note", () => {
    const app = fakeApp(FILES());
    const { chips } = chipsFor(app);
    chips.openMenu({ x: 4, y: 8 }, 'Call the buyer', 'Notes/Today.md', chips.facts('Call the buyer')!);
    const menu = lastMenu();
    expect(menu.at).toEqual({ x: 4, y: 8 });
    const items = menu.items.map(i => i === 'separator' ? '—' : `${i.isLabel ? '#' : ''}${i.title}${i.checked ? ' ✓' : ''}`);
    expect(items).toEqual(['#Status', 'open ✓', 'in-progress', 'blocked', 'backlog', 'done', 'dropped', 'waiting', '—',
      '#Priority', 'low', 'high ✓', '—', 'Open note']);
    (menu.items[5] as StubItem).click!();
    expect(app.fileManager.processFrontMatter).toHaveBeenCalledTimes(1);
    (menu.items[13] as StubItem).click!();
    expect(app.workspace.openLinkText).toHaveBeenCalledWith('Call the buyer', 'Notes/Today.md', false);
  });
});
