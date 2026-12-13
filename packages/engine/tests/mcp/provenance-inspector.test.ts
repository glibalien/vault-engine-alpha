import { expect, it } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { registerProvenance } from '../../src/mcp/tools/provenance.js';
import { inspectionFixture } from '../provenance/inspection-fixture.js';
import { encodeCursor } from '../../src/provenance/inspect.js';
import { clearDerivation } from '../../src/provenance/purge.js';
it('exposes bounded input reads and comparisons through the advertised MCP schema', async () => {
  const { db, inputId, prepared } = inspectionFixture();
  const server = new McpServer({ name: 'test', version: '1' }),
    client = new Client({ name: 'test', version: '1' });
  try {
    registerProvenance(server, db);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args: Record<string, unknown>) => {
      const r = await client.callTool({
        name: 'inspect-provenance',
        arguments: args,
      });
      return JSON.parse((r.content as Array<{ text: string }>)[0]!.text);
    };
    expect(
      (await call({ select: 'status' })).data.inspection_features,
    ).toContain('input_text_v1');
    expect(
      await call({
        select: 'output',
        output_revision_id: 'output',
        include_comparisons: true,
      }),
    ).toMatchObject({
      ok: true,
      data: { inputs: [{ comparison: 'unchanged' }] },
    });
    const req = {
      select: 'input_text',
      output_revision_id: 'output',
      input_id: inputId,
      max_bytes: 4,
    };
    const first = await call(req);
    expect(first).toMatchObject({
      ok: true,
      data: { segments: [{ text: 'aé' }] },
    });
    db.transaction(() =>
      clearDerivation(
        db,
        prepared.derivation_id,
        'purged',
        new Date().toISOString(),
      ),
    )();
    expect(
      await call({ ...req, cursor: first.data.next_cursor }),
    ).toMatchObject({
      ok: false,
      error: {
        code: 'VALIDATION_FAILED',
        details: { reason: 'PROVENANCE_REVOKED' },
      },
    });
    expect(await call({ ...req, input_id: 'other' })).toMatchObject({
      ok: false,
      error: { details: { reason: 'PROVENANCE_UNAVAILABLE' } },
    });
  } finally {
    await client.close();
    await server.close();
    db.close();
  }
});

it('rejects a legacy node-history cursor over MCP and allows restarting without it', async () => {
  const { db } = inspectionFixture();
  const server = new McpServer({ name: 'test', version: '1' }),
    client = new Client({ name: 'test', version: '1' });
  try {
    registerProvenance(server, db);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args: Record<string, unknown>) => {
      const result = await client.callTool({ name: 'inspect-provenance', arguments: args });
      return JSON.parse((result.content as Array<{ text: string }>)[0]!.text);
    };
    const cursor = encodeCursor('node:home', ['2026-09-17T00:00:00Z', 'output']);
    expect(await call({ select: 'node', node_id: 'home', cursor })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_PARAMS', details: { reason: 'PROVENANCE_LIMIT' } },
    });
    expect(await call({ select: 'node', node_id: 'home' })).toMatchObject({
      ok: true,
      data: { current_provenance: 'captured', outputs: [{ receipt: { output_revision_id: 'output' } }], next_cursor: null },
    });
  } finally {
    await client.close();
    await server.close();
    db.close();
  }
});

it('says what a select needs and does not take when a call is refused, and lists each select\'s parameters (#824)', async () => {
  const { db } = inspectionFixture();
  const server = new McpServer({ name: 'test', version: '1' }),
    client = new Client({ name: 'test', version: '1' });
  try {
    registerProvenance(server, db);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args: Record<string, unknown>) => {
      const result = await client.callTool({ name: 'inspect-provenance', arguments: args });
      return JSON.parse((result.content as Array<{ text: string }>)[0]!.text);
    };
    const refused = (message: string) => ({
      ok: false, error: { code: 'INVALID_PARAMS', message, details: { reason: 'PROVENANCE_LIMIT' } },
    });
    // The call a chat client made: a page's node_id where output wants a build's id.
    expect(await call({ select: 'output', node_id: 'home', limit: 1 })).toMatchObject(refused(
      'select output needs output_revision_id and does not take node_id. '
      + 'It takes output_revision_id, include_comparisons (optional), limit (optional), cursor (optional). '
      + 'To find a page\'s output_revision_id, call select node with its node_id: each build receipt it lists has one.'));
    expect(await call({ select: 'attempt', output_revision_id: 'output' })).toMatchObject(refused(
      'select attempt needs attempt_key and does not take output_revision_id. It takes attempt_key, flow (optional).'));
    expect(await call({ select: 'input_text', input_id: 'input' })).toMatchObject(refused(
      'select input_text needs output_revision_id. It takes output_revision_id, input_id, cursor (optional), max_bytes (optional).'));
    expect(await call({ select: 'node', node_id: 'home', include_comparisons: true })).toMatchObject(refused(
      'select node does not take include_comparisons. It takes node_id, limit (optional), cursor (optional).'));
    expect(await call({ select: 'status', node_id: 'home', limit: 5 })).toMatchObject(refused(
      'select status does not take node_id and limit. It takes no other parameters.'));
    // Right names, wrong value: the advertised schema lets an empty id through, the select's doesn't.
    // (The Engine's own server drops a blank optional parameter first, so there it reads as missing.)
    expect(await call({ select: 'refresh_target', output_revision_id: '' })).toMatchObject(refused(
      'select refresh_target has an invalid output_revision_id. It takes output_revision_id.'));
    // A refusal that is no parameter problem still says only its reason.
    expect(await call({ select: 'node', node_id: 'home', cursor: 'bad' })).toMatchObject(refused('PROVENANCE_LIMIT'));
    // The calls each message points to work.
    expect(await call({ select: 'node', node_id: 'home' })).toMatchObject({ ok: true });
    expect(await call({ select: 'output', output_revision_id: 'output', limit: 1 })).toMatchObject({ ok: true });

    const { tools } = await client.listTools();
    const description = tools.find(tool => tool.name === 'inspect-provenance')!.description!;
    for (const part of ['node: node_id', 'output: output_revision_id', 'input_text: output_revision_id and input_id',
      'text: payload_id', 'attempt: attempt_key', 'refresh_target: output_revision_id']) {
      expect(description).toContain(part);
    }
  } finally {
    await client.close();
    await server.close();
    db.close();
  }
});
