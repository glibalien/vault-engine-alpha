import { describe, expect, it } from 'vitest';
import { inlineReferenceLinks, outsideCode, readTaskLine, referenceDefinitions, rewriteLinks, taskLineBody, type WrittenLink } from '../../src/tasks/line.js';
import { MAX_NAME_BYTES, MAX_TITLE_LENGTH } from '../../src/tasks/new-task.js';
import type { TaskSchema } from '../../src/engine/task-schema.js';
import { TASK_SCHEMA, VAULT } from './fixtures.js';

const read = (line: string, schema: TaskSchema = TASK_SCHEMA, vault = VAULT) => readTaskLine(line, schema, vault);

describe('readTaskLine: a line of a note as a task (#814)', () => {
  it.each([
    ['- [ ] Call the buyer', '- ', 'Call the buyer', false],
    ['- [x] Call the buyer', '- ', 'Call the buyer', true],
    ['- [X] Call the buyer', '- ', 'Call the buyer', true],
    ['- [/] Call the buyer', '- ', 'Call the buyer', false],
    ['* Call the buyer', '* ', 'Call the buyer', false],
    ['+ Call the buyer', '+ ', 'Call the buyer', false],
    ['3. Call the buyer', '3. ', 'Call the buyer', false],
    ['3) [ ] Call the buyer', '3) ', 'Call the buyer', false],
    ['## Call the buyer', '## ', 'Call the buyer', false],
    ['Call the buyer', '', 'Call the buyer', false],
    ['    - [ ] Call the buyer', '    - ', 'Call the buyer', false],
    ['\t- Call the buyer', '\t- ', 'Call the buyer', false],
    ['> - [ ] Call the buyer', '> - ', 'Call the buyer', false],
    ['> > Call the buyer', '> > ', 'Call the buyer', false],
    ['-   Call   the  buyer  ', '-   ', 'Call the buyer', false],
  ])('%j keeps %j in front and titles the task %j', (line, prefix, title, done) => {
    expect(read(line)).toMatchObject({ prefix, title, done, links: [], blockId: null, cutFrom: null });
  });

  it.each(['', '   ', '- ', '- [ ]', '- [ ] ', '---', '***', '- - -', '> ', '## ', '^abc123'])('makes nothing of %j', line => {
    expect(read(line)).toBeNull();
  });

  it('a ticked box makes the task done: the status a tick gives, and the writer adds the completed day (#841)', () => {
    expect(read('- [x] Call the buyer')!.fields).toEqual({ status: 'done' });
    expect(read('- [x] Call the buyer', TASK_SCHEMA, { ...VAULT, taskTickStatus: 'finished' })!.fields).toEqual({ status: 'finished' });
    // No status field: nothing to set.
    expect(read('- [x] Call the buyer', TASK_SCHEMA, { ...VAULT, taskStatusField: null })!.fields).toEqual({});
    expect(read('- [ ] Call the buyer')!.fields).toEqual({});
  });

  it("moves tags to the kind's tags field, each once, and leaves numbers and other marks alone", () => {
    expect(read('- [ ] Call the buyer #sales #q4/deals #sales about PR #12 @work 📅 2026-12-20')).toMatchObject({
      title: 'Call the buyer about PR #12 @work 📅 2026-12-20',
      fields: { tags: ['sales', 'q4/deals'] },
    });
    expect(read('#sales Call the buyer')).toMatchObject({ prefix: '', title: 'Call the buyer', fields: { tags: ['sales'] } });
  });

  it('keeps a tag as a word of the title when the kind has no tags list', () => {
    const noTags: TaskSchema = { ...TASK_SCHEMA, fields: TASK_SCHEMA.fields.filter(f => f.name !== 'tags') };
    expect(read('- Call the buyer #sales', noTags)).toMatchObject({ title: 'Call the buyer sales', fields: {} });
    const textTags: TaskSchema = { ...TASK_SCHEMA, fields: TASK_SCHEMA.fields.map(f => f.name === 'tags' ? { ...f, type: 'string' as const, listItemType: null } : f) };
    expect(read('- Call the buyer #sales', textTags)).toMatchObject({ title: 'Call the buyer sales', fields: {} });
  });

  it('writes links as the words they show, and keeps what they pointed to', () => {
    expect(read('- [ ] Call [[People/Avery|the buyer]] about [[Project Alpha#Pricing]] and [the deck](https://example.com/deck#p2)')).toMatchObject({
      title: 'Call the buyer about Project Alpha and the deck',
      links: ['[[People/Avery]]', '[[Project Alpha#Pricing]]', '[the deck](https://example.com/deck#p2)'],
    });
    expect(read('- [[Project Alpha]] [[Project Alpha]]')!.links).toEqual(['[[Project Alpha]]']);
    // A Markdown link's address is only in the line, so the link goes with the task whole; an
    // image's too, as a link. One with no address has nothing to keep.
    expect(read('Read [the specification](https://example.com/spec) and ![the chart](charts/q4.png) and [nothing]()')).toMatchObject({
      title: 'Read the specification and the chart and nothing',
      links: ['[the specification](https://example.com/spec)', '[the chart](charts/q4.png)'],
    });
    // An address written out stays in the title, and goes with the task: the note's name can't hold it.
    expect(read('- Read https://example.com/spec?v=2#scope, then <https://example.org/a_(b)>.')).toMatchObject({
      title: 'Read https://example.com/spec?v=2#scope, then <https://example.org/a_(b)>.',
      links: ['https://example.com/spec?v=2#scope', 'https://example.org/a_(b)'],
    });
    expect(read('Check the docs (see https://example.com/guide).')!.links).toEqual(['https://example.com/guide']);
    expect(read('Ratio 3:1 and a note: see e.g. the plan')!.links).toEqual([]);
    // An address with brackets of its own is kept whole, and the title loses none of the line.
    expect(read('Read [the spec](https://example.com/Plan_(2026)) today')).toMatchObject({
      title: 'Read the spec today', links: ['[the spec](https://example.com/Plan_(2026))'],
    });
    expect(read('Read [the spec](notes/a\\(b.md) today')).toMatchObject({ title: 'Read the spec today', links: ['[the spec](notes/a\\(b.md)'] });
  });

  it('reads what is in a code span as text: no link, no tag', () => {
    expect(read('- Explain `[[#Details]]` and `#include` to [[Avery]] #docs')).toMatchObject({
      title: 'Explain `[[#Details]]` and `#include` to Avery',
      links: ['[[Avery]]'],
      fields: { tags: ['docs'] },
    });
  });

  it('keeps a block id for the line', () => {
    expect(read('- [ ] Call the buyer ^abc-123')).toMatchObject({ title: 'Call the buyer', blockId: 'abc-123' });
    expect(read('- [ ] Raise 2^10 by Friday')).toMatchObject({ title: 'Raise 2^10 by Friday', blockId: null });
  });

  it('cuts a long line at a word, and keeps its whole text for the body', () => {
    const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ');
    const line = read(`- [ ] ${long}`)!;
    expect(line.title.length).toBeLessThanOrEqual(MAX_TITLE_LENGTH);
    expect(long.startsWith(line.title)).toBe(true);
    expect(long[line.title.length]).toBe(' ');
    expect(line.cutFrom).toBe(long);
    const unbroken = 'x'.repeat(300);
    expect(read(unbroken)).toMatchObject({ title: 'x'.repeat(MAX_TITLE_LENGTH), cutFrom: unbroken });
  });

  it("cuts a title by the bytes its file name takes, since that is a file system's limit", () => {
    const bytes = (text: string) => new TextEncoder().encode(text).length;
    // A hundred CJK characters are three hundred bytes: within 200 characters, past a file name.
    const cjk = '買'.repeat(100);
    const line = read(`- [ ] ${cjk}`)!;
    expect(bytes(line.title)).toBeLessThanOrEqual(MAX_NAME_BYTES);
    expect(line.title).toBe('買'.repeat(80));
    expect(line.cutFrom).toBe(cjk);
    // Never inside a character: an emoji is two code units and four bytes.
    const emoji = read('🎉'.repeat(100))!;
    expect(emoji.title).toBe('🎉'.repeat(60));
    expect(emoji.cutFrom).toBe('🎉'.repeat(100));
    // Short text in any script is left alone.
    expect(read('- 買い物をする')).toMatchObject({ title: '買い物をする', cutFrom: null });
  });
});

