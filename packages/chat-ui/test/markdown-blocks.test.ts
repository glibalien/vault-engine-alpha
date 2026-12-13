import { describe, expect, it } from 'vitest';
import { markdownBlocks } from '../src/index.js';

describe('markdownBlocks: a text\'s top-level blocks as the renderer parses them (#637)', () => {
  it('splits blocks no blank line separates, with offsets into the text', () => {
    const text = '## Tasks\n- [ ] one\n- [ ] two\n\nNotes:\n- a';
    const blocks = markdownBlocks(text);
    expect(blocks.map(block => block.type)).toEqual(['heading', 'list', 'paragraph', 'list']);
    expect(blocks.map(block => text.slice(block.start, block.end))).toEqual(['## Tasks', '- [ ] one\n- [ ] two', 'Notes:', '- a']);
  });

  it('gives a list its items (nested ones inside theirs) and a table its rows, header first', () => {
    const text = '- a\n  - a1\n- b\n\n| h |\n|---|\n| 1 |\n| 2 |';
    const [list, table] = markdownBlocks(text);
    expect(list!.parts.map(part => text.slice(part.start, part.end))).toEqual(['- a\n  - a1', '- b']);
    expect(table!.parts.map(part => text.slice(part.start, part.end))).toEqual(['| h |', '| 1 |', '| 2 |']);
  });

  it('reads a fence as one block and a link definition as its own', () => {
    expect(markdownBlocks('```\n[[x]]\n\ny\n```\n\n[guide]: https://example.com').map(block => block.type)).toEqual(['code', 'definition']);
  });
});
