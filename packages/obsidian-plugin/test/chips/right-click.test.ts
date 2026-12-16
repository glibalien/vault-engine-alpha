import { expect, it } from 'vitest';
import { RightClick } from '../../src/chips/right-click.js';

it('is where the last right-click was, in whichever window it was (#869)', () => {
  const popout = document.implementation.createHTMLDocument('a note in its own window');
  const later = document.implementation.createHTMLDocument('one opened later');
  let opened!: (win: unknown, window: { document: Document }) => void;
  const listeners: Document[] = [];
  const where = new RightClick({
    app: { workspace: {
      iterateAllLeaves: (each: (leaf: unknown) => void) => [document, popout, popout].forEach(doc => each({ view: { containerEl: doc.body } })),
      on: (_: string, handler: typeof opened) => { opened = handler; return {}; },
    } },
    registerEvent: () => {},
    registerDomEvent: (doc: Document, type: string, handler: (e: MouseEvent) => void, options: object) => {
      listeners.push(doc);
      doc.addEventListener(type, handler as never, options);
    },
  } as never);
  expect(where.point()).toEqual({ x: window.innerWidth / 2, y: window.innerHeight / 3 });
  const click = (doc: Document, x: number) => {
    const target = doc.body.appendChild(doc.createElement('a'));
    // Obsidian's own handler may stop the event: the place is known before it.
    target.addEventListener('contextmenu', e => e.stopPropagation());
    target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: x, clientY: 60 }));
    target.remove();
  };
  click(document, 40);
  expect(where.point()).toEqual({ x: 40, y: 60, doc: document });
  click(popout, 41);
  expect(where.point()).toEqual({ x: 41, y: 60, doc: popout });
  opened(null, { document: later });
  click(later, 42);
  expect(where.point()).toEqual({ x: 42, y: 60, doc: later });
  expect(listeners).toEqual([document, popout, later]);
});
