import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import { ok, fail } from './errors.js';
import { nodeIdentityParamsError } from './resolve-identity.js';
import { projectFieldValues, type FieldRow } from '../../fields/project.js';
import { readExplicitNullFields } from '../../fields/explicit-null.js';
import { resolveTarget } from '../../resolver/resolve.js';
import { EDIT_NOTE_UI_RESOURCE_URI } from '../ui/edit-note/register.js';

/**
 * edit-note (#802): open one note in an editor that an MCP App host shows inside the conversation
 * (`@vault/mcp-app` `edit-note`). The editor reads the note itself and saves through update-node
 * with the version and content hash it read, so a change made elsewhere is refused, never
 * overwritten. Every host gets the same plain answer (the parity rule): the note's fields, body,
 * version and content hash, enough to change it with update-node.
 */
const paramsShape = {
  node_id: z.string().optional(),
  file_path: z.string().optional(),
  title: z.string().optional(),
};

interface NodeRow { id: string; file_path: string; title: string | null; body: string | null; version: number; content_hash: string | null }

function findNode(db: Database.Database, params: { node_id?: string; file_path?: string; title?: string }): NodeRow | undefined {
  const byId = (id: string) => db.prepare('SELECT id, file_path, title, body, version, content_hash FROM nodes WHERE id = ?').get(id) as NodeRow | undefined;
  if (params.node_id) return byId(params.node_id);
  if (params.file_path) {
    return db.prepare('SELECT id, file_path, title, body, version, content_hash FROM nodes WHERE file_path = ?').get(params.file_path) as NodeRow | undefined;
  }
  if (params.title) {
    // As get-node finds a note by title: the exact title, then path and basename resolution.
    const exact = db.prepare('SELECT id FROM nodes WHERE title = ?').get(params.title) as { id: string } | undefined;
    const id = exact?.id ?? resolveTarget(db, params.title)?.id;
    return id ? byId(id) : undefined;
  }
  return undefined;
}

export function registerEditNote(server: McpServer, db: Database.Database): void {
  registerAppTool(
    server,
    'edit-note',
    {
      description: 'Open one note for the user to edit in place: hosts that render MCP Apps (claude.ai, Claude Desktop) show an editor for its fields and body inside the conversation, and every edit the user makes there is saved through update-node with the version and content hash it read, so a change made elsewhere meanwhile is refused and shown, never overwritten. Use it when the user asks to edit, review or fix a note themselves. Specify exactly one of node_id, file_path or title. Every host also gets the note as data: id, title, file_path, types, version, content_hash, fields and body. In a host with no editor, change the note with update-node (pass expected_version and expected_content_hash from here).',
      inputSchema: paramsShape,
      _meta: { ui: { resourceUri: EDIT_NOTE_UI_RESOURCE_URI } },
    },
    async (params) => {
      const identityError = nodeIdentityParamsError(params);
      if (identityError) return fail('INVALID_PARAMS', identityError);
      const node = findNode(db, params);
      if (!node) return fail('NOT_FOUND', 'No note matches that node_id, file_path or title.');
      const types = (db.prepare('SELECT schema_type FROM node_types WHERE node_id = ? ORDER BY rowid')
        .all(node.id) as Array<{ schema_type: string }>).map(t => t.schema_type);
      const fieldRows = db.prepare('SELECT * FROM node_fields WHERE node_id = ?').all(node.id) as FieldRow[];
      const fields = projectFieldValues(fieldRows, readExplicitNullFields(db, node.id));
      return ok({
        id: node.id,
        title: node.title,
        file_path: node.file_path,
        types,
        version: node.version,
        content_hash: node.content_hash,
        fields,
        body: node.body ?? '',
      });
    },
  );
}
