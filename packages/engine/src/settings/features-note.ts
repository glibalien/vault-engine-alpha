import { join } from 'node:path';
import {
  FEATURE_DOMAINS, settingsDomainTitle, settingsNoteOfKey, settingsNotePath,
} from '@vault/settings-registry';
import type { FeatureDomain, FeatureRow, FeatureSection } from '@vault/settings-registry';
import { ContentHashMismatchError, executeMutation } from '../pipeline/execute.js';
import { executeDeletion } from '../pipeline/delete.js';
import { readFileIfExists } from '../pipeline/file-writer.js';
import { sha256 } from '../indexer/hash.js';
import { SUITE_NOTE_FIELD } from '../notes/suite-notes.js';
import type { NoteWriterDeps } from './note.js';

/**
 * The Features notes (#756): `Settings/Curator/Features.md` and `Settings/Engine/Features.md`,
 * written while the engine setting `featureNotes` is on. Each says in words what every feature
 * of its domain does with the current settings (the registry's `settingsFeatures`, the same
 * rows `get-settings` returns) and repeats its notices.
 *
 * - **The Engine's own output.** The suite marker (`vault_engine_projection: settings-features`)
 *   makes it a suite note: never evidence, no embeddings, rendered canonically (#600). It also
 *   sits in the settings folder, which the Curator's sweeps skip.
 * - **When it is written.** In the same call that writes any settings note (`writeSettingsNote`),
 *   so a patch, an edit read back from a settings note and the start-up projection all refresh it.
 *   No background write is added (the owner's line for #568's model table). A change elsewhere
 *   that writes no settings note (a model catalog edit) shows at the next settings write;
 *   `get-settings` is always live.
 * - **Best effort.** A failure is logged and never fails the settings write that called it. An
 *   unread save on disk is never overwritten: the write checks the indexed hash, skips, and the
 *   next settings write tries again.
 * - **Only its own note.** A note at that path without the marker is someone's own: it is never
 *   written over or removed. Turning the setting off removes the note only while its file is
 *   the one the Engine indexed.
 */
export const FEATURES_NOTE_MARKER = 'settings-features';
const NOTE_TITLE = 'Features';

export function featuresNotePath(settingsDir: string, domain: FeatureDomain): string {
  return `${settingsDir}/${settingsDomainTitle(domain)}/${NOTE_TITLE}.md`;
}

const SECTION_ORDER: readonly FeatureSection[] = ['general', 'nightly', 'on-build', 'defaults', 'engine'];

function sectionHeading(section: FeatureSection, curator: Record<string, unknown>): string {
  switch (section) {
    case 'general': return 'General';
    case 'nightly': {
      const at = typeof curator.sweepAt === 'string' && curator.sweepAt !== '' ? curator.sweepAt : '05:00';
      const tz = typeof curator.tz === 'string' && curator.tz.trim() !== '' ? curator.tz.trim() : 'the Curator host\'s time zone';
      return `Every night at ${at} (${tz})`;
    }
    case 'on-build': return 'When you build a wiki or a dossier';
    case 'defaults': return 'Defaults';
    case 'engine': return 'While the Engine runs';
  }
}

/** The group note that holds a feature's first key, as a path link: `[[Settings/Curator/Memories|Memories]]`. */
function groupLink(settingsDir: string, row: FeatureRow): string {
  const note = settingsNoteOfKey(row.domain, row.keys[0] ?? '');
  if (!note) return '';
  const path = settingsNotePath(settingsDir, note).replace(/\.md$/, '');
  return ` [[${path}|${note.group ?? settingsDomainTitle(row.domain)}]]`;
}

/** The note's body: one line per feature, grouped by section, notices under their feature. */
export function featuresNoteBody(
  domain: FeatureDomain, rows: readonly FeatureRow[], settingsDir: string, curator: Record<string, unknown>,
): string {
  const lines: string[] = [
    `# ${settingsDomainTitle(domain)} features`,
    '',
    'Written by the Engine from the settings notes beside it, each time it writes one of them; '
      + 'edits here are overwritten. To change a feature, edit the keys in the note its line links to, '
      + 'or ask an AI caller to change the setting. The engine setting featureNotes turns this note off.',
  ];
  for (const section of SECTION_ORDER) {
    const inSection = rows.filter(r => r.domain === domain && r.section === section);
    if (inSection.length === 0) continue;
    lines.push('', `## ${sectionHeading(section, curator)}`, '');
    for (const row of inSection) {
      const state = row.state ? `${row.state.label}: ` : '';
      lines.push(`- **${row.label}** — ${state}${row.summary}.${groupLink(settingsDir, row)}`);
      for (const notice of row.notices ?? []) lines.push(`  - Notice: ${notice}.`);
    }
  }
  return `${lines.join('\n')}\n`;
}

