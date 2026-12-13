import { describe, expect, it } from 'vitest';
import { withoutComments } from '../src/obsidian-comments.js';

describe('withoutComments: the comments Obsidian hides (#818)', () => {
  it('leaves text with no comment as it is', () => {
    const text = 'Plain text.\n\n- a list';
    expect(withoutComments(text)).toBe(text);
  });

  it('removes inline and whole-line comments, keeping every line', () => {
    expect(withoutComments('a <!-- x --> b\n<!-- y -->\nc %%z%% d')).toBe('a  b\n\nc  d');
  });

  it('removes a comment over several lines, a fence inside it included, as Obsidian reads it', () => {
    expect(withoutComments('a <!-- open\nmiddle\n```\ncode\n```\nend --> b')).toBe('a \n\n\n\n\n b');
    expect(withoutComments('one\n%%\nhidden\n%%\ntwo')).toBe('one\n\n\n\ntwo');
  });

  it('hides an unclosed comment to the end, as Obsidian does', () => {
    expect(withoutComments('kept\n<!-- never closed\nhidden')).toBe('kept\n\n');
    expect(withoutComments('kept %% open')).toBe('kept ');
  });

  it('keeps comments in fenced code and inline code spans', () => {
    const fenced = '~~~\n<!-- in code -->\n%% too %%\n~~~\nafter <!-- gone -->';
    expect(withoutComments(fenced)).toBe('~~~\n<!-- in code -->\n%% too %%\n~~~\nafter ');
    expect(withoutComments('`<!-- a -->` and ``x `%%` y`` <!-- b -->')).toBe('`<!-- a -->` and ``x `%%` y`` ');
    // A lone backtick is text, so a comment after it is still a comment.
    expect(withoutComments('a ` b <!-- c -->')).toBe('a ` b ');
  });

  it('closes a fence only with as many of the same mark', () => {
    expect(withoutComments('````\n```\n<!-- kept -->\n````\n<!-- gone -->')).toBe('````\n```\n<!-- kept -->\n````\n');
  });

  it('keeps an inline code span that crosses a line break, within its paragraph (Codex, #819)', () => {
    expect(withoutComments('Use `a\nb <!-- example` here.\n\nNext paragraph <!-- gone -->'))
      .toBe('Use `a\nb <!-- example` here.\n\nNext paragraph ');
    // A line starting with <!-- begins an HTML comment block, which ends the paragraph (CommonMark):
    // no code span, and the unclosed comment hides the rest, as Obsidian shows it.
    expect(withoutComments('Use `a\n<!-- example` here.\n\nNext')).toBe('Use `a\n\n\n');
    // A span never runs past a blank line, so these ticks are text and the comment is one.
    expect(withoutComments('A `x\n\ny` <!-- c -->')).toBe('A `x\n\ny` ');
  });

  it('reads a line of three backticks with a backtick after them as inline code, not a fence (Codex, #819)', () => {
    expect(withoutComments('```example```\n\nPara <!-- memory:12 --> and %% aside %%.')).toBe('```example```\n\nPara  and .');
    // A real fence's info string has no backtick.
    expect(withoutComments('```js title\n<!-- kept -->\n```')).toBe('```js title\n<!-- kept -->\n```');
  });

  it('reads an escaped marker as text, as Markdown does (Codex, #819)', () => {
    expect(withoutComments('\\<!-- example\n\nStill visible. <!-- gone -->')).toBe('\\<!-- example\n\nStill visible. ');
    expect(withoutComments('100\\%% sure, %%hidden%%')).toBe('100\\%% sure, ');
    // An escaped backtick opens no code span, so the comment after it is one.
    expect(withoutComments('a \\`b <!-- c --> d`')).toBe('a \\`b  d`');
  });

  it('stays linear in the text: many code spans, escapes and comments in a long note (Codex, #819)', () => {
    // The parse that finds the code is the renderer's own cost; this checks the walk over the text adds
    // little to it however many markers there are.
    const text = Array.from({ length: 4000 }, (_, i) => `Line ${i} has \`code ${i}\`, an escaped \\* asterisk and %%aside ${i}%% here.`).join('\n\n');
    const started = performance.now();
    const out = withoutComments(text);
    expect(performance.now() - started).toBeLessThan(1500);
    expect(out).toContain('Line 3999 has `code 3999`, an escaped \\* asterisk and  here.');
    expect(out).not.toContain('aside');
  });

  it('ends a code span search where its paragraph ends, at a fence or another block (Codex, #819)', () => {
    const text = "Use the ` character:\n```js\nconst tick = '`';\n```\n<!-- memory:12 --> %% hidden %%\n\nAfter <!-- gone -->";
    expect(withoutComments(text)).toBe("Use the ` character:\n```js\nconst tick = '`';\n```\n \n\nAfter ");
    expect(withoutComments('A ` tick\n# Heading <!-- gone -->')).toBe('A ` tick\n# Heading ');
    expect(withoutComments('- one ` tick\n- two <!-- gone --> `x`')).toBe('- one ` tick\n- two  `x`');
  });

  it('reads code in CRLF text as code (Codex, #819)', () => {
    expect(withoutComments('```html\r\n<!-- example\r\n```\r\n\r\nVisible paragraph. <!-- gone -->'))
      .toBe('```html\r\n<!-- example\r\n```\r\n\r\nVisible paragraph. ');
  });

  it('lets an inline code span run onto a line starting with a pipe that is no table (Codex, #819)', () => {
    expect(withoutComments('Use `a\n| <!-- example` here.\n\nVisible. <!-- gone -->')).toBe('Use `a\n| <!-- example` here.\n\nVisible. ');
  });

  it('keeps a comment in an indented code block, which the parser knows is code', () => {
    expect(withoutComments('Text.\n\n    <!-- in code -->\n\nAfter <!-- gone -->')).toBe('Text.\n\n    <!-- in code -->\n\nAfter ');
  });

  it('lets no backtick inside a %% comment make code of what follows it (Codex, #819)', () => {
    expect(withoutComments('%% ` %% Visible <!-- memory:12 --> `')).toBe(' Visible  `');
    // A backtick inside an HTML comment never could: the parser reads the comment as HTML.
    expect(withoutComments('<!-- ` --> Visible <!-- memory:12 --> `')).toBe(' Visible  `');
    // A %% comment over whole lines, a fence inside it, is all hidden.
    expect(withoutComments('Before.\n%%\n```\n` code\n```\n%%\nAfter <!-- gone --> `x`')).toBe('Before.\n\n\n\n\n\nAfter  `x`');
  });
});

