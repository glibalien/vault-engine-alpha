import { describe, expect, it } from 'vitest';
import { snippetMarkdown } from '../src/note-snippet.js';

describe('the One note view\'s collapsed snippet cuts only between blocks (#637)', () => {
  it('keeps whole blocks: headings are free, three others are kept', () => {
    const text = '## Next steps\n\nParagraph line one\ncontinues here.\n\n- one\n- two\n\nThird block.\n\nFourth block, left out.';
    expect(snippetMarkdown(text)).toEqual({
      text: '## Next steps\n\nParagraph line one\ncontinues here.\n\n- one\n- two\n\nThird block.',
      cut: true,
    });
  });

  it('never cuts inside a table or a code fence, blank lines in the fence included', () => {
    const text = '| Item | Owner |\n|---|---|\n| Pricing | Lee |\n\n```js\nconst x = 1;\n\nconst y = 2;\n```\n\nAfter.\n\nLeft out.';
    expect(snippetMarkdown(text)).toEqual({
      text: '| Item | Owner |\n|---|---|\n| Pricing | Lee |\n\n```js\nconst x = 1;\n\nconst y = 2;\n```\n\nAfter.',
      cut: true,
    });
  });

  it('cuts a long list at an item and a long table at a row, nested items staying with theirs', () => {
    const list = ['- a', '  - a1', '- b', '- c', '- d'].join('\n');
    expect(snippetMarkdown(list, { blocks: 3, items: 2 })).toEqual({ text: '- a\n  - a1\n- b', cut: true });
    const table = ['| h |', '|---|', '| 1 |', '| 2 |', '| 3 |'].join('\n');
    expect(snippetMarkdown(table, { blocks: 3, items: 2 })).toEqual({ text: '| h |\n|---|\n| 1 |\n| 2 |', cut: true });
  });

  it('keeps the definitions of the part left out, so a reference link or a footnote still renders as one', () => {
    const text = 'See [Docs][guide], a fact[^1].\n\nTwo.\n\nThree.\n\nFour, left out.\n\n[guide]: https://example.com\n[^1]: Source,\n    over two lines.';
    expect(snippetMarkdown(text)).toEqual({
      text: 'See [Docs][guide], a fact[^1].\n\nTwo.\n\nThree.\n\n[guide]: https://example.com\n\n[^1]: Source,\n    over two lines.',
      cut: true,
    });
    // Definitions alone left out are no cut: there is nothing more to show.
    expect(snippetMarkdown('See [Docs][guide].\n\n[guide]: https://example.com')).toEqual({
      text: 'See [Docs][guide].\n\n[guide]: https://example.com', cut: false,
    });
    // Nor does a heading come last because definitions follow it, and a definition in code is code.
    expect(snippetMarkdown('One.\n\n## Later\n\n[x]: https://example.com').text).toBe('One.\n\n[x]: https://example.com');
    expect(snippetMarkdown('A.\n\nB.\n\nC.\n\n```\n[y]: https://example.com\n```').text).toBe('A.\n\nB.\n\nC.');
  });

  it('caps a list that starts right under a heading or a line of text, with no blank line between', () => {
    const items = Array.from({ length: 1000 }, (_, i) => `- [ ] task ${i + 1}`).join('\n');
    expect(snippetMarkdown(`# Tasks\n${items}`)).toEqual({
      text: `# Tasks\n${items.split('\n').slice(0, 6).join('\n')}`, cut: true,
    });
    expect(snippetMarkdown('Notes:\n- one\n- two\n- three', { blocks: 3, items: 2 })).toEqual({ text: 'Notes:\n- one\n- two', cut: true });
  });

  it('never ends on a heading, and says when nothing was cut', () => {
    expect(snippetMarkdown('One.\n\nTwo.\n\nThree.\n\n## Later\n\nMore.')).toEqual({ text: 'One.\n\nTwo.\n\nThree.', cut: true });
    expect(snippetMarkdown('One.\n\nTwo.')).toEqual({ text: 'One.\n\nTwo.', cut: false });
    expect(snippetMarkdown('# Only a heading')).toEqual({ text: '# Only a heading', cut: false });
    expect(snippetMarkdown('')).toEqual({ text: '', cut: false });
  });

  it('counts no block of comments alone, so a wiki page starting with markers previews its text (#818)', () => {
    const text = '<!-- ve:live:summary -->\n\nFirst paragraph. <!-- memory:12 -->\n\nSecond.\n\nThird.\n\n<!-- ve:live:end -->\n\nFourth, left out.';
    const snippet = snippetMarkdown(text);
    expect(snippet.cut).toBe(true);
    expect(snippet.text).not.toContain('<!--');
    expect(snippet.text).toContain('First paragraph.');
    expect(snippet.text).toContain('Third.');
    expect(snippet.text).not.toContain('Fourth');
  });
});

