import type { Plugin } from 'obsidian';
import type { MenuPoint } from './field-menu.js';

/**
 * Where the user last right-clicked, for a second menu of ours to open in the place of the one
 * Obsidian opened there. Obsidian says which file a link menu is for and not where it is, and in a
 * note it builds the menu a moment after the click. The click on one of our items can't say either:
 * a menu drawn by the system (the default on a Mac) gives it no place.
 *
 * Every window is followed: a note can be in one of its own.
 */
export class RightClick {
  private last: MenuPoint | null = null;
  private readonly followed = new WeakSet<Document>();

  constructor(plugin: Pick<Plugin, 'app' | 'registerEvent' | 'registerDomEvent'>) {
    const follow = (doc: Document) => {
      if (this.followed.has(doc)) return;
      this.followed.add(doc);
      // Before anything below can stop it.
      plugin.registerDomEvent(doc, 'contextmenu', (e) => { this.last = { x: e.clientX, y: e.clientY, doc }; }, { capture: true });
    };
    const { workspace } = plugin.app;
    follow(document);
    workspace.iterateAllLeaves(leaf => follow(leaf.view.containerEl.ownerDocument));
    plugin.registerEvent(workspace.on('window-open', (_, window) => follow(window.document)));
  }

  /** The last right-click; before there was one, the middle of the window. */
  point(): MenuPoint {
    return this.last ?? { x: window.innerWidth / 2, y: window.innerHeight / 3 };
  }
}
