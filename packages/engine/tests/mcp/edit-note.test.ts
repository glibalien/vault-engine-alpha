// tests/mcp/edit-note.test.ts (#802)
import { describe, it, expect, beforeAll } from "vitest";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type Database from "better-sqlite3";
import { EDIT_NOTE_UI_RESOURCE_URI } from "../../src/mcp/ui/edit-note/register.js";
import { registerEditNote } from "../../src/mcp/tools/edit-note.js";
import { createServer } from "../../src/mcp/server.js";
import { createTestDb } from "../helpers/db.js";
import { seedNode } from "../helpers/summary-fixture.js";

const BUNDLE_PATH = createRequire(import.meta.url).resolve("@vault/mcp-app/edit-note.html");

beforeAll(() => {
  if (!existsSync(BUNDLE_PATH)) {
    throw new Error(`edit-note UI bundle missing at ${BUNDLE_PATH}. Run \`npm run build -w @vault/mcp-app\` first.`);
  }
});

async function connect(db: Database.Database, surface?: "full" | "external") {
  const server = createServer(db, surface ? { surface } : undefined);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "edit-note-test", version: "0.0.1" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, close: async () => { await client.close(); await server.close(); } };
}

const parse = (result: unknown) =>
  JSON.parse((result as { content: Array<{ text: string }> }).content[0]!.text) as { ok: boolean; data?: Record<string, unknown>; error?: { code: string } };

describe("edit-note (#802)", () => {
  it("advertises its app UI on the tool", () => {
    let config: Record<string, unknown> | undefined;
    const fake = { registerTool: (_name: string, c: Record<string, unknown>) => { config = c; } };
    registerEditNote(fake as unknown as McpServer, createTestDb());
    expect((config!._meta as { ui?: { resourceUri?: string } }).ui?.resourceUri).toBe(EDIT_NOTE_UI_RESOURCE_URI);
  });

  it("answers every host with the note as data: fields, body, version and content hash", async () => {
    const db = createTestDb();
    seedNode(db, "Plan", ["task"], { status: "open", due: "2026-12-20" });
    db.prepare("UPDATE nodes SET body = ?, version = 4, content_hash = 'abc' WHERE id = 'Plan'").run("The plan.");
    const { client, close } = await connect(db);
    try {
      const byTitle = parse(await client.callTool({ name: "edit-note", arguments: { title: "Plan" } }));
      expect(byTitle).toMatchObject({
        ok: true,
        data: { id: "Plan", title: "Plan", file_path: "Plan.md", types: ["task"], version: 4, content_hash: "abc", body: "The plan.", fields: { status: "open" } },
      });
      expect(parse(await client.callTool({ name: "edit-note", arguments: { node_id: "Plan" } })).data?.id).toBe("Plan");
      expect(parse(await client.callTool({ name: "edit-note", arguments: { title: "Nothing" } })).error?.code).toBe("NOT_FOUND");
      expect(parse(await client.callTool({ name: "edit-note", arguments: { node_id: "Plan", title: "Plan" } })).error?.code).toBe("INVALID_PARAMS");
    } finally {
      await close();
    }
  });

  it("serves its bundle, and is offered to signed-in clients", async () => {
    const { client, close } = await connect(createTestDb(), "external");
    try {
      const resource = await client.readResource({ uri: EDIT_NOTE_UI_RESOURCE_URI });
      const content = resource.contents[0] as { text?: string; mimeType?: string };
      expect(content.mimeType).toBe("text/html;profile=mcp-app");
      expect(content.text).toContain("<!-- vault-engine edit-note ui -->");
      const tools = await client.listTools();
      expect(tools.tools.map(t => t.name)).toContain("edit-note");
    } finally {
      await close();
    }
  });
});
