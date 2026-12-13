// Server-side registration of the edit-note MCP App UI resource (#802). Reads the bundled
// index.html (built by @vault/mcp-app) at startup and serves it at ui://vault-engine/edit-note.
// The edit-note tool advertises it on itself (_meta.ui.resourceUri), as query-nodes does.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export const EDIT_NOTE_UI_RESOURCE_URI = "ui://vault-engine/edit-note";

const BUNDLE_PATH = createRequire(import.meta.url).resolve("@vault/mcp-app/edit-note.html");

// Read once at module load; a missing bundle fails the start, as for query-nodes.
let cachedHtml: string;
try {
  cachedHtml = readFileSync(BUNDLE_PATH, "utf-8");
} catch (err) {
  throw new Error(
    `edit-note UI bundle not found at ${BUNDLE_PATH}. Run \`npm run build -w @vault/mcp-app\` first. Underlying error: ${(err as Error).message}`,
  );
}

export function registerEditNoteUi(server: McpServer): void {
  registerAppResource(
    server,
    "edit-note UI",
    EDIT_NOTE_UI_RESOURCE_URI,
    { description: "An editor for one note's fields and body" },
    async () => ({ contents: [{ uri: EDIT_NOTE_UI_RESOURCE_URI, mimeType: RESOURCE_MIME_TYPE, text: cachedHtml }] }),
  );
}
