// src/mcp/ui/query-nodes/register.ts
//
// Server-side registration of the query-nodes MCP App UI resource.
// Reads the bundled index.html (built by @vault/mcp-app) at startup
// and serves it via registerAppResource at ui://vault-engine/query-nodes.
//
// Tool-side metadata (_meta.ui.resourceUri) is wired in src/mcp/tools/query-nodes.ts
// so the model and the host see the link advertised on the tool itself.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  registerAppResource,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export const QUERY_NODES_UI_RESOURCE_URI = "ui://vault-engine/query-nodes";

/**
 * The bundled HTML, built by `@vault/mcp-app` (`npm run build -w @vault/mcp-app`) and found through
 * that package's `exports`, so the same path serves `tsx`, vitest and the compiled Engine (#802: the
 * UI moved out of the Engine when a second tool got one).
 */
const BUNDLE_PATH = createRequire(import.meta.url).resolve("@vault/mcp-app/query-nodes.html");

// Read once at module load. Throws if the bundle is missing — fail-fast
// rather than registering a resource that 404s on every fetch.
let cachedHtml: string;
try {
  cachedHtml = readFileSync(BUNDLE_PATH, "utf-8");
} catch (err) {
  throw new Error(
    `query-nodes UI bundle not found at ${BUNDLE_PATH}. Run \`npm run build -w @vault/mcp-app\` first. Underlying error: ${(err as Error).message}`,
  );
}

export function registerQueryNodesUi(server: McpServer): void {
  registerAppResource(
    server,
    "query-nodes UI",
    QUERY_NODES_UI_RESOURCE_URI,
    {
      description: "Interactive table view for query-nodes results",
    },
    async () => ({
      contents: [
        {
          uri: QUERY_NODES_UI_RESOURCE_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: cachedHtml,
        },
      ],
    }),
  );
}