describe('taskLineBody: what goes into the task besides its title', () => {
  it('is empty for a line alone', () => {
    expect(taskLineBody([], [])).toBe('');
  });

  it("holds the selection's other lines without their common indentation", () => {
    expect(taskLineBody(['    - bring the contract', '      - and a pen', '', '    - call back Friday'], []))
      .toBe('- bring the contract\n  - and a pen\n\n- call back Friday');
  });

  it('lists what the line linked to, and starts with the whole line when the title was cut', () => {
    expect(taskLineBody([], ['[[People/Avery]]', '[[Project Alpha]]'])).toBe('Links: [[People/Avery]], [[Project Alpha]]');
    expect(taskLineBody(['  more'], ['[[A]]'], 'the whole long line')).toBe('the whole long line\n\nmore\n\nLinks: [[A]]');
  });
});

describe('rewriteLinks: links in text that moves to another note', () => {
  const seen = (text: string): WrittenLink[] => { const links: WrittenLink[] = []; rewriteLinks(text, (link) => { links.push(link); return null; }); return links; };

  it('offers every link to something in the vault, with its part, what it shows, and whether it is an embed', () => {
    expect(seen('See [[Avery]], [[Notes/Spec#Scope|the scope]], ![[chart.png]] and [[#Details]].')).toEqual([
      { path: 'Avery', subpath: '', alias: null, embed: false },
      { path: 'Notes/Spec', subpath: '#Scope', alias: 'the scope', embed: false },
      { path: 'chart.png', subpath: '', alias: null, embed: true },
      { path: '', subpath: '#Details', alias: null, embed: false },
    ]);
    expect(seen('Read [the spec](./spec.md#Scope), ![chart](<charts/q4 final.png>), [up](../Plan%20B.md) and [here](#Details).')).toEqual([
      { path: './spec.md', subpath: '#Scope', alias: 'the spec', embed: false },
      { path: 'charts/q4 final.png', subpath: '', alias: 'chart', embed: true },
      { path: '../Plan B.md', subpath: '', alias: 'up', embed: false },
      { path: '', subpath: '#Details', alias: 'here', embed: false },
    ]);
  });

  it('reads an address with brackets of its own whole', () => {
    expect(seen('See [plan](Plans/Plan_(2026).md#Scope) and [next](b.md).')).toEqual([
      { path: 'Plans/Plan_(2026).md', subpath: '#Scope', alias: 'plan', embed: false },
      { path: 'b.md', subpath: '', alias: 'next', embed: false },
    ]);
  });

  it('leaves code as it is: a span in a line, and a fenced block', () => {
    const text = ['See [[#Details]] and the span `[[#Details]]`, then ``a ` [[#b]]``.', '```md', '[[#Details]] and [x](./x.md)', '```', '~~~', '[[#Details]]', '~~~', 'After [[#Details]].'].join('\n');
    expect(rewriteLinks(text, link => link.path === '' ? `[[Today${link.subpath}]]` : null)).toBe(
      ['See [[Today#Details]] and the span `[[#Details]]`, then ``a ` [[#b]]``.', '```md', '[[#Details]] and [x](./x.md)', '```', '~~~', '[[#Details]]', '~~~', 'After [[Today#Details]].'].join('\n'));
    // A fence left open runs to the end, as Markdown reads it.
    expect(outsideCode('a\n```\nb\nc', s => s.toUpperCase())).toBe('A\n```\nb\nc');
    expect(outsideCode('plain `code` plain', s => s.toUpperCase())).toBe('PLAIN `code` PLAIN');
  });

  it('never offers an address outside the vault', () => {
    expect(seen('[site](https://example.com/a#b) [mail](mailto:avery@example.com) [app](obsidian://open?vault=x) [none]()')).toEqual([]);
  });

  it('writes what the caller answers, and leaves a link it answers nothing for', () => {
    const text = 'Read [spec](./spec.md), see [[#Details]] and ask [[Avery]].';
    expect(rewriteLinks(text, link => link.path === './spec.md' ? '[[Notes/spec]]' : link.path === '' ? '[[Today#Details]]' : null))
      .toBe('Read [[Notes/spec]], see [[Today#Details]] and ask [[Avery]].');
    expect(rewriteLinks(text, () => null)).toBe(text);
  });
});

