#!/usr/bin/env node
/**
 * Move the Obsidian plugin from its former ID, `vault-engine`, to `remembrancer`.
 *
 *   node scripts/move-obsidian-plugin.mjs <vault>            # say what would change
 *   node scripts/move-obsidian-plugin.mjs <vault> --apply    # change it, with Obsidian closed
 *
 * Obsidian keeps a plugin's folder, its place in the enabled list, its hotkeys and its
 * hidden ribbon icons under the plugin's ID, so all four move together. Open panes are
 * saved under view names, which did not change. The former folder stays, turned off: its
 * `data.json` is the way back, and Obsidian's own uninstall removes it.
 *
 * Each step that is already done is skipped, so it is safe to run again: on a second
 * computer, where a sync service brought some of the files and not others.
 */
import { copyFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const FORMER_ID = 'vault-engine';
const ID = 'remembrancer';
const BUNDLE = ['main.js', 'manifest.json', 'styles.css'];
/** Ribbon icons are saved by title, and this one's title changed with the name. */
const RIBBON_TITLES = { 'Open Vault Engine': 'Open Remembrancer' };
const DEFAULT_BUNDLE = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'obsidian-plugin');

export class MoveError extends Error {}

/** Returns one line per thing it changed, or would change without `apply`, and notes on what it left for the user. */
export async function movePlugin({ vault, bundle = DEFAULT_BUNDLE, apply = false }) {
  const config = join(vault, '.obsidian');
  const former = join(config, 'plugins', FORMER_ID);
  const current = join(config, 'plugins', ID);
  if (!(await exists(config))) throw new MoveError(`${vault} has no .obsidian folder, so it is not an Obsidian vault.`);
  if (!(await exists(former)) && !(await exists(current))) throw new MoveError(`The plugin is not installed in ${vault}.`);

  // Everything is read and checked before the first write.
  const steps = [];
  const notes = [];
  // Some of the files, from a sync service or a run that was stopped, are not a plugin Obsidian can load.
  if ((await missingFiles(current)).length > 0 || (await readJson(join(current, 'manifest.json')))?.id !== ID) {
    const missing = await missingFiles(bundle);
    const manifest = await readJson(join(bundle, 'manifest.json'));
    if (missing.length > 0) throw new MoveError(`${bundle} has no ${missing.join(' or ')}. Build the plugin first: npm run build -w vault-obsidian`);
    if (manifest?.id !== ID) throw new MoveError(`The plugin in ${bundle} has the ID "${manifest?.id}", not "${ID}". Update the checkout and build it again.`);
    steps.push([`Plugin files: copy to ${current}`, async () => {
      await mkdir(current, { recursive: true });
      for (const file of BUNDLE) await copyWhole(join(bundle, file), join(current, file));
    }]);
  }

  // Settings already saved under the new ID are never replaced: nothing in them says whether they are the user's.
  const settingsPath = join(current, 'data.json');
  const formerSettings = await readJson(join(former, 'data.json'));
  const settings = await readJson(settingsPath);
  if (formerSettings && !settings) {
    steps.push(['Settings: copy data.json (addresses, tokens, keys, switches)', async () => {
      await mkdir(current, { recursive: true });
      await copyWhole(join(former, 'data.json'), settingsPath);
    }]);
  } else if (formerSettings?.token && !settings.token) {
    notes.push(`Settings: kept the ones already in ${settingsPath}, which have no Engine token. To use the former ones instead, delete that file and run this again.`);
  }

  const enabledPath = join(config, 'community-plugins.json');
  const enabled = await readJson(enabledPath);
  if (Array.isArray(enabled) && enabled.includes(FORMER_ID)) {
    const next = enabled.map(id => id === FORMER_ID ? ID : id);
    steps.push([`Enabled plugins: ${FORMER_ID} off, ${ID} on`, () => writeJson(enabledPath, [...new Set(next)])]);
  }

  const hotkeysPath = join(config, 'hotkeys.json');
  const hotkeys = renameKeys(await readJson(hotkeysPath), command => command);
  if (hotkeys) steps.push([`Hotkeys: ${hotkeys.moved.join(', ')}`, () => writeJson(hotkeysPath, hotkeys.next)]);

  const workspacePath = join(config, 'workspace.json');
  const workspace = await readJson(workspacePath);
  const ribbon = renameKeys(workspace?.['left-ribbon']?.hiddenItems, title => RIBBON_TITLES[title] ?? title);
  if (ribbon) {
    steps.push([`Ribbon icons, shown or hidden as before: ${ribbon.moved.join(', ')}`, () => writeJson(workspacePath, {
      ...workspace, 'left-ribbon': { ...workspace['left-ribbon'], hiddenItems: ribbon.next },
    })]);
  }

  if (apply) for (const [, run] of steps) await run();
  return { steps: steps.map(([line]) => line), notes, former: await exists(former) ? former : null };
}

