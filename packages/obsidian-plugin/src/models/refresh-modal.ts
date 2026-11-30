import { Modal } from 'obsidian';
import type { App } from 'obsidian';
import type { ModelService } from './discover-service.js';
import {
  applyLabel, groupHeading, groupOf, OVERWRITE_LABEL, rowLines, summaryLine,
  type RefreshGroup, type RefreshReport,
} from './refresh-format.js';

type RefreshService = Pick<ModelService, 'refreshPrices' | 'undo' | 'close'>;

const GROUP_ORDER: readonly RefreshGroup[] = ['write', 'kept', 'none'];

/** Append a child element built with plain DOM calls (so the window renders under jsdom too). */
function add<K extends keyof HTMLElementTagNameMap>(
  parent: HTMLElement, tag: K, text?: string, cls?: string,
): HTMLElementTagNameMap[K] {
  const el = parent.ownerDocument.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (cls) el.className = cls;
  parent.appendChild(el);
  return el;
}

/**
 * "Refresh prices" (#755): runs the Engine's `refresh-model-pricing` over every enabled
 * catalog model. It shows the dry run first, writes only when the user presses the button,
 * and then offers the run's undo. The same tool serves an AI caller, so the window adds no
 * rule of its own: every decision (manual prices kept, failed lookups left alone) is the
 * Engine's, and the window shows the reasons it gives.
 */
export class RefreshPricesModal extends Modal {
  private overwriteManual = false;
  /** Bumped by every check, an apply and closing, so a late result is dropped. */
  private seq = 0;
  private applying = false;
  /** A write whose outcome is unknown: the button checks again instead of writing. */
  private recheck = false;
  private report: RefreshReport | null = null;
  /** The request still out, if any: closing the Engine session waits for it. */
  private pending: Promise<unknown> | null = null;
  private body!: HTMLElement;
  private applyButton!: HTMLButtonElement;
  private option!: HTMLInputElement;

  constructor(app: App, private readonly service: RefreshService) {
    super(app);
  }

  onOpen(): void {
    const c = this.contentEl;
    c.replaceChildren();
    c.classList.add('ve-refresh-prices');
    add(c, 'h3', 'Refresh model prices');
    add(c, 'p', "Checks each enabled model's price against where its provider lists it: OpenRouter's model list, "
      + "the Fireworks model page, or, for Anthropic and OpenAI, which list no prices, the suite's price table. "
      + 'Nothing is written until you press the button below.', 've-refresh-intro');
    const label = add(c, 'label', undefined, 've-refresh-option');
    this.option = add(label, 'input');
    this.option.type = 'checkbox';
    label.append(` ${OVERWRITE_LABEL}`);
    add(c, 'p', 'A price with no recorded source counts as hand-set, as every price written before sources were recorded does. '
      + 'A replaced price then follows its provider: later refreshes update it too.', 've-refresh-hint');
    this.option.addEventListener('change', () => {
      this.overwriteManual = this.option.checked;
      void this.check();
    });
    this.body = add(c, 'div', undefined, 've-refresh-body');
    const buttons = add(c, 'div', undefined, 'modal-button-container');
    this.applyButton = add(buttons, 'button', 'Checking…', 'mod-cta');
    this.applyButton.disabled = true;
    this.applyButton.addEventListener('click', () => void (this.recheck ? this.check() : this.apply()));
    add(buttons, 'button', 'Close').addEventListener('click', () => this.close());
    void this.check();
  }

  /** The dry run. A newer check (the option changed) supersedes one still out. */
  async check(): Promise<void> {
    if (this.applying) return;
    this.recheck = false;
    this.option.disabled = false;
    const mine = ++this.seq;
    this.report = null;
    this.applyButton.disabled = true;
    this.applyButton.textContent = 'Checking…';
    this.body.replaceChildren();
    add(this.body, 'p', 'Checking prices. Each provider is asked, so this can take a few seconds.', 've-refresh-status');
    const res = await this.track(this.service.refreshPrices({ dryRun: true, overwriteManual: this.overwriteManual }));
    if (mine !== this.seq) return;
    if (!res.ok) {
      this.body.replaceChildren();
      add(this.body, 'p', `Could not check prices: ${res.message}`, 've-refresh-error');
      this.applyButton.textContent = applyLabel(0);
      return;
    }
    this.report = res.report;
    this.render(res.report);
    const count = res.report.would_write ?? 0;
    this.applyButton.textContent = applyLabel(count);
    this.applyButton.disabled = count === 0;
  }

