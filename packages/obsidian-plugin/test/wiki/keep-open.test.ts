import { Modal } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { keepOpenOnClickOutside } from '../../src/wiki/keep-open.js';
import { CreateWikiModal } from '../../src/wiki/create-wiki-modal.js';
import { CreateTopicWikiModal } from '../../src/wiki/create-topic-wiki-modal.js';
import { DossierModal } from '../../src/wiki/dossier-modal.js';
import { RebuildModal } from '../../src/provenance/rebuild-modal.js';

const background = (modal: Modal) => modal.containerEl.querySelector<HTMLElement>('.modal-bg')!;
const closeButton = (modal: Modal) => modal.containerEl.querySelector<HTMLElement>('.modal-close-button')!;

describe('a click outside a build dialog leaves it open', () => {
  it('closes on a background click without the guard, as Obsidian does', () => {
    const modal = new Modal({} as never);
    const onClose = vi.spyOn(modal, 'onClose');
    background(modal).click();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('stays open on a background click with it, and still closes from its ×', () => {
    const modal = new Modal({} as never);
    keepOpenOnClickOutside(modal);
    const onClose = vi.spyOn(modal, 'onClose');
    background(modal).click();
    modal.contentEl.click();
    expect(onClose).not.toHaveBeenCalled();
    closeButton(modal).click();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['create project wiki', () => new CreateWikiModal({} as never, {} as never)],
    ['create topic wiki', () => new CreateTopicWikiModal({} as never, {} as never)],
    ['dossier', () => new DossierModal({} as never, {} as never)],
    ['rebuild, page refresh and dossier from the wiki panel', () => new RebuildModal({} as never, () => {})],
  ])('the %s dialog stays open on a background click', (_name, make) => {
    const modal = make();
    const onClose = vi.spyOn(modal, 'onClose').mockImplementation(() => {});
    background(modal).click();
    expect(onClose).not.toHaveBeenCalled();
    closeButton(modal).click();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
