import { vi } from 'vitest';
import { parseYaml, stringifyYaml, TFile, TFolder, type TAbstractFile } from 'obsidian';

/** A note as Obsidian gives it: its path, name and basename. */
export function stubFile(path: string): TFile {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '/';
  return Object.assign(new TFile(), { path, name, basename: name.replace(/\.md$/, ''), extension: 'md', parent: { path: folder } });
}

const FRONTMATTER = /^---\n([\s\S]*?)\n---\n?/;
/** A note's frontmatter as Obsidian's cache gives it. */
export function frontmatterOf(text: string): Record<string, unknown> {
  const match = FRONTMATTER.exec(text);
  return match ? (parseYaml(match[1]!) as Record<string, unknown>) ?? {} : {};
}

/** Obsidian's vault as the task tools use it: notes by path with their text, and folders. */
export function fakeVault(initial: Record<string, string> = {}, folders: string[] = []) {
  const notes = new Map<string, string>(Object.entries(initial));
  const dirs = new Set<string>(folders);
  /** Paths on disk that Obsidian has not read: a create of one fails. */
  const unread = new Set<string>();
  const vault = {
    getAbstractFileByPath: (path: string): TAbstractFile | null =>
      notes.has(path) ? stubFile(path) : dirs.has(path) ? Object.assign(new TFolder(), { path, name: path }) : null,
    create: vi.fn(async (path: string, text: string): Promise<TFile> => {
      if (notes.has(path) || unread.has(path)) throw new Error('File already exists.');
      notes.set(path, text);
      return stubFile(path);
    }),
    createFolder: vi.fn(async (path: string) => {
      if (dirs.has(path)) throw new Error('Folder already exists.');
      dirs.add(path);
      return Object.assign(new TFolder(), { path, name: path });
    }),
    getMarkdownFiles: (): TFile[] => [...notes.keys()].map(stubFile),
    read: vi.fn(async (file: TFile): Promise<string> => notes.get(file.path) ?? ''),
    cachedRead: vi.fn(async (file: TFile): Promise<string> => notes.get(file.path) ?? ''),
    process: vi.fn(async (file: TFile, fn: (text: string) => string): Promise<string> => {
      const next = fn(notes.get(file.path) ?? '');
      notes.set(file.path, next);
      return next;
    }),
  };
  const folderOf = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  const fileManager = {
    /** As Obsidian: the frontmatter is parsed, handed over, and written back; a throw writes nothing. */
    processFrontMatter: vi.fn(async (file: TFile, fn: (frontmatter: Record<string, unknown>) => void): Promise<void> => {
      const text = notes.get(file.path) ?? '';
      const frontmatter = frontmatterOf(text);
      fn(frontmatter);
      const body = text.replace(FRONTMATTER, '');
      notes.set(file.path, `---\n${stringifyYaml(frontmatter)}---\n${body}`);
    }),
    /** As Obsidian: the note moves, and the TFile is the same object under its new path. */
    renameFile: vi.fn(async (file: TFile, newPath: string): Promise<void> => {
      if (notes.has(newPath)) throw new Error('Destination file already exists!');
      notes.set(newPath, notes.get(file.path) ?? '');
      notes.delete(file.path);
      Object.assign(file, stubFile(newPath));
    }),
    /** As Obsidian with its defaults: a wikilink by name, by path when the name is shared. */
    generateMarkdownLink: vi.fn((file: TFile, _sourcePath: string, subpath = '', alias?: string) => {
      const shared = [...notes.keys()].filter(path => stubFile(path).basename === file.basename).length > 1;
      return `[[${shared ? file.path.replace(/\.md$/, '') : file.basename}${subpath}${alias ? `|${alias}` : ''}]]`;
    }),
  };
  const metadataCache = {
    getFileCache: (file: TFile) => ({ frontmatter: frontmatterOf(notes.get(file.path) ?? '') }),
    /** As Obsidian: the name alone, or the path when another note shares the name. */
    fileToLinktext: (file: TFile, _sourcePath: string, _omitMdExtension?: boolean): string => {
      const shared = [...notes.keys()].filter(path => stubFile(path).basename === file.basename).length > 1;
      return shared ? file.path.replace(/\.md$/, '') : file.basename;
    },
    /** As Obsidian resolves a link: a path from the linking note's folder first, then from the
     *  vault's root, then a note of that name anywhere. */
    getFirstLinkpathDest: (linkpath: string, sourcePath: string): TFile | null => {
      const clean = linkpath.replace(/^\.\//, '');
      const candidates = [`${folderOf(sourcePath)}/${clean}`.replace(/^\//, ''), clean];
      for (const candidate of candidates) for (const path of [candidate, `${candidate}.md`]) if (notes.has(path)) return stubFile(path);
      if (linkpath.includes('/')) return null;
      const byName = [...notes.keys()].find(path => stubFile(path).basename === clean.replace(/\.md$/, ''));
      return byName ? stubFile(byName) : null;
    },
    /** As Obsidian: for each note, the notes the `[[links]]` in its text and frontmatter open. */
    get resolvedLinks(): Record<string, Record<string, number>> {
      return Object.fromEntries([...notes].map(([path, text]) => {
        const counts: Record<string, number> = {};
        for (const [, target] of text.matchAll(/\[\[([^\]|#]+)[^\]]*\]\]/g)) {
          const opened = metadataCache.getFirstLinkpathDest(target!, path);
          if (opened !== null) counts[opened.path] = (counts[opened.path] ?? 0) + 1;
        }
        return [path, counts];
      }));
    },
  };
  return { app: { vault, fileManager, metadataCache }, notes, dirs, unread };
}
