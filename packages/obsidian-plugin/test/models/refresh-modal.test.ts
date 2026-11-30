import { describe, expect, it, vi } from 'vitest';
import { RefreshPricesModal } from '../../src/models/refresh-modal.js';
import type { RefreshResult, UndoResult } from '../../src/models/discover-service.js';
import type { RefreshModelRow, RefreshReport } from '../../src/models/refresh-format.js';

const APP = {} as never;

const row = (over: Partial<RefreshModelRow>): RefreshModelRow => ({
  title: 'Alpha', provider: 'fireworks', model: 'accounts/fireworks/models/alpha',
  price: null, price_source: 'manual', price_checked: null,
  listed: { input: 2, output: 6, cache_read: 0.25 }, listed_source: 'fireworks-page',
  status: 'new_price', difference: [], action: 'update', ...over,
});

const DRY: RefreshReport = {
  dry_run: true, would_write: 1, counts: {},
  models: [
    row({}),
    row({ title: 'Fancy', provider: 'openrouter', price: { input: 0.4, output: 1.2 }, status: 'changed', action: 'keep_manual', reason: 'the price is manual' }),
    row({ title: 'Router', provider: 'openrouter', listed: null, listed_source: null, status: 'no_listed_price', action: 'none', reason: 'OpenRouter lists no price for this model' }),
  ],
};
const APPLIED: RefreshReport = {
  dry_run: false, written: 1, skipped_count: 0, operation_id: 'op-1', counts: {},
  models: [row({ written: true }), DRY.models[1]!, DRY.models[2]!],
};

const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

function service(over: {
  refreshPrices?: (opts: { dryRun: boolean; overwriteManual: boolean }) => Promise<RefreshResult>;
  undo?: (id: string) => Promise<UndoResult>;
} = {}) {
  return {
    refreshPrices: vi.fn(over.refreshPrices ?? (async ({ dryRun }) => ({ ok: true as const, report: dryRun ? DRY : APPLIED }))),
    undo: vi.fn(over.undo ?? (async () => ({ ok: true as const, undone: 1, conflicts: 0 }))),
    close: vi.fn(async () => {}),
  };
}

const text = (m: RefreshPricesModal): string => m.contentEl.textContent ?? '';
const button = (m: RefreshPricesModal, label: RegExp): HTMLButtonElement =>
  [...m.contentEl.querySelectorAll('button')].find(b => label.test(b.textContent ?? ''))!;
const option = (m: RefreshPricesModal): HTMLInputElement => m.contentEl.querySelector('input[type=checkbox]')!;

