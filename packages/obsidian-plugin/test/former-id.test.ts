import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FORMER_PLUGIN_ID, formerPluginOn } from '../src/former-id.js';

describe('the plugin under its former ID', () => {
  it('has a new ID in the manifest', () => {
    const manifest = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'manifest.json'), 'utf8')) as { id: string };
    expect(manifest.id).toBe('remembrancer');
    expect(manifest.id).not.toBe(FORMER_PLUGIN_ID);
  });

  it('is noticed only when Obsidian lists it as turned on', () => {
    expect(formerPluginOn({ plugins: { enabledPlugins: new Set(['calendar', 'vault-engine', 'remembrancer']) } })).toBe(true);
    expect(formerPluginOn({ plugins: { enabledPlugins: new Set(['remembrancer']) } })).toBe(false);
    for (const app of [null, {}, { plugins: {} }, { plugins: { enabledPlugins: ['vault-engine'] } }]) expect(formerPluginOn(app)).toBe(false);
  });
});