  /** Write what the dry run showed. The Engine decides again from the notes as they are now,
   *  so the list shown afterwards is the run's own result. */
  async apply(): Promise<void> {
    if (this.applying || !this.report) return;
    this.applying = true;
    const mine = ++this.seq;
    this.applyButton.disabled = true;
    this.option.disabled = true;
    this.applyButton.textContent = 'Writing…';
    const res = await this.track(this.service.refreshPrices({ dryRun: false, overwriteManual: this.overwriteManual }));
    if (mine !== this.seq) return;
    if (!res.ok) {
      // The answer is all that failed to arrive, or the Engine stopped partway: either way
      // some notes may hold their new price already, so say so and offer a fresh check.
      this.body.prepend(this.line('p', `The write's outcome is unknown (${res.message}). Some prices may have been written: `
        + 'check again to see them as they are now. A run that wrote anything is in the undo history as refresh-model-pricing.',
      've-refresh-error'));
      this.applying = false;
      this.recheck = true;
      this.applyButton.textContent = 'Check again';
      this.applyButton.disabled = false;
      return;
    }
    this.render(res.report);
    this.applyButton.textContent = 'Written';
    if (res.report.operation_id) this.offerUndo(res.report.operation_id);
  }

  private render(report: RefreshReport): void {
    this.body.replaceChildren();
    add(this.body, 'p', summaryLine(report), 've-refresh-summary');
    for (const group of GROUP_ORDER) {
      const rows = report.models.filter(row => groupOf(row) === group);
      if (rows.length === 0) continue;
      const section = add(this.body, 'div', undefined, `ve-refresh-group ve-refresh-${group}`);
      add(section, 'h4', groupHeading(group, rows, report.dry_run));
      for (const row of rows) {
        const item = add(section, 'div', undefined, 've-refresh-row');
        add(item, 'div', `${row.title} — ${row.provider}`, 've-refresh-title');
        for (const text of rowLines(row)) add(item, 'div', text, 've-refresh-line');
      }
    }
  }

  private offerUndo(operationId: string): void {
    const box = this.line('div', undefined, 've-refresh-undo');
    this.body.querySelector('.ve-refresh-summary')?.after(box);
    add(box, 'span', 'Undo puts these notes back as they were. ');
    const button = add(box, 'button', 'Undo this refresh');
    add(box, 'div', `Undo id: ${operationId} (undo-operations, kept for a day)`, 've-refresh-line');
    button.addEventListener('click', () => {
      button.disabled = true;
      void this.track(this.service.undo(operationId)).then(res => {
        const text = !res.ok
          ? `Could not undo: ${res.message}`
          : res.conflicts > 0
            ? `Put back ${res.undone} note${res.undone === 1 ? '' : 's'}. ${res.conflicts} changed since and ${res.conflicts === 1 ? 'was' : 'were'} left as ${res.conflicts === 1 ? 'it is' : 'they are'}.`
            : `Put back ${res.undone} note${res.undone === 1 ? '' : 's'}.`;
        add(box, 'div', text, res.ok ? 've-refresh-status' : 've-refresh-error');
      });
    });
  }

  private line<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string): HTMLElementTagNameMap[K] {
    const el = this.contentEl.ownerDocument.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (cls) el.className = cls;
    return el;
  }

  private track<T>(request: Promise<T>): Promise<T> {
    const settled = request.finally(() => { if (this.pending === settled) this.pending = null; });
    this.pending = settled;
    return settled;
  }

  onClose(): void {
    this.seq++;
    this.contentEl.replaceChildren();
    // Closing ends the Engine session. A write still out must reach the Engine first, or the
    // session's teardown could beat it (as the Discover window waits for an add).
    const pending = this.pending ?? Promise.resolve();
    void pending.catch(() => {}).finally(() => this.service.close());
  }
}
