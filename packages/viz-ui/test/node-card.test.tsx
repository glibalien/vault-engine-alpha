// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { VizClientProvider } from '../src/viz-client-context.js';
import { NodeCard } from '../src/NodeCard.js';
import type { NodeCardSpec } from '../src/board-card-spec.js';
import { TaskChipProvider, type TaskChipSource } from '../src/TaskChip.js';
import { noteTypesByName } from '../src/note-chip-state.js';
import { DEFAULT_VIEW_VOCABULARY } from '../src/view-vocabulary.js';

afterEach(() => cleanup());

const NODE = {
  id: 'n1', title: 'Vault Engine - Charter', file_path: 'Notes/Charter.md', types: ['project', 'reference'],
  fields: {
    status: { value: 'active', type: 'text', source: 'frontmatter' },
    owner: { value: '[[Avery Stone|Avery]]', type: 'reference', source: 'frontmatter' },
    people: { value: ['Ada', 'Grace'], type: 'json', source: 'frontmatter' },
    weird: { value: { nested: true }, type: 'json', source: 'frontmatter' },
  },
  body: '# Charter\n\nThe engine is **database-authoritative**.\nLine two of the paragraph.\n\nSecond block.\n\nThird block.\n\nFourth block — beyond the snippet.',
};
const SPEC: NodeCardSpec = { kind: 'node', title: 'Vault Engine - Charter', node_id: 'n1' };
const env = (payload: unknown, ok = true): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(ok ? { ok: true, data: payload, warnings: [] } : { ok: false, error: { code: 'NODE_NOT_FOUND', message: 'no such node' }, warnings: [] }) }],
});

function renderNode(spec: NodeCardSpec = SPEC, payload: unknown = NODE, ok = true) {
  const call = vi.fn(async () => env(payload, ok));
  const onOpenPreview = vi.fn();
  const onSpecChange = vi.fn();
  const view = render(
    <VizClientProvider call={call}>
      <NodeCard spec={spec} onOpenPreview={onOpenPreview} onSpecChange={onSpecChange} />
    </VizClientProvider>,
  );
  return { call, onOpenPreview, onSpecChange, container: view.container };
}

describe('NodeCard', () => {
  it('renders the head, type pills, field rows and the body as Markdown, collapsed to its first blocks', async () => {
    const { call, container } = renderNode();
    await waitFor(() => expect(screen.getByText('Vault Engine - Charter')).toBeTruthy());
    expect(screen.getByText('project').className).toContain('cell-enum');
    expect(container.querySelector('dt')?.textContent).toBe('status');
    expect(screen.getByText('active').tagName).toBe('DD');
    expect(screen.getByText(/Ada · Grace/)).toBeTruthy();          // array joined
    expect(screen.queryByText(/nested/)).toBeNull();               // object values skipped
    expect(screen.getByText('database-authoritative').tagName).toBe('STRONG');
    expect(container.querySelector('h1')?.textContent).toBe('Charter');
    // A soft-wrapped paragraph is one paragraph.
    expect(screen.getByText(/The engine is/).closest('p')?.textContent).toContain('Line two of the paragraph.');
    expect(screen.getByText('Third block.')).toBeTruthy();
    expect(screen.queryByText(/beyond the snippet/)).toBeNull();   // the fourth block waits for Expand
    expect(screen.queryByText('📌')).toBeNull();
    expect(screen.getByRole('button', { name: 'Refresh' }).querySelector('svg')).toBeTruthy();
    expect(call).toHaveBeenCalledWith(expect.objectContaining({ name: 'get-node', arguments: expect.objectContaining({ include_embeds: false }) }));
  });
  it('opens a field\'s wikilink as a preview, showing its alias', async () => {
    const { onOpenPreview } = renderNode();
    fireEvent.click(await screen.findByRole('button', { name: 'Avery' }));
    expect(onOpenPreview).toHaveBeenCalledWith({ title: 'Avery Stone' });
  });
  it('expand reveals the full body and persists via onSpecChange', async () => {
    const { onSpecChange } = renderNode();
    fireEvent.click(await screen.findByRole('button', { name: 'Expand' }));
    expect(screen.getByText(/beyond the snippet/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Collapse' }).getAttribute('aria-expanded')).toBe('true');
    expect(onSpecChange).toHaveBeenCalledWith({ ...SPEC, expanded: true });
  });
  it('starts expanded when the spec says so', async () => {
    renderNode({ ...SPEC, expanded: true });
    await waitFor(() => expect(screen.getByText(/beyond the snippet/)).toBeTruthy());
  });
  it('offers no Expand when the whole body fits', async () => {
    renderNode(SPEC, { ...NODE, body: 'Just one paragraph.' });
    await screen.findByText('Just one paragraph.');
    expect(screen.queryByRole('button', { name: 'Expand' })).toBeNull();
  });
  it('title click opens the note', async () => {
    const { onOpenPreview } = renderNode();
    await waitFor(() => expect(screen.getByText('Vault Engine - Charter')).toBeTruthy());
    fireEvent.click(screen.getByText('Vault Engine - Charter'));
    expect(onOpenPreview).toHaveBeenCalledWith({ nodeId: 'n1' });
  });
  it('deleted target → in-card error naming the stored title', async () => {
    renderNode(SPEC, null, false);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Vault Engine - Charter/));
  });
});

