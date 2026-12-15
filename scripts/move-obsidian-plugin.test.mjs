import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { movePlugin, MoveError } from './move-obsidian-plugin.mjs';

const made = [];
afterEach(async () => { for (const path of made.splice(0)) await rm(path, { recursive: true, force: true }); });

const KEY = [{ modifiers: ['Mod', 'Shift'], key: 'K' }];
const SETTINGS = { engineUrl: 'http://localhost:3999/mcp', token: 'fictional', taskTools: true };

async function tree(files) {
  const root = await mkdtemp(join(tmpdir(), 'move-plugin-'));
  made.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), typeof content === 'string' ? content : JSON.stringify(content), path.endsWith('data.json') ? { mode: 0o600 } : {});
  }
  return root;
}
const bundle = (id = 'remembrancer') => tree({ 'main.js': 'new main', 'styles.css': 'new styles', 'manifest.json': { id } });
const vault = (files = {}) => tree({
  '.obsidian/plugins/vault-engine/main.js': 'old main',
  '.obsidian/plugins/vault-engine/manifest.json': { id: 'vault-engine' },
  '.obsidian/plugins/vault-engine/data.json': SETTINGS,
  '.obsidian/community-plugins.json': ['calendar', 'vault-engine', 'quickadd'],
  '.obsidian/hotkeys.json': { 'daily-notes': KEY, 'vault-engine:open-vault-search': KEY },
  '.obsidian/workspace.json': { main: { id: 'a' }, 'left-ribbon': { hiddenItems: { 'vault-engine:Open Vault Engine': true, 'vault-engine:Search vault': false, 'graph:Open graph view': false } } },
  ...files,
});
const json = async (root, path) => JSON.parse(await readFile(join(root, '.obsidian', path), 'utf8'));

test('says what would move and changes nothing without apply', async () => {
  const root = await vault();
  const { steps } = await movePlugin({ vault: root, bundle: await bundle() });
  assert.equal(steps.length, 5);
  assert.deepEqual(await readdir(join(root, '.obsidian', 'plugins')), ['vault-engine']);
  assert.deepEqual(await json(root, 'community-plugins.json'), ['calendar', 'vault-engine', 'quickadd']);
});

test('moves the files, settings, enabled entry, hotkeys and ribbon icons, and leaves the former folder', async () => {
  const root = await vault();
  const { former } = await movePlugin({ vault: root, bundle: await bundle(), apply: true });
  const moved = join(root, '.obsidian', 'plugins', 'remembrancer');
  assert.equal(await readFile(join(moved, 'main.js'), 'utf8'), 'new main');
  assert.deepEqual(await json(root, 'plugins/remembrancer/data.json'), SETTINGS);
  assert.equal((await stat(join(moved, 'data.json'))).mode & 0o777, 0o600);
  assert.deepEqual(await json(root, 'community-plugins.json'), ['calendar', 'remembrancer', 'quickadd']);
  assert.deepEqual(await json(root, 'hotkeys.json'), { 'daily-notes': KEY, 'remembrancer:open-vault-search': KEY });
  assert.deepEqual(await json(root, 'workspace.json'), { main: { id: 'a' }, 'left-ribbon': { hiddenItems: { 'remembrancer:Open Remembrancer': true, 'remembrancer:Search vault': false, 'graph:Open graph view': false } } });
  assert.equal(former, join(root, '.obsidian', 'plugins', 'vault-engine'));
  assert.equal(await readFile(join(former, 'main.js'), 'utf8'), 'old main');
  assert.deepEqual((await movePlugin({ vault: root, bundle: await bundle(), apply: true })).steps, []);
});

test('finishes the rest where a sync service already brought the plugin folder', async () => {
  const root = await vault({
    '.obsidian/plugins/remembrancer/main.js': 'synced main',
    '.obsidian/plugins/remembrancer/manifest.json': { id: 'remembrancer' },
    '.obsidian/plugins/remembrancer/styles.css': 'synced styles',
    '.obsidian/plugins/remembrancer/data.json': { ...SETTINGS, token: 'newer' },
    '.obsidian/community-plugins.json': ['remembrancer'],
    '.obsidian/hotkeys.json': { 'remembrancer:open-vault-search': [], 'vault-engine:open-vault-search': KEY },
  });
  // No build is needed: the files are already there.
  const { steps } = await movePlugin({ vault: root, bundle: '/nonexistent', apply: true });
  assert.equal(steps.length, 2);
  assert.equal((await json(root, 'plugins/remembrancer/data.json')).token, 'newer');
  assert.deepEqual(await json(root, 'hotkeys.json'), { 'remembrancer:open-vault-search': [] });
});