/** `vault-engine:x` keys under the new ID, in place; one already set under the new ID wins. Null when there are none. */
function renameKeys(record, rename) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  const prefix = `${FORMER_ID}:`;
  const moved = [];
  const entries = [];
  for (const [key, value] of Object.entries(record)) {
    if (!key.startsWith(prefix)) { entries.push([key, value]); continue; }
    const name = rename(key.slice(prefix.length));
    moved.push(name);
    if (!Object.hasOwn(record, `${ID}:${name}`)) entries.push([`${ID}:${name}`, value]);
  }
  return moved.length > 0 ? { moved, next: Object.fromEntries(entries) } : null;
}

async function missingFiles(dir) {
  const missing = [];
  for (const file of BUNDLE) if (!(await exists(join(dir, file)))) missing.push(file);
  return missing;
}

async function exists(path) {
  return stat(path).then(() => true, () => false);
}

/** The file's JSON, or null when there is no file. A file that is not JSON stops the move. */
async function readJson(path) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new MoveError(`${path} is not valid JSON, so nothing was changed.`);
  }
}

/** Like `writeJson`: a run that is stopped never leaves half a file. The copy keeps the file's mode. */
async function copyWhole(from, to) {
  await copyFile(from, `${to}.moving`);
  await rename(`${to}.moving`, to);
}

/** Written beside the file and renamed over it, so Obsidian never reads half a file. */
async function writeJson(path, value) {
  const draft = `${path}.moving`;
  await writeFile(draft, JSON.stringify(value, null, 2));
  await rename(draft, path);
}

async function main(argv) {
  const apply = argv.includes('--apply');
  const at = argv.indexOf('--bundle');
  const bundle = at === -1 ? undefined : argv[at + 1];
  const [vault, ...rest] = argv.filter((arg, index) => arg !== '--apply' && (at === -1 || (index !== at && index !== at + 1)));
  if (!vault || rest.length > 0 || vault.startsWith('--') || (at !== -1 && !bundle)) {
    console.error('Usage: node scripts/move-obsidian-plugin.mjs <vault> [--apply] [--bundle <folder with the built plugin>]');
    return 2;
  }
  const { steps, notes, former } = await movePlugin({ vault: resolve(vault), apply, ...(bundle ? { bundle: resolve(bundle) } : {}) });
  if (steps.length === 0) {
    console.log(`Nothing to move: ${vault} already uses "${ID}".`);
    for (const note of notes) console.log(`- ${note}`);
    return 0;
  }
  console.log(apply ? 'Moved:' : 'Would move:');
  for (const line of [...steps, ...notes]) console.log(`- ${line}`);
  if (!apply) console.log('Nothing was changed. Quit Obsidian on this computer, then run this again with --apply.');
  else if (former) console.log(`Open Obsidian and check the plugin. The former copy stays in ${former}, turned off; uninstall "Vault Engine" in Settings → Community plugins when you no longer need it.`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => {
    console.error(error instanceof MoveError ? error.message : error);
    process.exitCode = 1;
  });
}
