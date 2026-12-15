/** The plugin's ID before the product was renamed. Obsidian sees the two as different plugins. */
export const FORMER_PLUGIN_ID = 'vault-engine';

export const FORMER_PLUGIN_NOTICE = 'Remembrancer is the new name of the Vault Engine plugin, and the two can’t run together. '
  + 'In Settings → Community plugins, turn off Vault Engine, then turn Remembrancer off and on again.';

/**
 * Whether the plugin is also turned on under its former ID. Both register the same views, so
 * the second to load would fail with nothing but "Failed to load plugin". The list of enabled
 * plugins is not in Obsidian's public types; without it, the answer is no.
 */
export function formerPluginOn(app: unknown): boolean {
  const enabled = (app as { plugins?: { enabledPlugins?: unknown } } | null)?.plugins?.enabledPlugins;
  return enabled instanceof Set && enabled.has(FORMER_PLUGIN_ID);
}
