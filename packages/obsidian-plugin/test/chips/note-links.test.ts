import { describe, expect, it } from 'vitest';
import { noteLinks, touches } from '../../src/chips/note-links.js';

describe('noteLinks: the wikilinks in a note\'s text (#564)', () => {
  it('finds links with their note and label, at their place in the note', () => {
    expect(noteLinks('Do [[Call the buyer]], then [[Plan#Next|the plan]].', 100)).toEqual([
      { from: 103, to: 121, link: 'Call the buyer', target: 'Call the buyer', label: 'Call the buyer' },
      { from: 128, to: 150, link: 'Plan#Next', target: 'Plan', label: 'the plan' },
    ]);
  });

  it('leaves out embeds and links to a heading of the same note', () => {
    expect(noteLinks('![[diagram.png]] and [[#Later]]')).toEqual([]);
  });

  it('says when a selection touches a link, its edges included', () => {
    const link = { from: 10, to: 20 };
    expect(touches(link, [{ from: 0, to: 9 }])).toBe(false);
    expect(touches(link, [{ from: 20, to: 20 }])).toBe(true);
    expect(touches(link, [{ from: 5, to: 12 }])).toBe(true);
  });
});
