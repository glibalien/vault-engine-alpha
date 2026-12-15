import { defineConfig } from 'vitest/config';

/**
 * Tests that start a real Engine process several times. In a full run every core is busy, and
 * one of these waited out its 120 s start (#853), so they run on their own after the rest.
 */
const RUN_ALONE = ['tests/integration/type-key-startup.test.ts'];

export default defineConfig({
  test: {
    // A full run fills every core, and a test doing real file and database work can wait
    // five to ten times its own time for a turn (#853). Tests that assert a time budget do it
    // in the test body, so a longer limit hides nothing they check.
    testTimeout: 15_000,
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      'tests/perf/**',
      // Real-model tests run through `npm run test:model` and fail closed when prerequisites are missing.
      'tests/**/*.model.test.ts',
      // Git worktrees live under .claude/worktrees/; without this, a root
      // `vitest run` discovers their nested test copies (double-running the
      // suite and slipping the excluded perf tests past `tests/perf/**`).
      '**/.claude/**',
    ],
    projects: [
      { extends: true, test: { name: 'engine', exclude: RUN_ALONE } },
      // groupOrder 1 starts only after the group above has finished.
      { extends: true, test: { name: 'engine-alone', include: RUN_ALONE, sequence: { groupOrder: 1 } } },
    ],
  },
});