interface NoteRow { id: string; content_hash: string | null; marked: number }

function noteAt(deps: NoteWriterDeps, relPath: string): NoteRow | undefined {
  return deps.db.prepare(`
    SELECT n.id, n.content_hash,
      EXISTS (SELECT 1 FROM node_fields f WHERE f.node_id = n.id AND f.field_name = ? AND f.value_text = ?) AS marked
    FROM nodes n WHERE n.file_path = ?
  `).get(SUITE_NOTE_FIELD, FEATURES_NOTE_MARKER, relPath) as NoteRow | undefined;
}

/** The disk bytes' hash, or null when there is no file. */
function diskHash(deps: NoteWriterDeps, relPath: string): string | null {
  const text = readFileIfExists(join(deps.vaultPath, relPath));
  return text === null ? null : sha256(text);
}

const warned = new Set<string>();
function warnOnce(key: string, message: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`[settings] ${message}`);
}

function writeNote(deps: NoteWriterDeps, domain: FeatureDomain, rows: readonly FeatureRow[]): void {
  const { db, writeLock, vaultPath, syncLogger, service } = deps;
  const relPath = featuresNotePath(service.settingsDir, domain);
  const existing = noteAt(deps, relPath);
  if (existing && !existing.marked) {
    warnOnce(relPath, `${relPath} is not the Engine's Features note (it has no ${SUITE_NOTE_FIELD}: ${FEATURES_NOTE_MARKER}), so it is left alone; rename it to get the Features note there.`);
    return;
  }
  try {
    executeMutation(db, writeLock, vaultPath, {
      source: 'tool',
      node_id: existing?.id ?? null,
      file_path: relPath,
      title: NOTE_TITLE,
      types: [],
      fields: { [SUITE_NOTE_FIELD]: FEATURES_NOTE_MARKER },
      body: featuresNoteBody(domain, rows, service.settingsDir, service.effective('curator')),
      // Engine-rendered: the note's bytes are the render, links as written.
      canonicalizeLinks: false,
      // Never over a save the index has not read: create only while absent, else only over the indexed bytes.
      expectedDiskContentHash: existing ? existing.content_hash : null,
    }, syncLogger);
  } catch (err) {
    // A save the index has not read yet; the next settings write tries again.
    if (!(err instanceof ContentHashMismatchError)) throw err;
  }
}

function removeNote(deps: NoteWriterDeps, domain: FeatureDomain): void {
  const relPath = featuresNotePath(deps.service.settingsDir, domain);
  const existing = noteAt(deps, relPath);
  if (!existing || !existing.marked) return;
  // Only the bytes the Engine indexed: a save since holds text it has not read.
  const onDisk = diskHash(deps, relPath);
  if (onDisk !== null && onDisk !== existing.content_hash) return;
  executeDeletion(deps.db, deps.writeLock, deps.vaultPath, {
    source: 'tool', node_id: existing.id, file_path: relPath, unlink_file: onDisk !== null,
    reason: 'featureNotes is off',
  });
}

/**
 * Write both Features notes while `featureNotes` is on, or remove the Engine's own when it is
 * off. Never throws: the settings write that calls it has already committed.
 */
export function refreshFeaturesNotes(deps: NoteWriterDeps): void {
  try {
    const on = deps.service.effective('engine').featureNotes === true;
    const rows = on ? deps.service.features() : [];
    for (const domain of FEATURE_DOMAINS) {
      if (on) writeNote(deps, domain, rows);
      else removeNote(deps, domain);
    }
  } catch (err) {
    console.warn(`[settings] the Features notes were not refreshed: ${err instanceof Error ? err.message : String(err)}`);
  }
}
