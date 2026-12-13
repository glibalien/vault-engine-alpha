import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  DOMAINS, FEATURE_DOMAINS, MODEL_JOB_DOMAINS, featureChanges, featureStateChange, modelJobChanges, settingsNotesForKeys,
} from '@vault/settings-registry';
import type { FeatureDomain, ModelJobDomain, SettingsDomain, SettingIssue } from '@vault/settings-registry';
import { ok, fail } from './errors.js';
import type { Issue } from './errors.js';
import type { SettingsService } from '../../settings/service.js';
import type { ModelCatalog } from '../../settings/models.js';
import { projectPendingSettingsNotes, writeSettingsNotes } from '../../settings/note.js';
import type { NoteWriterDeps } from '../../settings/note.js';
import { isDomainSeeded, markDomainSeeded } from '../../settings/store.js';
import { typeKey } from '../../parser/type-key.js';

/** Pseudo-domain name for the read-only, DB-assembled Settings/Models/ catalog. Not a SettingsDomain. */
const MODELS_PSEUDO_DOMAIN = 'models';

function toWarning(i: SettingIssue): Issue {
  return { code: i.code, message: i.message, severity: 'warning', field: i.key };
}

function domainPayload(service: SettingsService, domain: SettingsDomain) {
  return {
    effective: service.effectiveWithAliases(domain),
    stored: service.storedWithAliases(domain),
    version: service.version(domain),
    seeded: service.seeded(domain),
    issues: service.issues(domain),
  };
}

/**
 * The values set at install (VAULT_SETTINGS_DIR, VAULT_ATTACHMENT_DIR, VAULT_TYPE_KEY):
 * reported, not settings.
 */
function folders(service: SettingsService) {
  return { settingsDir: service.settingsDir, attachmentDir: service.attachmentDir, typeKey: typeKey() };
}

function modelsPayload(catalog: ModelCatalog) {
  return {
    catalog: catalog.entries(),
    providers: catalog.providerKeys(),
    version: catalog.version(),
    issues: catalog.issues(),
  };
}

const isJobDomain = (domain: string): domain is ModelJobDomain => (MODEL_JOB_DOMAINS as readonly string[]).includes(domain);
const isFeatureDomain = (domain: string): domain is FeatureDomain => (FEATURE_DOMAINS as readonly string[]).includes(domain);

export function registerGetSettings(server: McpServer, service: SettingsService, catalog: ModelCatalog): void {
  server.tool(
    'get-settings',
    'Return effective + stored settings, version, seeded flag, and current issues per domain, plus the read-only "models" pseudo-domain (the Settings/Models/ catalog). Omit domain for all domains + models. model_jobs (with no domain, or for curator, engine or chat) says which model each job uses: per job its setting key, the catalog title it names (ref) and what runs (model: title, provider, model id), source (explicit, inherited with inherited_from, default, or fixed for a model no setting names, such as Gemini vision or the local embedder), unresolved when the ref names no enabled model (and what runs instead), inactive when the setting has no effect now and why, issue when the settings note holds a refused value (the last good one is in effect), and its output-token cap and reasoning keys with values. features (with no domain, or for curator or engine) reads the keys together as features a person would name (Memories from notes, Adding links, Wiki upkeep, Reading attachments, ...): per feature its label, section, state (id and label, null for a feature with no states), states (every state it has, each with id, label and settable: whether update-settings feature can put it there), a summary of what it does with the current values, the keys it owns, also_reads (keys owned elsewhere that change it), its models, and notices for combinations that switch something on that does nothing or contradict each other. Features are computed from the keys, never stored, and a notice is not a settings issue. The "vault" domain is the vocabulary map (Settings/Vault.md): the kinds of notes (types), fields, status values and folders the suite reads in your notes; a kind or field that is null is none, and what depends on it is off. Its issues name designated types and fields no note has. wiki and curator still report their old names for vault keys (projectType, statusField, wikiDir, topicDir, activeStatuses, ...). settingsDir and attachmentDir are the folders set at install; typeKey is the frontmatter key that holds a note\'s types, also set at install.',
    { domain: z.string().optional() },
    async (params) => {
      const domain = params.domain as string | undefined;
      const knownDomains: readonly string[] = [...DOMAINS, MODELS_PSEUDO_DOMAIN];
      if (domain !== undefined && !knownDomains.includes(domain)) {
        return fail('INVALID_PARAMS', `Unknown settings domain: ${domain}. Known: ${knownDomains.join(', ')}`);
      }
      try {
        if (domain === MODELS_PSEUDO_DOMAIN) {
          return ok({ ...folders(service), domains: { [MODELS_PSEUDO_DOMAIN]: modelsPayload(catalog) } });
        }
        const list = domain ? [domain as SettingsDomain] : DOMAINS;
        const domains: Record<string, unknown> = Object.fromEntries(list.map(d => [d, domainPayload(service, d)]));
        if (domain === undefined) domains[MODELS_PSEUDO_DOMAIN] = modelsPayload(catalog);
        const jobs = domain === undefined ? MODEL_JOB_DOMAINS : isJobDomain(domain) ? [domain] : [];
        const featureDomains = domain === undefined ? FEATURE_DOMAINS : isFeatureDomain(domain) ? [domain] : [];
        return ok({
          ...folders(service), domains,
          ...(jobs.length > 0 ? { model_jobs: service.modelJobs(jobs) } : {}),
          ...(featureDomains.length > 0 ? { features: service.features(featureDomains) } : {}),
        });
      } catch (err) {
        return fail('INTERNAL_ERROR', err instanceof Error ? err.message : String(err));
      }
    },
  );
}

