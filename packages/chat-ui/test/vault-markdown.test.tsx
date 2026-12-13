import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { VaultLinkProvider, VaultMarkdown, type VaultLink } from '../src/index.js';

const html = (text: string): string => renderToStaticMarkup(createElement(VaultMarkdown, { text, onOpenPreview: () => {} }));

describe('VaultMarkdown: the vault renderer chat and the board share (#637)', () => {
  it('renders a callout as a titled block, its kind as a class, the rest of the quote inside it', () => {
    const out = html('> [!note] Heads up\n> Quote text here');
    expect(out).toContain('<div class="vm-callout vm-callout-note" data-callout="note">');
    expect(out).toContain('<div class="vm-callout-title">Heads up</div>');
    expect(out).toContain('Quote text here');
    expect(out).not.toContain('[!note]');
    expect(out).not.toContain('<blockquote>');
  });

  it('titles a callout with no title by its kind, and leaves a plain quote a quote', () => {
    expect(html('> [!warning]-\n> Careful.')).toContain('<div class="vm-callout-title">Warning</div>');
    expect(html('> Just a quote.')).toContain('<blockquote>');
  });

  it('keeps a callout title\'s formatting and links, and the next line in the body', () => {
    const out = html('> [!note] **Important** see [[Plan]]\n> Body text.');
    expect(out).toContain('<div class="vm-callout-title"><strong>Important</strong> see <button type="button" class="wl-ref">Plan</button></div>');
    expect(out).toMatch(/<p>Body text\.<\/p>/);
    expect(html('> [!tip] `code` title\n> Body.')).toContain('<div class="vm-callout-title"><code>code</code> title</div>');
    // A title line in formatting alone, with no body at all, is still a title.
    expect(html('> [!info] *Only*')).toContain('<div class="vm-callout-title"><em>Only</em></div>');
  });

  it('shows a cited footnote, not an uncited one, and keeps its links in the page', () => {
    const out = html('Fact[^1].\n\n[^1]: Source.\n\n[^2]: Never cited.');
    expect(out).toContain('<a href="#user-content-fn-1">1</a>');
    expect(out).toContain('Source.');
    expect(out).not.toContain('Never cited');
    expect(out).not.toMatch(/href="#[^"]*" target=/);
    expect(out).toContain('<h2 class="sr-only" id="footnote-label">Footnotes</h2>');
  });

  it("lets a host draw each preview link its own way, given the note, the label and the plain link", () => {
    const seen: Array<Pick<VaultLink, 'title' | 'label'>> = [];
    const out = renderToStaticMarkup(createElement(VaultLinkProvider, {
      render: (link: VaultLink) => { seen.push({ title: link.title, label: link.label }); return createElement('mark', { 'data-note': link.title }, link.element); },
      children: createElement(VaultMarkdown, { text: 'See [[Plan|the plan]] and [https://example.com](https://example.com).', onOpenPreview: () => {} }),
    }));
    expect(seen).toEqual([{ title: 'Plan', label: 'the plan' }]);
    expect(out).toContain('<mark data-note="Plan"><button type="button" class="wl-ref">the plan</button></mark>');
    expect(out).toContain('<a href="https://example.com" target="_blank" rel="noreferrer">');
  });

  it('marks ==highlights== and #tags, but not in code or in a link', () => {
    const out = html('Quote ==highlighted== and ~~old~~, #tag-one and #2026/plan but not #123.');
    expect(out).toContain('<mark class="vm-mark">highlighted</mark>');
    expect(out).toContain('<del>old</del>');
    expect(out).toContain('<span class="vm-tag">#tag-one</span>');
    expect(out).toContain('<span class="vm-tag">#2026/plan</span>');
    expect(out).not.toContain('#123</span>');
    expect(html('`==code==` and `#notatag`')).not.toMatch(/<mark>|vm-tag/);
    expect(html('[site](https://example.com/page#section)')).not.toContain('vm-tag');
  });

  it('renders task lists with read-only boxes and wikilinks with their alias as preview buttons', () => {
    const out = html('- [ ] Call [[Acme Contact|the buyer]]\n- [x] Send the [deck](https://example.com/deck)');
    expect(out).toMatch(/<input[^>]*type="checkbox"[^>]*disabled=""/);
    expect(out).toMatch(/<input[^>]*checked=""[^>]*disabled=""|<input[^>]*disabled=""[^>]*checked=""/);
    expect(out).toContain('<button type="button" class="wl-ref">the buyer</button>');
    expect(out).toContain('<a href="https://example.com/deck" target="_blank" rel="noreferrer">deck</a>');
  });

  it('wraps itself for a host when asked, and renders no raw HTML', () => {
    expect(renderToStaticMarkup(createElement(VaultMarkdown, { text: 'x', className: 'vz-md' }))).toBe('<div class="vz-md"><p>x</p></div>');
    expect(html('<script>alert(1)</script> and <b>bold</b>')).not.toMatch(/<script>|<b>/);
  });

  it('hides comments as Obsidian does, and still shows other raw HTML as text (#818)', () => {
    const out = html([
      '<!-- ve:live:tasks -->',
      '- Ship it · noted 2026-03-04 <!-- memory:812 -->',
      '<!-- ve:live:end -->',
      '',
      'Before %%a private aside%% after.',
      '',
      '%%',
      'A whole block Obsidian hides.',
      '%%',
      '',
      'A <span>span</span> stays text.',
    ].join('\n'));
    expect(out).not.toContain('&lt;!--');
    expect(out).not.toContain('memory:812');
    expect(out).not.toContain('ve:live');
    expect(out).not.toContain('%%');
    expect(out).not.toContain('private aside');
    expect(out).not.toContain('Obsidian hides');
    expect(out).toContain('Ship it · noted 2026-03-04');
    expect(out).toContain('Before  after.');
    expect(out).toContain('A &lt;span&gt;span&lt;/span&gt; stays text.');
    expect(out).not.toContain('<span>span</span>');
  });

  it('leaves a comment in code as code (#818)', () => {
    const out = html('Use `<!-- here -->` and `%%this%%`.\n\n```html\n<!-- kept -->\n%% kept too %%\n```');
    expect(out).toContain('<code>&lt;!-- here --&gt;</code>');
    expect(out).toContain('<code>%%this%%</code>');
    expect(out).toContain('&lt;!-- kept --&gt;');
    expect(out).toContain('%% kept too %%');
  });
});