test('copies all the plugin files again when only some are there, or they are the former plugin\'s', async () => {
  for (const partial of [
    { 'main.js': 'half' },
    { 'main.js': 'half', 'manifest.json': { id: 'remembrancer' } },
    { 'main.js': 'old', 'styles.css': 'old', 'manifest.json': { id: 'vault-engine' } },
  ]) {
    const root = await vault(Object.fromEntries(Object.entries(partial).map(([file, content]) => [`.obsidian/plugins/remembrancer/${file}`, content])));
    // Without a build to copy from, it refuses rather than turn on a plugin Obsidian cannot load.
    await assert.rejects(movePlugin({ vault: root, bundle: '/nonexistent', apply: true }), MoveError);
    assert.deepEqual(await json(root, 'community-plugins.json'), ['calendar', 'vault-engine', 'quickadd']);
    await movePlugin({ vault: root, bundle: await bundle(), apply: true });
    const moved = join(root, '.obsidian', 'plugins', 'remembrancer');
    assert.deepEqual((await readdir(moved)).sort(), ['data.json', 'main.js', 'manifest.json', 'styles.css']);
    assert.equal(await readFile(join(moved, 'main.js'), 'utf8'), 'new main');
    assert.equal((await json(root, 'plugins/remembrancer/manifest.json')).id, 'remembrancer');
  }
});

test('never replaces settings saved under the new ID, and says so when they have no token', async () => {
  const theirs = { engineUrl: 'http://localhost:4000/mcp', token: '', taskTools: false };
  const root = await vault({ '.obsidian/plugins/remembrancer/data.json': theirs, '.obsidian/community-plugins.json': ['vault-engine', 'remembrancer'] });
  const { steps, notes } = await movePlugin({ vault: root, bundle: await bundle(), apply: true });
  assert.deepEqual(await json(root, 'plugins/remembrancer/data.json'), theirs);
  assert.ok(!steps.some(step => step.startsWith('Settings')));
  assert.match(notes.join(), /kept the ones already in .*data\.json, which have no Engine token\. To use the former ones instead, delete that file/);
  assert.deepEqual(await json(root, 'community-plugins.json'), ['remembrancer']);

  await rm(join(root, '.obsidian', 'plugins', 'remembrancer', 'data.json'));
  assert.deepEqual((await movePlugin({ vault: root, apply: true })).notes, []);
  assert.deepEqual(await json(root, 'plugins/remembrancer/data.json'), SETTINGS);
});

test('a plugin that was turned off stays off', async () => {
  const root = await vault({ '.obsidian/community-plugins.json': ['calendar'] });
  await movePlugin({ vault: root, bundle: await bundle(), apply: true });
  assert.deepEqual(await json(root, 'community-plugins.json'), ['calendar']);
});

test('refuses before changing anything: no vault, no plugin, an old or missing build, a broken file', async () => {
  const refuses = async (root, built, pattern) => {
    await assert.rejects(movePlugin({ vault: root, bundle: built, apply: true }), error => error instanceof MoveError && pattern.test(error.message));
  };
  await refuses(await tree({ 'Inbox.md': '' }), await bundle(), /not an Obsidian vault/);
  await refuses(await tree({ '.obsidian/app.json': {} }), await bundle(), /not installed/);
  await refuses(await vault(), await bundle('vault-engine'), /has the ID "vault-engine"/);
  await refuses(await vault(), await tree({ 'manifest.json': { id: 'remembrancer' } }), /has no main\.js or styles\.css/);
  const broken = await vault({ '.obsidian/hotkeys.json': '{ half' });
  await refuses(broken, await bundle(), /hotkeys\.json is not valid JSON/);
  assert.deepEqual(await readdir(join(broken, '.obsidian', 'plugins')), ['vault-engine']);
});
