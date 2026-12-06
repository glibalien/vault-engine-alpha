import { modelKeyChain } from '@vault/settings-registry';
import type { Config } from './config.js';

/** The Curator's model settings that fall back to another when empty, and `model` they end at.
 *  `fieldGuessModel` is not one: it has no fallback, and a job without it does not run. */
export type InheritingModelKey =
  | 'model' | 'wikiPlanningModel' | 'wikiPageModel' | 'wikiHomeModel' | 'topicEarlyRefreshAssessmentModel'
  | 'memorySweepModel' | 'conversationSweepModel' | 'conversationCaptureModel' | 'conversationCaptureCoverageModel'
  | 'reconcileModel' | 'orgSweepModel' | 'journalModel';

type ModelConfig = Partial<Pick<Config, Exclude<InheritingModelKey, 'model'>>> & Pick<Config, 'model'>;

/**
 * The setting whose model the job behind `key` runs on: `key` itself when it names a model,
 * else the first setting it inherits from that does (`inheritsFrom` in @vault/settings-registry).
 * The settings table (`get-settings` `model_jobs`, the Models note) follows the same chain (#568).
 */
export function modelSettingOf(config: ModelConfig, key: InheritingModelKey): InheritingModelKey {
  for (const at of modelKeyChain('curator', key) as InheritingModelKey[]) {
    const value = config[at];
    if (typeof value === 'string' && value !== '') return at;
  }
  return 'model';
}

/** The model (a resolved provider id) the job behind `key` runs on. */
export function jobModel(config: ModelConfig, key: InheritingModelKey): string {
  return config[modelSettingOf(config, key)] ?? config.model;
}