describe('RefreshPricesModal (#755)', () => {
  it('opens on a dry run and lists each model under what a write would do to it', async () => {
    const svc = service();
    const m = new RefreshPricesModal(APP, svc);
    m.open();
    expect(text(m)).toContain('Checking prices');
    await flush();

    expect(svc.refreshPrices).toHaveBeenCalledWith({ dryRun: true, overwriteManual: false });
    const headings = [...m.contentEl.querySelectorAll('h4')].map(h => h.textContent);
    expect(headings).toEqual(['Prices to write (1)', 'Hand-set prices kept (1)', 'No listed price, or the lookup failed (1)']);
    expect(text(m)).toContain('3 models checked: 1 to write, 1 hand-set kept, 1 with no listed price or a failed lookup.');
    expect(text(m)).toContain('OpenRouter lists no price for this model');
    const apply = button(m, /^Write 1 price$/);
    expect(apply.disabled).toBe(false);
  });

  it('checks again with hand-set prices included when the option is ticked, dropping the older answer', async () => {
    let releaseFirst!: (r: RefreshResult) => void;
    const svc = service({
      refreshPrices: vi.fn()
        .mockImplementationOnce(() => new Promise<RefreshResult>(res => { releaseFirst = res; }))
        .mockImplementation(async () => ({ ok: true, report: { ...DRY, would_write: 2 } })),
    });
    const m = new RefreshPricesModal(APP, svc);
    m.open();
    option(m).checked = true;
    option(m).dispatchEvent(new Event('change'));
    await flush();
    releaseFirst({ ok: true, report: { ...DRY, would_write: 0 } });
    await flush();

    expect(svc.refreshPrices).toHaveBeenLastCalledWith({ dryRun: true, overwriteManual: true });
    expect(button(m, /^Write 2 prices$/).disabled).toBe(false);
  });

  it('writes on the button, shows the result, and offers the run\'s undo', async () => {
    const svc = service();
    const m = new RefreshPricesModal(APP, svc);
    m.open();
    await flush();
    button(m, /^Write 1 price$/).click();
    await flush();

    expect(svc.refreshPrices).toHaveBeenLastCalledWith({ dryRun: false, overwriteManual: false });
    expect(text(m)).toContain('Wrote 1 model note.');
    expect([...m.contentEl.querySelectorAll('h4')].map(h => h.textContent)[0]).toBe('Prices written (1)');
    expect(text(m)).toContain('Written.');
    expect(text(m)).toContain('Undo id: op-1');
    expect(button(m, /^Written$/).disabled).toBe(true);
    expect(option(m).disabled).toBe(true);

    button(m, /^Undo this refresh$/).click();
    await flush();
    expect(svc.undo).toHaveBeenCalledWith('op-1');
    expect(text(m)).toContain('Put back 1 note.');
  });

  it('says when an undo left notes changed since', async () => {
    const svc = service({ undo: async () => ({ ok: true, undone: 1, conflicts: 2 }) });
    const m = new RefreshPricesModal(APP, svc);
    m.open();
    await flush();
    button(m, /^Write 1 price$/).click();
    await flush();
    button(m, /^Undo this refresh$/).click();
    await flush();
    expect(text(m)).toContain('Put back 1 note. 2 changed since and were left as they are.');
  });

  it('offers no write when there is nothing to write, and says why a check failed', async () => {
    const none = new RefreshPricesModal(APP, service({ refreshPrices: async () => ({ ok: true, report: { ...DRY, would_write: 0 } }) }));
    none.open();
    await flush();
    expect(button(none, /^Nothing to write$/).disabled).toBe(true);

    const failed = new RefreshPricesModal(APP, service({ refreshPrices: async () => ({ ok: false, message: 'engine unreachable' }) }));
    failed.open();
    await flush();
    expect(text(failed)).toContain('Could not check prices: engine unreachable');
    expect(button(failed, /^Nothing to write$/).disabled).toBe(true);
  });

  it('calls a failed write unknown, not unwritten, and offers a fresh check', async () => {
    const svc = service({
      refreshPrices: vi.fn(async ({ dryRun }: { dryRun: boolean }) => dryRun
        ? { ok: true as const, report: DRY }
        : { ok: false as const, message: 'network error' }),
    });
    const m = new RefreshPricesModal(APP, svc);
    m.open();
    await flush();
    button(m, /^Write 1 price$/).click();
    await flush();

    expect(text(m)).toContain("The write's outcome is unknown (network error). Some prices may have been written");
    expect(text(m)).not.toContain('Nothing was written');
    const again = button(m, /^Check again$/);
    expect(again.disabled).toBe(false);
    again.click();
    await flush();
    expect(svc.refreshPrices).toHaveBeenLastCalledWith({ dryRun: true, overwriteManual: false });
    expect(button(m, /^Write 1 price$/).disabled).toBe(false);
  });

  it('closes the Engine session only after a write still out has reached the Engine', async () => {
    let releaseWrite!: (r: RefreshResult) => void;
    const order: string[] = [];
    const svc = service({
      refreshPrices: vi.fn(async ({ dryRun }: { dryRun: boolean }) => dryRun
        ? { ok: true as const, report: DRY }
        : new Promise<RefreshResult>(res => { releaseWrite = (r) => { order.push('write'); res(r); }; })),
    });
    svc.close.mockImplementation(async () => { order.push('close'); });
    const m = new RefreshPricesModal(APP, svc);
    m.open();
    await flush();
    button(m, /^Write 1 price$/).click();
    await flush();
    m.close();
    await flush();
    expect(svc.close).not.toHaveBeenCalled();

    releaseWrite({ ok: true, report: APPLIED });
    await flush();
    expect(order).toEqual(['write', 'close']);
  });
});
