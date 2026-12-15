// AI-caller parity for #842: a task made over MCP with a title and nothing else holds the same
// fields as the one the Obsidian plugin writes for "Create task". The plugin writes its task notes
// into the vault itself (the Engine's watcher reads files and never writes them, so nothing could
// complete a note after the fact), which means two writers must agree on what a new note holds.
// This drives both from one schema: the Engine through real MCP tools, the plugin through the
// functions its writer calls, fed by `describe-schema` as the plugin reads it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createTestDb } from '../packages/engine/tests/helpers/db.js';
import { createTempVault } from '../packages/engine/tests/helpers/vault.js';
import { WriteLockManager } from '../packages/engine/src/sync/write-lock.js';
import { createGlobalField } from '../packages/engine/src/global-fields/crud.js';
import { createSchemaDefinition } from '../packages/engine/src/schema/crud.js';
import { registerCreateNode } from '../packages/engine/src/mcp/tools/create-node.js';
import { registerDescribeSchema } from '../packages/engine/src/mcp/tools/describe-schema.js';
import { readTaskSchema } from '../packages/obsidian-plugin/src/engine/task-schema-shape.js';
import { creationFields, newTaskFileName, taskNoteText } from '../packages/obsidian-plugin/src/tasks/new-task.js';
import { dayOf, partsIn } from '../packages/obsidian-plugin/src/tasks/day-time.js';

/** A note's frontmatter, read as YAML: what the note holds, whatever its quoting and key order. */
function frontmatter(text: string): Record<string, unknown> {
  const block = /^---\n([\s\S]*?)\n---/.exec(text)?.[1];
  assert.ok(block !== undefined, 'the note has frontmatter');
  return parse(block) as Record<string, unknown>;
}

