// Tests for export-tree.mjs's --since: vault terms the published tree already holds are not
// reported again. Dependency-free: node --test. Every name here is made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTerms } from './private-terms.mjs';

const script = fileURLToPath(new URL('./export-tree.mjs', import.meta.url));

/** A git repository whose commits are named by tag, and a private terms directory. */
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'export-tree-since-'));
  const repo = join(root, 'repo');
  const terms = join(root, 'terms');
  mkdirSync(repo);
  mkdirSync(terms);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: repo, encoding: 'utf8' });
  git('init', '-q');
  writeFileSync(join(terms, 'owner-names.txt'), 'Quillon\n');
  writeFileSync(join(terms, 'vault-terms.json'), JSON.stringify({
    builtAt: '2026-01-01T00:00:00.000Z',
    noteCount: 2,
    ...buildTerms([{ title: 'Orchid Ledger' }, { title: 'Harbourline Freight', types: ['company'] }]),
  }));
  const commit = (tag, files) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), text);
    }
    git('add', '-A');
    git('commit', '-q', '-m', tag);
    git('tag', tag);
  };
  const run = (...args) => spawnSync(process.execPath, [script, ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, VAULT_ENGINE_PRIVATE_TERMS: terms },
  });
  return { root, repo, commit, run, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('--since leaves out vault terms the published tree already holds, and says how many', () => {
  const t = setup();
  try {
    t.commit('a', { 'README.md': 'Ask about Orchid Ledger.\n' });
    t.commit('b', { 'notes.md': 'Orchid Ledger again.\n' });

    const full = t.run('--check', 'b');
    assert.equal(full.status, 1);
    assert.match(full.stderr, /private-term \(title\) "orchid ledger"/);

    const since = t.run('--check', 'b', '--since', 'a');
    assert.equal(since.status, 0, since.stderr);
    assert.match(since.stdout, /no safety findings .*1 vault term already in a not reported/);
  } finally {
    t.cleanup();
  }
});

test('--since counts a name as published when the snapshot holds it only inside a title', () => {
  const t = setup();
  try {
    t.commit('a', { 'README.md': 'Harbourline Freight signed.\n' });
    t.commit('b', { 'notes.md': 'Ask Harbourline again.\n' });

    const full = t.run('--check', 'b');
    assert.equal(full.status, 1);
    assert.match(full.stderr, /private-term \(name\) "harbourline"/);

    const since = t.run('--check', 'b', '--since', 'a');
    assert.equal(since.status, 0, since.stderr);
  } finally {
    t.cleanup();
  }
});

test('--since still reports a term the published tree lacks, and only that one', () => {
  const t = setup();
  try {
    t.commit('a', { 'README.md': 'Ask about Orchid Ledger.\n' });
    t.commit('c', { 'notes.md': 'Orchid Ledger and Harbourline Freight met.\n' });

    const result = t.run('--check', 'c', '--since', 'a');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /private-term \(title\) "harbourline freight"/);
    assert.doesNotMatch(result.stderr, /orchid ledger/);
    assert.match(result.stderr, /1 vault term already in a not reported/);
  } finally {
    t.cleanup();
  }
});

test('a file the export leaves out was never published, so its terms still count as new', () => {
  const t = setup();
  try {
    t.commit('a', { 'README.md': 'Hello.\n', 'docs/superpowers/notes.md': 'Harbourline Freight call.\n' });
    t.commit('c', { 'notes.md': 'Harbourline Freight met.\n' });

    const result = t.run('--check', 'c', '--since', 'a');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /private-term \(title\) "harbourline freight"/);
  } finally {
    t.cleanup();
  }
});

test('--since never hides the owner\'s name or a fixed-shape finding', () => {
  const t = setup();
  try {
    t.commit('a', { 'README.md': 'Written by Quillon.\n' });
    t.commit('d', { 'notes.md': 'Quillon again.\n' });

    const result = t.run('--check', 'd', '--since', 'a');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /owner-name/);
  } finally {
    t.cleanup();
  }
});

test('--since writes the tree when nothing new is found, and refuses a ref that is not a commit', () => {
  const t = setup();
  try {
    t.commit('a', { 'README.md': 'Ask about Orchid Ledger.\n' });
    t.commit('b', { 'notes.md': 'Orchid Ledger again.\n' });
    const out = join(t.root, 'out');

    const written = t.run(out, 'b', '--since', 'a');
    assert.equal(written.status, 0, written.stderr);
    assert.ok(existsSync(join(out, 'notes.md')));

    const bad = t.run('--check', 'b', '--since', 'no-such-ref');
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /--since/);
    assert.equal(t.run('--check', 'b', '--since').status, 2);
  } finally {
    t.cleanup();
  }
});