export function registerUpdateSettings(
  server: McpServer, service: SettingsService, noteDeps: NoteWriterDeps,
): void {
  server.tool(
    'update-settings',
    'Patch a settings domain. Omitted keys are unchanged; null resets a key to its default, except in the vault domain, where null sets a kind or field to none (turning off what depends on it); to restore a vault default, pass the default value. Rejected keys surface as warnings. Regenerates the settings notes that show the patched keys (every note for an empty patch). The wiki and curator domains still accept their old names for vault keys (null resets them) and write the vault key. For the curator, engine and chat domains, model_jobs_moved lists the jobs whose model the patch changes ({job, label, from, to}, plus inactive_from/inactive_to when it turns one off or on): changing model moves every job that inherits it. For the curator, engine and vault domains, features_moved lists the features (as get-settings returns them) whose state or summary the patch changes: {feature, label, state_from, state_to (only when the state moved), summary (after), notices}. Instead of patch, feature: {id, state} sets a feature\'s state (get-settings features gives each feature\'s id, domain and states; domain must be the feature\'s): it writes the keys that state needs and nothing else, and a feature already in that state writes nothing. Turning off typing notes stops the whole organization sweep, filing included; features_moved shows such effects. dry_run: true writes nothing and returns would_apply, model_jobs_moved and features_moved for the patch or feature.',
    {
      domain: z.string(),
      patch: z.record(z.string(), z.unknown()).optional().describe('Keys to change; give this or feature'),
      feature: z.object({ id: z.string(), state: z.string() }).optional()
        .describe('Set a feature\'s state instead of keys: its id and a state id, as get-settings features lists them'),
      dry_run: z.boolean().optional().describe('Check the change and list the jobs and features it would move, writing nothing'),
    },
    async (params) => {
      const domain = params.domain as string;
      if (domain === MODELS_PSEUDO_DOMAIN) {
        return fail('INVALID_PARAMS', 'models is read-assembled from Settings/Models/ notes — edit the notes');
      }
      if (!(DOMAINS as readonly string[]).includes(domain)) {
        return fail('INVALID_PARAMS', `Unknown settings domain: ${domain}. Known: ${DOMAINS.join(', ')}`);
      }
      try {
        const d = domain as SettingsDomain;
        const feature = params.feature as { id: string; state: string } | undefined;
        let patch = params.patch as Record<string, unknown> | undefined;
        if (feature && patch && Object.keys(patch).length > 0) {
          return fail('INVALID_PARAMS', 'Give patch or feature, not both.');
        }
        if (feature) {
          const change = featureStateChange(feature.id, feature.state, service.featureInput());
          if (!change.ok) return fail('INVALID_PARAMS', change.error);
          if (change.domain !== d) {
            return fail('INVALID_PARAMS', `${feature.id} is a ${change.domain} feature; call update-settings with domain "${change.domain}".`);
          }
          patch = change.patch;
          // Already in that state: nothing to write (an empty patch would rewrite every note).
          if (Object.keys(patch).length === 0) {
            return ok({ domain: d, feature, ...(params.dry_run ? { dry_run: true, would_apply: [] } : { applied: [] }), features_moved: [] });
          }
        }
        if (!patch) return fail('INVALID_PARAMS', 'Give patch (keys to change) or feature ({id, state}).');
        const featuresOf = (domain: SettingsDomain): domain is 'curator' | 'engine' | 'vault' =>
          domain === 'curator' || domain === 'engine' || domain === 'vault';
        const featuresBefore = featuresOf(d) ? service.features() : null;
        const jobsBefore = isJobDomain(d) ? service.modelJobs() : null;
        if (params.dry_run) {
          const preview = service.previewPatch(d, patch);
          const moved = jobsBefore && isJobDomain(d)
            ? modelJobChanges(jobsBefore, service.modelJobs(MODEL_JOB_DOMAINS, { [d]: preview.stored }))
            : null;
          const featuresMoved = featuresBefore && featuresOf(d)
            ? featureChanges(featuresBefore, service.features(FEATURE_DOMAINS, {
              [d]: preview.stored, ...(preview.vaultStored ? { vault: preview.vaultStored } : {}),
            }))
            : null;
          return ok(
            {
              domain: d, ...(feature ? { feature } : {}), dry_run: true, would_apply: preview.applied,
              ...(moved ? { model_jobs_moved: moved } : {}), ...(featuresMoved ? { features_moved: featuresMoved } : {}),
            },
            preview.issues.map(toWarning),
          );
        }
        const result = service.applyPatch(d, patch, { journalProjection: true });
        const warnings = result.issues.map(toWarning);
        // Service-side seeding contract (Phase 2): any successful programmatic
        // write means this domain is now canonically managed — env seeding for
        // it must never run afterwards (setWikiConfig precedent). Empty patches
        // count: a fresh install with no migrated env vars still seeds.
        if (!isDomainSeeded(noteDeps.db, d)) markDomainSeeded(noteDeps.db, d);
        // The patch already committed (the change is live). If regenerating the
        // note throws, do NOT fail the call — returning INTERNAL_ERROR would
        // report failure on a change that took effect, and the stale note would
        // silently revert it at the next ingest. Surface a warning instead; the
        // next successful write-back (or a re-save) reconciles the file.
        const noteWriteFailed = (noteErr: unknown): void => {
          warnings.push({
            code: 'SETTINGS_NOTE_WRITE_FAILED',
            message: noteErr instanceof Error ? noteErr.message : String(noteErr),
            severity: 'warning',
          });
        };
        // The notes that show the patch's keys (#746); every note for an empty patch.
        const written = settingsNotesForKeys(d, Object.keys(patch));
        try {
          writeSettingsNotes(noteDeps, d, { notes: written, touchedFields: result.applied });
        } catch (noteErr) {
          noteWriteFailed(noteErr);
        }
        // A vault key written by an old name journaled Vault.md: project it too, unless it
        // holds edits not yet read, which its own ingest then merges with the journaled keys.
        // The notes just written are skipped: a failed one keeps its journal for later.
        try {
          projectPendingSettingsNotes(noteDeps, written);
        } catch (noteErr) {
          noteWriteFailed(noteErr);
        }
        const payload = domainPayload(service, d);
        const moved = jobsBefore ? modelJobChanges(jobsBefore, service.modelJobs()) : null;
        const featuresMoved = featuresBefore ? featureChanges(featuresBefore, service.features()) : null;
        return ok(
          {
            domain: d, ...(feature ? { feature } : {}),
            effective: payload.effective, stored: payload.stored, version: payload.version, applied: result.applied,
            ...(moved ? { model_jobs_moved: moved } : {}), ...(featuresMoved ? { features_moved: featuresMoved } : {}),
          },
          warnings,
        );
      } catch (err) {
        return fail('INTERNAL_ERROR', err instanceof Error ? err.message : String(err));
      }
    },
  );
}