test('a task made over MCP holds what the plugin\'s "Create task" writes', async (t) => {
  const db = createTestDb();
  const { vaultPath, cleanup } = createTempVault();
  t.after(() => { db.close(); cleanup(); });

  // A task kind with every shape of default: required and optional, plain and a date token, on a
  // text field, a date field and a link to a daily note; and fields with none.
  createGlobalField(db, { name: 'status', field_type: 'enum', enum_values: ['open', 'done'], required: true, default_value: 'open' });
  createGlobalField(db, { name: 'priority', field_type: 'enum', enum_values: ['low', 'normal', 'high'], default_value: 'normal' });
  createGlobalField(db, { name: 'scheduled', field_type: 'date', default_value: '$now' });
  createGlobalField(db, { name: 'made', field_type: 'string', default_value: '$now:YYYY-MM-DDTHH:mm' });
  createGlobalField(db, { name: 'day', field_type: 'reference', reference_target: 'daily', required: true, default_value: '$now:YYYY-MM-DD' });
  createGlobalField(db, { name: 'due', field_type: 'date' });
  createGlobalField(db, { name: 'tags', field_type: 'list', list_item_type: 'string' });
  createSchemaDefinition(db, { name: 'daily', field_claims: [] });
  createSchemaDefinition(db, {
    name: 'task', default_directory: 'Tasks',
    field_claims: ['status', 'priority', 'scheduled', 'made', 'day', 'due', 'tags'].map(field => ({ field })),
  });

  const server = new McpServer({ name: 'parity', version: '1' });
  registerDescribeSchema(server, db);
  registerCreateNode(server, db, new WriteLockManager(), vaultPath);
  const client = new Client({ name: 'parity', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  t.after(async () => { await client.close(); await server.close(); });
  const call = (tool: { name: string; arguments: Record<string, unknown> }) => client.callTool(tool) as never;

  // The Engine's task: a title and the kind, nothing else.
  const made = JSON.parse(((await client.callTool({ name: 'create-node', arguments: { title: 'Call the buyer', types: ['task'] } })).content as Array<{ text: string }>)[0]!.text) as
    { ok: boolean; data: { file_path: string } };
  assert.equal(made.ok, true);
  const engineNote = frontmatter(readFileSync(join(vaultPath, made.data.file_path), 'utf8'));

  // The plugin's task: the same kind as the plugin reads it, completed by the plugin's own writer.
  // Both take the moment from this machine's clock; a minute ticking over between the two writes
  // would differ in `made`, so the test is tried again when it does.
  const schema = await readTaskSchema(call, 'task');
  assert.ok(schema !== null, 'the plugin read the task kind');
  const pluginNote = () => frontmatter(taskNoteText('types', ['task'], creationFields(schema, {}, partsIn(new Date(), null)), '', value => stringify(value)));
  let plugin = pluginNote();
  if (plugin['made'] !== engineNote['made']) plugin = { ...pluginNote(), made: engineNote['made'] };

  assert.deepEqual(plugin, engineNote);
  // And it is the whole set: every default, required or not, and nothing for a field with none.
  assert.deepEqual(Object.keys(engineNote).sort(), ['day', 'made', 'priority', 'scheduled', 'status', 'types']);
  assert.equal(engineNote['priority'], 'normal');
  assert.match(String(engineNote['scheduled']), /^\d{4}-\d{2}-\d{2}$/);
  assert.match(String(engineNote['day']), /^\[\[\d{4}-\d{2}-\d{2}\]\]$/);

  // A field the caller leaves empty on purpose stays empty for both.
  const bare = JSON.parse(((await client.callTool({ name: 'create-node', arguments: { title: 'Ring the supplier', types: ['task'], fields: { priority: null, scheduled: null } } })).content as Array<{ text: string }>)[0]!.text) as
    { ok: boolean; data: { file_path: string } };
  assert.equal(bare.ok, true);
  const engineBare = frontmatter(readFileSync(join(vaultPath, bare.data.file_path), 'utf8'));
  const pluginBare = frontmatter(taskNoteText('types', ['task'], creationFields(schema, { priority: '', scheduled: '' }, partsIn(new Date(), null)), '', value => stringify(value)));
  assert.deepEqual(Object.keys(pluginBare).sort(), ['day', 'made', 'status', 'types']);
  assert.deepEqual(Object.keys(engineBare).filter(key => engineBare[key] !== null).sort(), ['day', 'made', 'status', 'types']);
});

// #845: a kind that names its notes by a template. The plugin names a task note it writes by the
// template, as create-node does, from the same rule in @vault/contract.
test('a task kind with a file-name template names the note the same way over MCP and in the plugin', async (t) => {
  const db = createTestDb();
  const { vaultPath, cleanup } = createTempVault();
  t.after(() => { db.close(); cleanup(); });
  createGlobalField(db, { name: 'status', field_type: 'enum', enum_values: ['open', 'done'], required: true, default_value: 'open' });
  createGlobalField(db, { name: 'client', field_type: 'string' });
  createSchemaDefinition(db, {
    name: 'task', default_directory: 'Tasks', filename_template: '{date} - {client} - {title}.md',
    field_claims: ['status', 'client'].map(field => ({ field })),
  });

  const server = new McpServer({ name: 'parity', version: '1' });
  registerDescribeSchema(server, db);
  registerCreateNode(server, db, new WriteLockManager(), vaultPath);
  const client = new Client({ name: 'parity', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  t.after(async () => { await client.close(); await server.close(); });
  const call = (tool: { name: string; arguments: Record<string, unknown> }) => client.callTool(tool) as never;

  const title = 'Call: the buyer';
  const fields = { client: 'Acme' };
  const made = JSON.parse(((await client.callTool({ name: 'create-node', arguments: { title, types: ['task'], fields } })).content as Array<{ text: string }>)[0]!.text) as
    { ok: boolean; data: { file_path: string } };
  assert.equal(made.ok, true);

  const schema = await readTaskSchema(call, 'task');
  assert.ok(schema !== null, 'the plugin read the task kind');
  assert.equal(schema.filenameTemplate, '{date} - {client} - {title}.md');
  const named = newTaskFileName(schema.filenameTemplate, title, fields, dayOf(partsIn(new Date(), null)));
  assert.ok('name' in named);
  assert.equal(`Tasks/${named.name}.md`, made.data.file_path);
});
