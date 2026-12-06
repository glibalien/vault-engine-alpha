import { describe, expect, it } from 'vitest';
import { jobModel, modelSettingOf } from '../src/job-model.js';

// Resolved provider ids, as buildRuntimeConfig leaves them on Config.
const config = {
  model: 'main-id',
  wikiPlanningModel: null,
  wikiPageModel: 'page-id',
  wikiHomeModel: null,
  topicEarlyRefreshAssessmentModel: null,
  memorySweepModel: null,
  conversationSweepModel: 'chat-sweep-id',
  conversationCaptureModel: 'capture-id',
  conversationCaptureCoverageModel: null,
  reconcileModel: null,
  orgSweepModel: null,
  journalModel: null,
};

describe('the model a Curator job runs on (#568)', () => {
  it('is its own setting\'s when set', () => {
    expect(jobModel(config, 'wikiPageModel')).toBe('page-id');
    expect(modelSettingOf(config, 'wikiPageModel')).toBe('wikiPageModel');
    expect(jobModel(config, 'conversationSweepModel')).toBe('chat-sweep-id');
  });

  it('is the main model\'s when its own is empty, as every `?? config.model` read it', () => {
    for (const key of ['wikiPlanningModel', 'wikiHomeModel', 'topicEarlyRefreshAssessmentModel', 'memorySweepModel',
      'reconcileModel', 'orgSweepModel', 'journalModel'] as const) {
      expect(jobModel(config, key), key).toBe('main-id');
      expect(modelSettingOf(config, key), key).toBe('model');
    }
  });

  it('follows the coverage check through the capture model before the main model', () => {
    expect(jobModel(config, 'conversationCaptureCoverageModel')).toBe('capture-id');
    expect(modelSettingOf(config, 'conversationCaptureCoverageModel')).toBe('conversationCaptureModel');
    expect(jobModel({ ...config, conversationCaptureModel: null }, 'conversationCaptureCoverageModel')).toBe('main-id');
  });

  it('reads an empty string as no model, as the on-demand jobs did', () => {
    expect(modelSettingOf({ ...config, memorySweepModel: '' }, 'memorySweepModel')).toBe('model');
  });
});
