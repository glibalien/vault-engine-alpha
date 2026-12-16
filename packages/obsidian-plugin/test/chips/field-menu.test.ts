import { expect, it, vi } from 'vitest';
import { Menu } from 'obsidian';
import { DEFAULT_VIEW_VOCABULARY } from '@vault/viz-ui';
import { addFieldItems } from '../../src/chips/field-menu.js';
import { PROJECT } from '../tasks/fixtures.js';

interface StubItem { title: string; checked: boolean | null; disabled: boolean; click: () => void }
const item = (menu: Menu, title: string): StubItem =>
  (menu as unknown as { items: Array<StubItem | 'separator'> }).items.find((i): i is StubItem => i !== 'separator' && i.title === title)!;

it('does not offer choices Engine would refuse together, on a note whose types each list their own (#869)', () => {
  const context = { ...PROJECT.fields.find(field => field.name === 'context')!, enumValues: ['a', 'b', 'c'], choiceSets: [['a', 'b'], ['b', 'c']] };
  const set = vi.fn();
  const menu = new Menu();
  addFieldItems(menu, { fields: [context], values: { context: ['a'] }, vocabulary: DEFAULT_VIEW_VOCABULARY, timeZone: 'UTC', at: { x: 1, y: 2 }, set, edit: vi.fn() });
  item(menu, 'Context…').click();
  const second = (Menu as unknown as { last: Menu }).last;
  expect(['b', 'c'].map(value => item(second, value).disabled)).toEqual([false, true]);
  item(second, 'c').click();
  expect(set).not.toHaveBeenCalled();
  item(second, 'b').click();
  expect(set).toHaveBeenCalledWith('context', ['a', 'b']);
});
