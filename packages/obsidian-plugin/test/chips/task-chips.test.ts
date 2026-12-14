import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { Menu, stringifyYaml } from 'obsidian';
import { DEFAULT_VIEW_VOCABULARY, type ViewVocabulary } from '@vault/viz-ui';
import { ObsidianTaskChips } from '../../src/chips/task-chips.js';
import type { EngineNote } from '../../src/chips/engine-write.js';
import { writeTaskFields, taskKind } from '../../src/tasks/task-writer.js';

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

function chipsFor(app: ReturnType<typeof fakeApp>, typeKey = 'types', vocabulary: ViewVocabulary = DEFAULT_VIEW_VOCABULARY, details?: () => boolean) {
  const notify = vi.fn();
  const chips = new ObsidianTaskChips(app as never, {
    vault: () => ({ vocabulary, timeZone: 'UTC' }),
    typeKey: () => typeKey,
    notify,
    write: (file, fields, seen) => writeTaskFields(app as never, file, fields, seen, taskKind(typeKey, vocabulary, 'UTC')),
    ...(details ? { details } : {}),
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

describe('ObsidianTaskChips: the completed day and fuller chips (#814)', () => {
  const NAMED: ViewVocabulary = { ...DEFAULT_VIEW_VOCABULARY, taskCompletedField: 'completedDate' };
  const DONE = (): Record<string, Frontmatter> => ({
    'Tasks/Call the buyer.md': { types: ['task'], status: 'done', completedDate: '2026-12-01', priority: 'high' },
  });

  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-13T08:00:00Z')); });
  afterEach(() => { vi.useRealTimers(); });

  it('says whether chips are fuller from the setting, and no when the host gives none', () => {
    let on = false;
    expect(chipsFor(fakeApp(FILES())).chips.details()).toBe(false);
    const { chips } = chipsFor(fakeApp(FILES()), 'types', DEFAULT_VIEW_VOCABULARY, () => on);
    expect(chips.details()).toBe(false);
    on = true;
    expect(chips.details()).toBe(true);
  });

  it('says where the note a link opens is, so its own links are looked up from there', () => {
    const { chips } = chipsFor(fakeApp(FILES()));
    expect(chips.pathOf('Call the buyer', 'Notes/Today.md')).toBe('Tasks/Call the buyer.md');
    expect(chips.pathOf('Call the buyer#Notes')).toBe('Tasks/Call the buyer.md');
    expect(chips.pathOf('Nobody')).toBeUndefined();
  });

  it('writes nothing to a note that stopped being a task while its chip was on screen', async () => {
    const files = FILES();
    const { chips, notify } = chipsFor(fakeApp(files));
    const seen = chips.facts('Call the buyer')!;
    // The chip was drawn for a task; by the time it is ticked the note is a plain note.
    files['Tasks/Call the buyer.md'] = { types: ['note'], status: 'open', priority: 'high' };
    await chips.setFields('Call the buyer', undefined, { status: 'done' }, seen);
    expect(files['Tasks/Call the buyer.md']).toEqual({ types: ['note'], status: 'open', priority: 'high' });
    expect(notify).toHaveBeenCalledWith('“Call the buyer” is not a task any more. Nothing was changed.');
  });

  it('removes a field for a null: gone from what chips read at once, and deleted from the note', async () => {
    const files = DONE();
    let finish!: () => void;
    const app = fakeApp(files, (path, fn) => new Promise<void>(resolve => {
      finish = () => { const fm = { ...files[path] }; fn(fm); files[path] = fm; resolve(); };
    }));
    const { chips, notify } = chipsFor(app, 'types', NAMED);
    const seen = chips.facts('Call the buyer')!;
    const written = chips.setFields('Call the buyer', undefined, { status: 'open', completedDate: null }, seen);
    expect(chips.facts('Call the buyer')!.fields).toEqual({ types: ['task'], status: 'open', priority: 'high' });
    finish();
    await written;
    expect(files['Tasks/Call the buyer.md']).toEqual({ types: ['task'], status: 'open', priority: 'high' });
    expect(Object.keys(files['Tasks/Call the buyer.md']!)).not.toContain('completedDate');
    expect(notify).not.toHaveBeenCalled();
  });

  it('writes nothing when the day to remove changed elsewhere meanwhile', async () => {
    const files = DONE();
    const { chips, notify } = chipsFor(fakeApp(files), 'types', NAMED);
    const seen = chips.facts('Call the buyer')!;
    files['Tasks/Call the buyer.md'] = { ...files['Tasks/Call the buyer.md'], completedDate: '2026-12-05' };
    await chips.setFields('Call the buyer', undefined, { status: 'open', completedDate: null }, seen);
    expect(files['Tasks/Call the buyer.md']).toMatchObject({ status: 'done', completedDate: '2026-12-05' });
    expect(notify).toHaveBeenCalledWith('“Call the buyer” changed elsewhere: completedDate is now “2026-12-05”. Nothing was changed.');
  });

  it('takes a removal that already landed (the note holds no day now)', async () => {
    const files = DONE();
    const { chips, notify } = chipsFor(fakeApp(files), 'types', NAMED);
    const seen = chips.facts('Call the buyer')!;
    files['Tasks/Call the buyer.md'] = { types: ['task'], status: 'open', priority: 'high' };
    await chips.setFields('Call the buyer', undefined, { status: 'open', completedDate: null }, seen);
    expect(notify).not.toHaveBeenCalled();
  });

  it("a status picked from the menu keeps the completed day as a tick does: set on done, removed otherwise", async () => {
    const files = FILES();
    const app = fakeApp(files);
    const { chips } = chipsFor(app, 'types', NAMED);
    chips.openMenu({ x: 0, y: 0 }, 'Call the buyer', undefined, chips.facts('Call the buyer')!);
    const pick = (title: string) => (lastMenu().items.find(i => i !== 'separator' && i.title === title) as StubItem).click!();
    pick('done');
    await vi.waitFor(() => expect(files['Tasks/Call the buyer.md']).toMatchObject({ status: 'done', completedDate: '2026-12-13' }));
    chips.fileChanged('Tasks/Call the buyer.md');
    chips.openMenu({ x: 0, y: 0 }, 'Call the buyer', undefined, chips.facts('Call the buyer')!);
    pick('dropped');
    await vi.waitFor(() => expect(files['Tasks/Call the buyer.md']!['status']).toBe('dropped'));
    expect(Object.keys(files['Tasks/Call the buyer.md']!)).not.toContain('completedDate');
    // A priority from the menu is one field, as before.
    chips.fileChanged('Tasks/Call the buyer.md');
    chips.openMenu({ x: 0, y: 0 }, 'Call the buyer', undefined, chips.facts('Call the buyer')!);
    pick('low');
    await vi.waitFor(() => expect(files['Tasks/Call the buyer.md']!['priority']).toBe('low'));
    expect(files['Tasks/Call the buyer.md']!['status']).toBe('dropped');
  });

  it('with no completed-day field named, a status from the menu writes the status alone', async () => {
    const files = FILES();
    const { chips } = chipsFor(fakeApp(files));
    chips.openMenu({ x: 0, y: 0 }, 'Call the buyer', undefined, chips.facts('Call the buyer')!);
    (lastMenu().items.find(i => i !== 'separator' && i.title === 'done') as StubItem).click!();
    await vi.waitFor(() => expect(files['Tasks/Call the buyer.md']!['status']).toBe('done'));
    expect(files['Tasks/Call the buyer.md']).toEqual({ types: ['task'], status: 'done', priority: 'high' });
  });
});

describe('ObsidianTaskChips: the longer menu with Task tools on (#814)', () => {
  const titles = () => lastMenu().items.map(i => i === 'separator' ? '—' : `${i.isLabel ? '#' : ''}${i.title}${i.checked ? ' ✓' : ''}`);
  const click = (title: string) => (lastMenu().items.find(i => i !== 'separator' && i.title === title) as StubItem).click!();
  const TASKS = (): Record<string, Frontmatter> => ({
    'Tasks/Call the buyer.md': { types: ['task'], status: 'open', priority: 'high', due: '2026-12-14' },
  });
  function withTools(files: Record<string, Frontmatter>, tools = true, vocabulary: ViewVocabulary = DEFAULT_VIEW_VOCABULARY) {
    const app = fakeApp(files);
    const edit = vi.fn();
    const pickDay = vi.fn<(title: string, current: string | null) => Promise<string | null>>(async () => '2026-12-31');
    const chips = new ObsidianTaskChips(app as never, {
      vault: () => ({ vocabulary, timeZone: 'UTC' }), typeKey: () => 'types', notify: vi.fn(),
      write: (file, fields, seen) => writeTaskFields(app as never, file, fields, seen, taskKind('types', vocabulary, 'UTC')),
      tools: () => tools, edit, pickDay,
    });
    const open = () => chips.openMenu({ x: 4, y: 8 }, 'Call the buyer', 'Notes/Today.md', chips.facts('Call the buyer')!);
    return { app, chips, edit, pickDay, open };
  }

  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-13T08:00:00Z')); });
  afterEach(() => { vi.useRealTimers(); });

  it('is the menu as before with Task tools off', () => {
    const { open } = withTools(TASKS(), false);
    open();
    expect(titles()).toEqual(['#Status', 'open ✓', 'in-progress', 'blocked', 'backlog', 'done', 'dropped', '—', '#Priority', 'high ✓', '—', 'Open note']);
  });

  it('adds Edit task, the due and scheduled days, and opening in a new tab', () => {
    const { app, edit, open } = withTools(TASKS());
    open();
    expect(titles()).toEqual(['Edit task…', '—', '#Status', 'open ✓', 'in-progress', 'blocked', 'backlog', 'done', 'dropped', '—',
      '#Priority', 'high ✓', '—', 'Due day…', 'Scheduled day…', '—', 'Open note', 'Open in new tab']);
    click('Edit task…');
    expect(edit).toHaveBeenCalledWith(expect.objectContaining({ path: 'Tasks/Call the buyer.md' }));
    click('Open in new tab');
    expect(app.workspace.openLinkText).toHaveBeenCalledWith('Call the buyer', 'Notes/Today.md', true);
  });

  it('leaves out a day the vault names no field for', () => {
    const { open } = withTools(TASKS(), true, { ...DEFAULT_VIEW_VOCABULARY, scheduledField: null });
    open();
    expect(titles()).toContain('Due day…');
    expect(titles()).not.toContain('Scheduled day…');
  });

  it('a day item opens the days where the menu was: today, tomorrow, in a week, any day, and Clear when one is set', async () => {
    const files = TASKS();
    const { open } = withTools(files);
    open();
    click('Due day…');
    expect(lastMenu().at).toEqual({ x: 4, y: 8 });
    expect(titles()).toEqual(['#Due day', 'Today', 'Tomorrow ✓', 'In a week', 'Pick a day…', '—', 'Clear']);
    click('In a week');
    await vi.waitFor(() => expect(files['Tasks/Call the buyer.md']!['due']).toBe('2026-12-20'));
    // No day set: nothing to clear.
    open();
    click('Scheduled day…');
    expect(titles()).toEqual(['#Scheduled day', 'Today', 'Tomorrow', 'In a week', 'Pick a day…']);
    click('Today');
    await vi.waitFor(() => expect(files['Tasks/Call the buyer.md']!['scheduled']).toBe('2026-12-13'));
  });

  it('"Pick a day…" asks for a day and writes it; dismissed, it writes nothing; Clear removes the day', async () => {
    const files = TASKS();
    const { app, pickDay, open } = withTools(files);
    open();
    click('Due day…');
    click('Pick a day…');
    expect(pickDay).toHaveBeenCalledWith('Due day', '2026-12-14');
    await vi.waitFor(() => expect(files['Tasks/Call the buyer.md']!['due']).toBe('2026-12-31'));
    pickDay.mockResolvedValueOnce(null);
    const writes = app.fileManager.processFrontMatter.mock.calls.length;
    click('Pick a day…');
    await Promise.resolve();
    expect(app.fileManager.processFrontMatter).toHaveBeenCalledTimes(writes);
    open();
    click('Due day…');
    click('Clear');
    await vi.waitFor(() => expect(Object.keys(files['Tasks/Call the buyer.md']!)).not.toContain('due'));
  });
});

describe('chips in a pane that shows Engine\'s data write through Engine (#840)', () => {
  const FILES = (): Record<string, Frontmatter> => ({
    'Tasks/Call the buyer.md': { types: ['task'], status: 'open', priority: 'high', due: '2026-12-20' },
  });
  const PATH = 'Tasks/Call the buyer.md';
  /** A note's text as it is on disk, and the hash Engine keeps for a text it has read. */
  const textOf = (frontmatter: Frontmatter): string => `---\n${stringifyYaml(frontmatter)}---\n\nBring the contract.\n`;
  const hashOf = (text: string): string => createHash('sha256').update(text, 'utf-8').digest('hex');
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); vi.setSystemTime(new Date('2026-12-13T09:00:00Z')); });
  afterEach(() => { vi.useRealTimers(); });

  /**
   * The chips over a vault and an Engine. `files` is what Obsidian's cache holds; `disk` the text
   * of a file when it differs from that (a save the cache has not caught up with); `engine` what
   * Engine holds for the note, by default the file as it is on disk.
   */
  function setup(options: { engineWrite?: () => Promise<void> } = {}) {
    const files = FILES();
    const disk: Record<string, string> = {};
    const read = (path: string): string => disk[path] ?? textOf(files[path]!);
    const app = { ...fakeApp(files), vault: { getMarkdownFiles: () => [], read: vi.fn(async (file: { path: string }) => read(file.path)) } };
    const notify = vi.fn();
    const noteWrite = vi.fn(async () => {});
    const chips = new ObsidianTaskChips(app as never, {
      vault: () => ({ vocabulary: DEFAULT_VIEW_VOCABULARY, timeZone: 'UTC' }), typeKey: () => 'types', notify,
      write: noteWrite, tools: () => true, pickDay: async () => null,
    });
    const held: { types: string[]; hash: string | null | undefined } = { types: ['task'], hash: undefined };
    const engine = {
      read: vi.fn(async (path: string): Promise<EngineNote> =>
        ({ id: 'n1', version: 7, types: held.types, contentHash: held.hash === undefined ? hashOf(read(path)) : held.hash })),
      write: vi.fn(async (_note: EngineNote, _fields: Readonly<Record<string, string | null>>) => { await options.engineWrite?.(); }),
    };
    return { files, disk, app, notify, noteWrite, engine, held, chips, pane: chips.throughEngine(engine) };
  }

  it('a tick asks Engine for the note, then writes the status alone to it, and never to the note itself', async () => {
    const { app, noteWrite, engine, chips, pane } = setup();
    const seen = pane.facts('Call the buyer')!;
    await pane.setFields('Call the buyer', undefined, { status: 'done' }, seen);
    expect(engine.read).toHaveBeenCalledExactlyOnceWith(PATH);
    // Written to the note as Engine was just read to hold it: its id, version and content hash.
    expect(engine.write).toHaveBeenCalledExactlyOnceWith(await engine.read.mock.results[0]!.value, { status: 'done' });
    expect(noteWrite).not.toHaveBeenCalled();
    expect(app.fileManager.processFrontMatter).not.toHaveBeenCalled();
    // The change shows at once, on every chip for the task, whichever pane it is in.
    expect(chips.facts('Call the buyer')!.fields['status']).toBe('done');
    expect(pane.facts('Call the buyer')!.fields['status']).toBe('done');
  });

  it('reads what the plugin\'s chips read: one version, one vocabulary, one note for a link', () => {
    const { chips, pane } = setup();
    expect(pane.version()).toBe(chips.version());
    expect(pane.vocabulary()).toBe(chips.vocabulary());
    expect(pane.timeZone()).toBe('UTC');
    expect(pane.pathOf?.('Call the buyer')).toBe(PATH);
    const heard = vi.fn();
    const stop = pane.subscribe(heard);
    chips.changed();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(pane.version()).toBe(chips.version());
    stop();
  });

  it('leaves a field that changed since the chip read it, and says so, without writing', async () => {
    const { files, notify, engine, pane } = setup();
    const seen = pane.facts('Call the buyer')!;
    files[PATH] = { ...files[PATH], status: 'dropped' };
    await pane.setFields('Call the buyer', undefined, { status: 'done' }, seen);
    expect(engine.write).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith('“Call the buyer” changed elsewhere: status is now “dropped”. Nothing was changed.');
    expect(pane.facts('Call the buyer')!.fields['status']).toBe('dropped');
  });

  it('checks against the note Engine holds, not only Obsidian\'s cache: a change by another client of Engine is caught', async () => {
    // Another client set the status through Engine a moment ago. Engine wrote the file; Obsidian's
    // cache, which the chip was drawn from, has not caught up.
    const { files, disk, notify, engine, pane } = setup();
    const seen = pane.facts('Call the buyer')!;
    disk[PATH] = textOf({ ...files[PATH], status: 'in-progress' });
    await pane.setFields('Call the buyer', undefined, { status: 'done' }, seen);
    expect(engine.write).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith('“Call the buyer” changed elsewhere: status is now “in-progress”. Nothing was changed.');
  });

  it('refuses when the file holds a save Engine has not read, and writes nothing over it', async () => {
    const { files, disk, held, notify, engine, pane } = setup();
    const seen = pane.facts('Call the buyer')!;
    // Engine holds the note as it was; the text on disk has a line typed since.
    held.hash = hashOf(textOf(files[PATH]!));
    disk[PATH] = `${textOf(files[PATH]!)}A line typed a moment ago.\n`;
    await pane.setFields('Call the buyer', undefined, { status: 'done' }, seen);
    expect(engine.write).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith("Couldn't update “Call the buyer”: the note has a change Engine has not read yet. Try again in a moment.");
    expect(pane.facts('Call the buyer')!.fields['status']).toBe('open');
  });

  it('a note saved with a byte-order mark is the same note: Obsidian reads it without the mark, Engine hashes it with', async () => {
    // As Obsidian 1.15.1 reads such a file: the mark left out, while Engine's hash is of the file.
    const marked = setup();
    marked.held.hash = hashOf(`\uFEFF${textOf(marked.files[PATH]!)}`);
    await marked.pane.setFields('Call the buyer', undefined, { status: 'done' }, marked.pane.facts('Call the buyer')!);
    expect(marked.engine.write).toHaveBeenCalledTimes(1);
    // And were the mark to come through in what is read, the note is still read as a task.
    const kept = setup();
    kept.disk[PATH] = `\uFEFF${textOf(kept.files[PATH]!)}`;
    await kept.pane.setFields('Call the buyer', undefined, { status: 'done' }, kept.pane.facts('Call the buyer')!);
    expect(kept.engine.write).toHaveBeenCalledTimes(1);
    expect(kept.notify).not.toHaveBeenCalled();
  });

  it('leaves a note that stopped being a task, in the file or as Engine holds it, without writing', async () => {
    const inFile = setup();
    const seen = inFile.pane.facts('Call the buyer')!;
    // The chip, or its menu, was left open while the note became a plain note.
    inFile.files[PATH] = { ...inFile.files[PATH], types: ['note'] };
    await inFile.pane.setFields('Call the buyer', undefined, { status: 'done' }, seen);
    expect(inFile.engine.write).not.toHaveBeenCalled();
    expect(inFile.notify).toHaveBeenCalledWith('“Call the buyer” is not a task any more. Nothing was changed.');
    const inEngine = setup();
    inEngine.held.types = ['note'];
    await inEngine.pane.setFields('Call the buyer', undefined, { status: 'done' }, inEngine.pane.facts('Call the buyer')!);
    expect(inEngine.engine.write).not.toHaveBeenCalled();
    expect(inEngine.notify).toHaveBeenCalledWith('“Call the buyer” is not a task any more. Nothing was changed.');
  });

  it('speaks its own Engine\'s names: the pane\'s vault map, not the plugin\'s, when the two differ', async () => {
    // The Engine address was changed while the pane stayed open: the plugin now holds another
    // Engine's names, and the pane is still connected to the one whose status field is `state`.
    const files: Record<string, Frontmatter> = { [PATH]: { types: ['task'], state: 'todo', status: 'open' } };
    const app = { ...fakeApp(files), vault: { getMarkdownFiles: () => [], read: async (file: { path: string }) => textOf(files[file.path]!) } };
    const engine = {
      read: vi.fn(async (): Promise<EngineNote> => ({ id: 'n1', version: 1, types: ['task'], contentHash: hashOf(textOf(files[PATH]!)) })),
      write: vi.fn(async (_note: EngineNote, _fields: Readonly<Record<string, string | null>>) => {}),
    };
    const chips = new ObsidianTaskChips(app as never, {
      vault: () => ({ vocabulary: DEFAULT_VIEW_VOCABULARY, timeZone: 'UTC' }), typeKey: () => 'types', notify: vi.fn(), write: vi.fn(async () => {}), tools: () => true,
    });
    const paneNames: ViewVocabulary = { ...DEFAULT_VIEW_VOCABULARY, taskStatusField: 'state', taskActiveStatuses: ['todo'], taskDoneStatuses: ['finished'], taskBlockedStatuses: [], taskBacklogStatuses: [], taskIgnoredStatuses: [] };
    const pane = chips.throughEngine(engine, () => ({ vocabulary: paneNames, timeZone: 'America/New_York' }));
    expect(pane.vocabulary()).toBe(paneNames);
    expect(pane.timeZone()).toBe('America/New_York');
    expect(chips.vocabulary()).toBe(DEFAULT_VIEW_VOCABULARY);
    pane.openMenu!({ x: 1, y: 2 }, 'Call the buyer', undefined, pane.facts('Call the buyer')!);
    const titles = lastMenu().items.filter((i): i is StubItem => i !== 'separator').map(i => i.title);
    expect(titles).toContain('finished');
    expect(titles).not.toContain('done');
    lastMenu().items.find((i): i is StubItem => i !== 'separator' && i.title === 'finished')!.click!();
    await vi.waitFor(() => expect(engine.write).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'n1' }), { state: 'finished' }));
  });

  it('says why when Engine refuses or cannot be reached, and puts the chip back', async () => {
    const { notify, pane } = setup({ engineWrite: async () => { throw new Error('Engine refused the change'); } });
    const seen = pane.facts('Call the buyer')!;
    await pane.setFields('Call the buyer', undefined, { status: 'done' }, seen);
    expect(notify).toHaveBeenCalledWith("Couldn't update “Call the buyer”: Engine refused the change");
    expect(pane.facts('Call the buyer')!.fields['status']).toBe('open');
  });

  it('its menu writes through Engine too: a status, a priority, and a day', async () => {
    const { noteWrite, engine, pane } = setup();
    const seen = pane.facts('Call the buyer')!;
    pane.openMenu!({ x: 1, y: 2 }, 'Call the buyer', undefined, seen);
    const item = (title: string) => lastMenu().items.find((i): i is StubItem => i !== 'separator' && i.title === title)!;
    item('done').click!();
    await vi.waitFor(() => expect(engine.write).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'n1' }), { status: 'done' }));
    pane.openMenu!({ x: 1, y: 2 }, 'Call the buyer', undefined, seen);
    item('Due day…').click!();
    item('Tomorrow').click!();
    await vi.waitFor(() => expect(engine.write).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'n1' }), { due: '2026-12-14' }));
    expect(noteWrite).not.toHaveBeenCalled();
  });

  it('the plugin\'s own chips, for the editor and its side tools, still write the note', async () => {
    const { noteWrite, engine, chips } = setup();
    const seen = chips.facts('Call the buyer')!;
    await chips.setFields('Call the buyer', undefined, { status: 'done' }, seen);
    expect(noteWrite).toHaveBeenCalledTimes(1);
    expect(engine.read).not.toHaveBeenCalled();
    expect(engine.write).not.toHaveBeenCalled();
  });
});
