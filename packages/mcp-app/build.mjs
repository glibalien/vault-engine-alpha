// Builds each MCP App UI into one self-contained HTML file, dist/<app>/index.html, which the Engine
// serves as a ui:// resource (packages/engine/src/mcp/ui/). vite-plugin-singlefile inlines every
// script and style, and only takes one entry per build, so each app gets its own build.
import { build } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { fileURLToPath } from 'node:url';

/** The apps, one folder of src/ each (its index.html is the entry). */
export const APPS = ['query-nodes', 'edit-note'];

const isDev = process.env.NODE_ENV === 'development';

for (const app of APPS) {
  const root = fileURLToPath(new URL(`./src/${app}`, import.meta.url));
  await build({
    configFile: false,
    root,
    // Vite would read this package's tsconfig.json for JSX; say it here so no config lookup
    // can leave JSX in classic mode ("React is not defined" at render, the 2026-07-28 hotfix).
    esbuild: { jsx: 'automatic' },
    plugins: [viteSingleFile()],
    logLevel: 'warn',
    build: {
      sourcemap: isDev ? 'inline' : undefined,
      cssMinify: !isDev,
      minify: !isDev,
      rollupOptions: { input: fileURLToPath(new URL(`./src/${app}/index.html`, import.meta.url)) },
      outDir: fileURLToPath(new URL(`./dist/${app}`, import.meta.url)),
      emptyOutDir: true,
    },
  });
  console.log(`[mcp-app] built dist/${app}/index.html`);
}