describe('reference-style links, written inline when text moves into a task (#836)', () => {
  const note = [
    'Text [the guide][guide], [a spec][] and [Spec] and [missing][nope].',
    '',
    '[guide]: https://example.com/spec',
    '  [A  SPEC]: <https://example.com/a b> \'Spec "one"\'',
    '[spec]: https://example.com/second',
    '[guide]: https://example.com/ignored',
    '```',
    '[fenced]: https://example.com/fenced',
    '```',
  ].join('\n');
  const defs = referenceDefinitions(note);

  it('reads every definition outside code, the first for a label winning, labels by case and spacing', () => {
    expect([...defs.keys()]).toEqual(['guide', 'a spec', 'spec']);
    expect(defs.get('guide')).toEqual({ address: 'https://example.com/spec', title: null });
    expect(defs.get('a spec')).toEqual({ address: 'https://example.com/a b', title: 'Spec "one"' });
  });

  it('writes full, collapsed and shortcut forms inline, and leaves an undefined label', () => {
    expect(inlineReferenceLinks('Text [the guide][guide], [a spec][] and [Spec] and [missing][nope].', defs)).toBe(
      'Text [the guide](https://example.com/spec), [a spec](<https://example.com/a b> "Spec \\"one\\"") and [Spec](https://example.com/second) and [missing][nope].',
    );
  });

  it('leaves wikilinks, inline links, images written inline, code and definitions themselves alone', () => {
    const text = '[[guide]] [x](https://a.example) ![pic][guide] `[guide]` [guide]: https://example.com/spec';
    expect(inlineReferenceLinks(text, defs)).toBe('[[guide]] [x](https://a.example) ![pic](https://example.com/spec) `[guide]` [guide]: https://example.com/spec');
  });

  it('leaves a list item\'s checkbox, an inline link\'s address and an address written out alone (Codex, #865)', () => {
    const more = referenceDefinitions('[x]: https://example.com/done\n[guide]: https://example.com/spec');
    expect(inlineReferenceLinks('- [x] Finish [guide]', more)).toBe('- [x] Finish [guide](https://example.com/spec)');
    expect(inlineReferenceLinks('> 1. [x] Finish', more)).toBe('> 1. [x] Finish');
    expect(inlineReferenceLinks('[search](https://example.com/?filter[guide]=1) and [guide]', more))
      .toBe('[search](https://example.com/?filter[guide]=1) and [guide](https://example.com/spec)');
    expect(inlineReferenceLinks('see https://example.com/?filter[guide]=1 or <https://example.com/[guide]>', more))
      .toBe('see https://example.com/?filter[guide]=1 or <https://example.com/[guide]>');
  });

  it('leaves an escaped bracket as text, and reads a link whose text holds code whole (Codex, #865)', () => {
    expect(inlineReferenceLinks('Write \\[guide] literally, then [guide]', defs))
      .toBe('Write \\[guide] literally, then [guide](https://example.com/spec)');
    // An escaped backslash before it: the bracket is a link again.
    expect(inlineReferenceLinks('a \\\\[guide]', defs)).toBe('a \\\\[guide](https://example.com/spec)');
    expect(inlineReferenceLinks('Read [the `guide`][guide] and `[guide]`', defs))
      .toBe('Read [the `guide`](https://example.com/spec) and `[guide]`');
    expect(inlineReferenceLinks('See [a \\] b][guide]', defs)).toBe('See [a \\] b](https://example.com/spec)');
  });

  it('keeps a fenced block that spans lines as code when given the text whole (Codex, #865)', () => {
    const text = '- see [guide]\n  ```\n  [guide]\n  ```\n  and [guide]';
    expect(inlineReferenceLinks(text, defs)).toBe(
      '- see [guide](https://example.com/spec)\n  ```\n  [guide]\n  ```\n  and [guide](https://example.com/spec)',
    );
  });

  it('changes nothing in a note with no definitions', () => {
    expect(inlineReferenceLinks('[guide] and [x][y]', new Map())).toBe('[guide] and [x][y]');
  });
});
