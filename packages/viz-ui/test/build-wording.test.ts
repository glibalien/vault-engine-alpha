import { describe, expect, it } from 'vitest';
import { BUILD_TIME, buildSent, notStartedYet, whileItRuns, type BuildTarget } from '../src/wiki-build-text.js';

describe('one voice for every build dialog (#764)', () => {
  it('gives an honest time in one place: usually short, but 5–10 minutes or more', () => {
    expect(BUILD_TIME.wiki).toBe('This usually takes a few minutes, but can take 5–10 minutes or more.');
    expect(BUILD_TIME.dossier).toBe('This usually takes a minute or two, but can take 5–10 minutes or more.');
  });

  it('says before the paid click that nothing has started, naming the button that starts it', () => {
    expect(notStartedYet('Rebuild wiki')).toBe('Nothing has started yet. This check was free; press “Rebuild wiki” to start.');
  });

  it('leads with whether it started or is queued, and that closing is safe, once the start is in', () => {
    expect(buildSent(false)).toBe('Started. You can close this: it keeps running in Curator.');
    expect(buildSent(true)).toBe('Queued in Curator. You can close this: it still runs when its turn comes.');
  });

  it('says once what to expect while a build runs: where to look, what a failure leaves and costs, how to retry', () => {
    // Closing is safe is said by buildSent, first and once.
    const close = 'The wiki panel on the note shows how it stands. ';
    const paid = ' Calls already made are still paid for, from today\'s Curator budget. To try again, check the page first'
      + ' (rarely, a build reported as failed still wrote it), then';
    const cases: Array<[BuildTarget, string, string]> = [
      // "Normally": a write that timed out after the Engine took it is reported as a failure (Codex, #810).
      ['wiki', 'If it fails, the wiki normally keeps its last build.', 'rebuild it'],
      ['first wiki', 'If it fails, the wiki stays registered, normally with its empty home.', 'rebuild it'],
      ['first topic wiki', 'If it fails, the wiki stays registered, normally with nothing built yet.', 'rebuild it'],
      ['dossier', 'If it fails, the dossier normally keeps its last build.', 'build it again'],
      ['first dossier', 'If it fails, its page normally stays, saying what happened.', 'build it again'],
    ];
    for (const [target, leaves, again] of cases) {
      expect(whileItRuns(target)).toBe(`${close}${leaves}${paid} ${again} from the wiki panel.`);
    }
  });
});