/** The body the issue showed coming out as 17 raw paragraphs (#637), with a blank line before its `---`:
 *  right under a line of text, CommonMark (and Obsidian) read `---` as making that line a heading. */
const SAMPLE = [
  '## Next steps', '', 'Paragraph line one', 'continues here.', '',
  '- [ ] Call [[Acme Contact|the buyer]] about the renewal', '- [x] Send the [deck](https://example.com/deck)', '  - nested point', '',
  '| Item | Owner |', '|---|---|', '| Pricing | [[Team Lead]] |', '',
  '```js', 'const x = 1;', '```', '',
  '> [!note] Heads up', '> Quote text ==highlighted== and ~~old~~', '',
  '![[diagram.png]]', '', '---', '#tag see [[Other Note#Section]]',
].join('\n');

describe('the One note view renders the note\'s Markdown (#637)', () => {
  it('renders the issue\'s sample as a reader expects', async () => {
    const { container, onOpenPreview } = renderNode({ ...SPEC, expanded: true }, { ...NODE, fields: {}, body: SAMPLE });
    await screen.findByText('Next steps');
    expect(container.querySelector('h2')?.textContent).toBe('Next steps');
    expect(screen.getByText(/Paragraph line one/).closest('p')?.textContent).toBe('Paragraph line one\ncontinues here.');
    // Tasks with read-only boxes, nesting kept, and the alias shown.
    const boxes = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect([...boxes].map(box => [box.checked, box.disabled])).toEqual([[false, true], [true, true]]);
    expect(container.querySelector('li li')?.textContent).toBe('nested point');
    fireEvent.click(screen.getByRole('button', { name: 'the buyer' }));
    expect(onOpenPreview).toHaveBeenCalledWith({ title: 'Acme Contact' });
    expect(screen.getByRole('link', { name: 'deck' }).getAttribute('href')).toBe('https://example.com/deck');
    // A table, a code block, a callout with its title, a highlight and strikethrough.
    expect(container.querySelector('table td button')?.textContent).toBe('Team Lead');
    expect(container.querySelector('pre code')?.textContent).toBe('const x = 1;\n');
    expect(container.querySelector('.vm-callout-title')?.textContent).toBe('Heads up');
    expect(container.querySelector('mark')?.textContent).toBe('highlighted');
    expect(container.querySelector('del')?.textContent).toBe('old');
    // An embed is a link to its file, a rule a rule, a tag a tag, and a heading link shows its note.
    fireEvent.click(screen.getByRole('button', { name: 'diagram.png' }));
    expect(onOpenPreview).toHaveBeenCalledWith({ title: 'diagram.png' });
    expect(container.querySelector('hr')).toBeTruthy();
    expect(container.querySelector('.vm-tag')?.textContent).toBe('#tag');
    fireEvent.click(screen.getByRole('button', { name: 'Other Note' }));
    expect(onOpenPreview).toHaveBeenCalledWith({ title: 'Other Note' });
    expect(container.textContent).not.toMatch(/\[\[|\]\]|\[!note\]|==|```/);
  });

  it('collapses to whole blocks: the task list and the table are never cut part way', async () => {
    const { container } = renderNode(SPEC, { ...NODE, fields: {}, body: SAMPLE });
    await screen.findByText('Next steps');
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
    expect(container.querySelector('table tbody tr')?.textContent).toContain('Pricing');
    expect(container.querySelector('pre')).toBeNull();
    expect(screen.getByRole('button', { name: 'Expand' })).toBeTruthy();
  });
  it("draws its fields' links as chips when every type has one, and as plain links while only tasks do (#869)", async () => {
    const card = (every: boolean) => {
      const source: TaskChipSource = {
        version: () => 0, subscribe: () => () => {}, vocabulary: () => DEFAULT_VIEW_VOCABULARY, timeZone: () => null, setFields: async () => {},
        facts: link => link === 'Avery Stone' ? { types: ['person'], fields: {} } : link === 'Call the buyer' ? { types: ['task'], fields: { status: 'open' } } : null,
        types: () => every ? noteTypesByName([{ name: 'person', label: 'Person', icon: '👤' }]) : null,
      };
      const payload = { ...NODE, fields: { ...NODE.fields, next: { value: 'Then [[Call the buyer]]', type: 'text', source: 'frontmatter' } } };
      return render(<TaskChipProvider source={source}><VizClientProvider call={vi.fn(async () => env(payload))}>
        <NodeCard spec={SPEC} onOpenPreview={() => {}} />
      </VizClientProvider></TaskChipProvider>).container;
    };
    const plain = card(false);
    await waitFor(() => expect(plain.querySelectorAll('dd button.viz-ref')).toHaveLength(2));
    expect(plain.querySelector('.vz-note-chip, .vz-chip')).toBeNull();
    cleanup();
    const chips = card(true);
    await waitFor(() => expect(chips.querySelector('dd .vz-note-chip')?.textContent).toBe('Avery'));
    expect(chips.querySelector('dd .vz-chip')?.textContent).toContain('Call the buyer');
  });
});
