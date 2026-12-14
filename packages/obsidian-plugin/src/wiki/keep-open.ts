import type { Modal } from 'obsidian';

/**
 * Keep a build dialog open when the dimmed background around it is clicked, so only its own Cancel or
 * Close, its ×, or Escape closes it. A stray click outside closed a dialog that was still waiting for
 * its paid button, and nothing started (2026-12-13).
 *
 * Obsidian has no setting for this: its modal closes from a click listener on the background element
 * inside `containerEl` (through `onClickOutside` off macOS, directly on macOS; seen in Obsidian 1.15).
 * A capture-phase listener on `containerEl` sees that click first, and stopping it there keeps it from
 * reaching the background. Clicks inside the dialog (`modalEl`) pass untouched.
 */
export function keepOpenOnClickOutside(modal: Modal): void {
  modal.containerEl.addEventListener('click', event => {
    if (event.target instanceof Node && !modal.modalEl.contains(event.target)) event.stopPropagation();
  }, true);
}
