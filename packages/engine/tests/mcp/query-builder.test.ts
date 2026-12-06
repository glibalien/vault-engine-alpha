import { describe, it, expect, beforeEach } from 'vitest';
import type Database from 'better-sqlite3';
import { createTestDb } from '../helpers/db.js';
import { buildNodeQuery, type JoinFilter } from '../../src/mcp/query-builder.js';
import { classifyValue } from '../../src/pipeline/classify-value.js';

let db: Database.Database;

function seedTestData() {
  const insertNode = db.prepare(
    'INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  insertNode.run('n1', 'meetings/meeting.md', 'Team Meeting', 'Meeting body text', 'h1', 1000, 2000);
  insertNode.run('n2', 'notes/note.md', 'Quick Note', 'Note body text', 'h2', 2000, 3000);
  insertNode.run('n3', 'tasks/task.md', 'Fix Bug', 'Task body text', 'h3', 3000, 4000);

  const insertType = db.prepare('INSERT INTO node_types (node_id, schema_type) VALUES (?, ?)');
  insertType.run('n1', 'meeting');
  insertType.run('n1', 'note');
  insertType.run('n2', 'note');
  insertType.run('n3', 'task');

  const insertField = db.prepare(
    'INSERT INTO node_fields (node_id, field_name, value_text, value_number, value_date, value_json, source) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  insertField.run('n1', 'project', 'Vault Engine', null, null, null, 'frontmatter');
  insertField.run('n3', 'priority', null, 1, null, null, 'frontmatter');
  insertField.run('n2', 'old_field', 'leftover', null, null, null, 'orphan');
  // List fields stored as JSON arrays (e.g. list-of-enum)
  insertField.run('n1', 'context', null, null, null, '["work"]', 'frontmatter');
  insertField.run('n3', 'context', null, null, null, '["personal","work"]', 'frontmatter');
  // Enum field for ne testing
  insertField.run('n1', 'status', 'open', null, null, null, 'frontmatter');
  insertField.run('n2', 'status', 'done', null, null, null, 'frontmatter');
  insertField.run('n3', 'status', 'open', null, null, null, 'frontmatter');
  // Date fields stored as ISO strings in value_text (classifyValue treats them as strings)
  insertField.run('n1', 'scheduled', '2026-01-15', null, null, null, 'frontmatter');
  insertField.run('n2', 'scheduled', '2026-04-01', null, null, null, 'frontmatter');
  insertField.run('n3', 'scheduled', '2026-06-30', null, null, null, 'frontmatter');

  // Relationships now carry resolved_target_id (populated by the indexer and
  // backfilled on startup). Seed it directly so the incoming-references branch
  // — which joins on resolved_target_id = ? — returns rows as expected.
  const insertRel = db.prepare(
    'INSERT INTO relationships (source_id, target, rel_type, context, resolved_target_id) VALUES (?, ?, ?, ?, ?)'
  );
  insertRel.run('n1', 'Quick Note', 'wiki-link', null, 'n2');
}

function runQuery(filter: Parameters<typeof buildNodeQuery>[0]) {
  const { sql, countSql, params } = buildNodeQuery(filter, db);
  const rows = db.prepare(sql).all(...params) as Array<{ id: string; file_path: string; title: string | null; body: string | null }>;
  const { total } = db.prepare(countSql).get(...params) as { total: number };
  return { rows, total };
}

beforeEach(() => {
  db = createTestDb();
  seedTestData();
});

describe('buildNodeQuery', () => {
  describe('return shape', () => {
    it('returns sql, countSql, and params', () => {
      const result = buildNodeQuery({});
      expect(result).toHaveProperty('sql');
      expect(result).toHaveProperty('countSql');
      expect(result).toHaveProperty('params');
      expect(Array.isArray(result.params)).toBe(true);
    });

    it('sql starts with SELECT DISTINCT n.id', () => {
      const { sql } = buildNodeQuery({});
      expect(sql).toMatch(/^SELECT DISTINCT n\.id/);
    });

    it('countSql starts with SELECT COUNT(DISTINCT n.id)', () => {
      const { countSql } = buildNodeQuery({});
      expect(countSql).toMatch(/^SELECT COUNT\(DISTINCT n\.id\)/);
    });

    it('sql includes n.body in select', () => {
      const { sql } = buildNodeQuery({});
      expect(sql).toContain('n.body');
    });
  });

  describe('empty filter', () => {
    it('returns all nodes', () => {
      const { rows, total } = runQuery({});
      expect(total).toBe(3);
      expect(rows).toHaveLength(3);
    });

    it('params array is empty', () => {
      const { params } = buildNodeQuery({});
      expect(params).toHaveLength(0);
    });
  });

  describe('identity exclusion filters', () => {
    it('filters to explicit node_ids', () => {
      const { rows, total } = runQuery({ node_ids: ['n1', 'n3'] });
      expect(total).toBe(2);
      expect(rows.map(r => r.id).sort()).toEqual(['n1', 'n3']);
    });

    it('excludes explicit without_node_ids', () => {
      const { rows, total } = runQuery({ without_node_ids: ['n2'] });
      expect(total).toBe(2);
      expect(rows.map(r => r.id).sort()).toEqual(['n1', 'n3']);
    });

    it('excludes explicit without_titles case-insensitively', () => {
      const { rows, total } = runQuery({ without_titles: ['quick note'] });
      expect(total).toBe(2);
      expect(rows.map(r => r.id).sort()).toEqual(['n1', 'n3']);
    });
  });

  describe('created_since filter (#332)', () => {
    it('keeps nodes first indexed at or after the time', () => {
      db.prepare('UPDATE nodes SET created_at = ? WHERE id = ?').run(Date.parse('2026-11-01T00:00:00Z'), 'n1');
      db.prepare('UPDATE nodes SET created_at = ? WHERE id = ?').run(Date.parse('2026-11-16T09:00:00Z'), 'n2');
      db.prepare('UPDATE nodes SET created_at = NULL WHERE id = ?').run('n3');
      const { rows } = runQuery({ created_since: '2026-11-15T00:00:00Z' });
      expect(rows.map(r => r.id)).toEqual(['n2']);
      expect(buildNodeQuery({ created_since: '2026-11-15T00:00:00Z' }).sql).toContain('n.created_at >= ?');
    });
  });

  describe('path_prefix filter', () => {
    it('returns only nodes under the prefix', () => {
      const { rows, total } = runQuery({ path_prefix: 'meetings/' });
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n1');
    });

    it('returns empty when prefix matches nothing', () => {
      const { rows, total } = runQuery({ path_prefix: 'nonexistent/' });
      expect(total).toBe(0);
      expect(rows).toHaveLength(0);
    });

    it('uses LIKE with trailing wildcard in sql', () => {
      const { sql, params } = buildNodeQuery({ path_prefix: 'notes/' });
      expect(sql).toContain('n.file_path LIKE ?');
      expect(params).toContain('notes/%');
    });
  });

  describe('without_path_prefix filter', () => {
    it('excludes nodes under the prefix', () => {
      // n1 is under meetings/, n2 under notes/, n3 under tasks/
      const { rows, total } = runQuery({ without_path_prefix: 'meetings/' });
      expect(total).toBe(2);
      const ids = rows.map(r => r.id).sort();
      expect(ids).toEqual(['n2', 'n3']);
    });

    it('combines with path_prefix', () => {
      // All nodes are under some prefix; exclude tasks/
      const { rows, total } = runQuery({ without_path_prefix: 'tasks/' });
      expect(total).toBe(2);
      const ids = rows.map(r => r.id).sort();
      expect(ids).toEqual(['n1', 'n2']);
    });

    it('uses NOT LIKE in sql', () => {
      const { sql, params } = buildNodeQuery({ without_path_prefix: 'notes/' });
      expect(sql).toContain('n.file_path NOT LIKE ?');
      expect(params).toContain('notes/%');
    });
  });

  describe('path_dir filter', () => {
    it('matches root-level files with path_dir: ""', () => {
      // Add a root-level node for this test
      db.prepare(
        'INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run('n_root', 'root-note.md', 'Root Note', '', 'hr', 5000, 5000);

      const { rows, total } = runQuery({ path_dir: '' });
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n_root');

      // Clean up
      db.prepare('DELETE FROM nodes WHERE id = ?').run('n_root');
    });

    it('matches files in a specific directory (not subdirs)', () => {
      // Add a nested node
      db.prepare(
        'INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run('n_deep', 'meetings/sub/deep.md', 'Deep', '', 'hd', 5000, 5000);

      const { rows, total } = runQuery({ path_dir: 'meetings' });
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n1'); // meetings/meeting.md, not meetings/sub/deep.md

      db.prepare('DELETE FROM nodes WHERE id = ?').run('n_deep');
    });

    it('returns empty when no files in specified dir', () => {
      const { total } = runQuery({ path_dir: 'nonexistent' });
      expect(total).toBe(0);
    });
  });

  // #649: `_` and `%` in a folder name are not wildcards.
  describe('path filters read folder names literally', () => {
    beforeEach(() => {
      const insertNode = db.prepare(
        'INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      insertNode.run('u1', 'Export_A/One.md', 'One', '', 'u1', 1, 1);
      insertNode.run('u2', 'Export_A/Sub/Three.md', 'Three', '', 'u2', 1, 1);
      insertNode.run('x1', 'ExportBA/Two.md', 'Two', '', 'x1', 1, 1);
      insertNode.run('p1', '100%/Four.md', 'Four', '', 'p1', 1, 1);
      insertNode.run('p2', '100x/Five.md', 'Five', '', 'p2', 1, 1);
      insertNode.run('b1', 'a\\b/Six.md', 'Six', '', 'b1', 1, 1);
      insertNode.run('b2', 'axb/Seven.md', 'Seven', '', 'b2', 1, 1);
    });
    const ids = (filter: Parameters<typeof buildNodeQuery>[0]): string[] => runQuery(filter).rows.map(r => r.id).sort();

    it('path_prefix with an underscore matches only that folder', () => {
      expect(ids({ path_prefix: 'Export_A/' })).toEqual(['u1', 'u2']);
      expect(ids({ path_prefix: 'Export_' })).toEqual(['u1', 'u2']);
    });

    it('path_prefix with a percent sign matches only that folder', () => {
      expect(ids({ path_prefix: '100%/' })).toEqual(['p1']);
      expect(ids({ path_prefix: '100' })).toEqual(['p1', 'p2']);
      expect(ids({ path_prefix: '%' })).toEqual([]);
    });

    it('path_prefix keeps a backslash literal, as before', () => {
      expect(ids({ path_prefix: 'a\\b/' })).toEqual(['b1']);
    });

    it('without_path_prefix excludes only that folder', () => {
      expect(ids({ without_path_prefix: 'Export_A/' })).toEqual(['b1', 'b2', 'n1', 'n2', 'n3', 'p1', 'p2', 'x1']);
      expect(ids({ without_path_prefix: '100%/' })).not.toContain('p1');
      expect(ids({ without_path_prefix: '100%/' })).toContain('p2');
    });

    it('path_dir matches only files directly in that folder', () => {
      expect(ids({ path_dir: 'Export_A' })).toEqual(['u1']);
      expect(ids({ path_dir: 'Export_A/Sub' })).toEqual(['u2']);
      expect(ids({ path_dir: '100%' })).toEqual(['p1']);
    });

    it('reads them literally inside a where expression too', () => {
      expect(ids({ where: { any: [{ path_prefix: 'Export_A/' }, { path_dir: '100%' }] } })).toEqual(['p1', 'u1', 'u2']);
    });

    it('still ignores ASCII case, as before', () => {
      expect(ids({ path_prefix: 'export_a/' })).toEqual(['u1', 'u2']);
    });
  });

  describe('types filter', () => {
    it('returns nodes with the specified type', () => {
      const { rows, total } = runQuery({ types: ['task'] });
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n3');
    });

    it('intersection: returns only nodes with ALL types', () => {
      const { rows, total } = runQuery({ types: ['meeting', 'note'] });
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n1');
    });

    it('returns empty when no node has all specified types', () => {
      const { rows, total } = runQuery({ types: ['meeting', 'task'] });
      expect(total).toBe(0);
      expect(rows).toHaveLength(0);
    });
  });

  describe('without_types filter', () => {
    it('excludes nodes with the specified type', () => {
      const { rows, total } = runQuery({ without_types: ['note'] });
      // n1 has note, n2 has note — only n3 (task) remains
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n3');
    });

    it('excludes multiple types', () => {
      const { rows, total } = runQuery({ without_types: ['note', 'task'] });
      // n1 has note, n2 has note, n3 has task — none remain
      expect(total).toBe(0);
      expect(rows).toHaveLength(0);
    });

    it('returns all nodes when without_types matches nothing', () => {
      const { rows, total } = runQuery({ without_types: ['nonexistent'] });
      expect(total).toBe(3);
    });

    it('uses NOT IN subquery in sql', () => {
      const { sql, params } = buildNodeQuery({ without_types: ['meeting'] });
      expect(sql).toContain('NOT IN');
      expect(sql).toContain('node_types');
      expect(params).toContain('meeting');
    });
  });

  describe('field equality filter', () => {
    it('returns nodes with text field eq', () => {
      const { rows, total } = runQuery({ fields: { project: { eq: 'Vault Engine' } } });
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n1');
    });

    it('returns nodes with numeric field eq', () => {
      const { rows, total } = runQuery({ fields: { priority: { eq: 1 } } });
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n3');
    });

    it('returns empty for non-matching eq', () => {
      const { rows, total } = runQuery({ fields: { project: { eq: 'Other Project' } } });
      expect(total).toBe(0);
      expect(rows).toHaveLength(0);
    });

    it('field exists: true returns nodes with that field', () => {
      const { rows, total } = runQuery({ fields: { project: { exists: true } } });
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n1');
    });

    it('field exists: false returns nodes WITHOUT that field', () => {
      const { rows, total } = runQuery({ fields: { project: { exists: false } } });
      // n2 and n3 don't have project field
      expect(total).toBe(2);
      const ids = rows.map(r => r.id).sort();
      expect(ids).toEqual(['n2', 'n3']);
    });
  });

  describe('without_fields filter', () => {
    it('excludes nodes that have the specified field', () => {
      const { rows, total } = runQuery({ without_fields: ['project'] });
      // n1 has project — n2 and n3 remain
      expect(total).toBe(2);
      const ids = rows.map(r => r.id).sort();
      expect(ids).toEqual(['n2', 'n3']);
    });

    it('excludes multiple field names', () => {
      const { rows, total } = runQuery({ without_fields: ['project', 'priority'] });
      // n1 has project, n3 has priority — only n2 remains
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n2');
    });

    it('returns all nodes when without_fields matches nothing', () => {
      const { rows, total } = runQuery({ without_fields: ['nonexistent_field'] });
      expect(total).toBe(3);
    });

    it('uses NOT IN subquery in sql', () => {
      const { sql, params } = buildNodeQuery({ without_fields: ['project'] });
      expect(sql).toContain('NOT IN');
      expect(sql).toContain('node_fields');
      expect(params).toContain('project');
    });
  });

  describe('ne operator', () => {
    it('excludes nodes where text field equals the value', () => {
      const { rows, total } = runQuery({ fields: { status: { ne: 'done' } } });
      // n1=open, n2=done, n3=open — ne 'done' should return n1 and n3
      expect(total).toBe(2);
      const ids = rows.map(r => r.id).sort();
      expect(ids).toEqual(['n1', 'n3']);
    });

    it('excludes nodes where numeric field equals the value', () => {
      const { rows, total } = runQuery({ fields: { priority: { ne: 999 } } });
      // Only n3 has priority (=1), and 1 != 999
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n3');
    });

    it('returns empty when all matching nodes equal the ne value', () => {
      const { rows, total } = runQuery({ fields: { priority: { ne: 1 } } });
      // n3 has priority=1, ne 1 excludes it; no other nodes have priority
      expect(total).toBe(0);
      expect(rows).toHaveLength(0);
    });
  });

  describe('one_of operator', () => {
    it('matches any of the given text values', () => {
      const { rows, total } = runQuery({ fields: { status: { one_of: ['open', 'pending'] } } });
      // n1=open, n2=done, n3=open — one_of ['open','pending'] returns n1 and n3
      expect(total).toBe(2);
      const ids = rows.map(r => r.id).sort();
      expect(ids).toEqual(['n1', 'n3']);
    });

    it('matches any of the given numeric values', () => {
      const { rows, total } = runQuery({ fields: { priority: { one_of: [1, 2, 3] } } });
      // Only n3 has priority (=1)
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n3');
    });

    it('single-value array behaves like eq', () => {
      const { rows, total } = runQuery({ fields: { status: { one_of: ['done'] } } });
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n2');
    });

    it('returns empty when no values match', () => {
      const { rows, total } = runQuery({ fields: { status: { one_of: ['archived', 'cancelled'] } } });
      expect(total).toBe(0);
      expect(rows).toHaveLength(0);
    });

    it('throws on empty array', () => {
      expect(() => buildNodeQuery({ fields: { status: { one_of: [] } } })).toThrow(/INVALID_PARAMS/);
    });
  });

  describe('boolean fields', () => {
    // Stored as the write pipeline and the indexer store them (classifyValue):
    // n1 cooked, n2 not cooked, n3 has no such field.
    beforeEach(() => {
      const insert = db.prepare(
        'INSERT INTO node_fields (node_id, field_name, value_text, value_number, value_date, value_json, source) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      for (const [id, value] of [['n1', true], ['n2', false]] as const) {
        const c = classifyValue(value);
        insert.run(id, 'cooked', c.value_text, c.value_number, c.value_date, c.value_json, 'frontmatter');
      }
    });

    const ids = (filter: Parameters<typeof buildNodeQuery>[0]) => runQuery(filter).rows.map(r => r.id).sort();

    it('eq true and eq false match the stored booleans', () => {
      expect(ids({ fields: { cooked: { eq: true } } })).toEqual(['n1']);
      expect(ids({ fields: { cooked: { eq: false } } })).toEqual(['n2']);
    });

    it('ne excludes the given boolean', () => {
      expect(ids({ fields: { cooked: { ne: true } } })).toEqual(['n2']);
    });

    it('one_of matches any of the given booleans', () => {
      expect(ids({ fields: { cooked: { one_of: [true] } } })).toEqual(['n1']);
      expect(ids({ fields: { cooked: { one_of: [true, false] } } })).toEqual(['n1', 'n2']);
    });

    it('works inside a where expression', () => {
      expect(ids({ where: { any: [{ fields: { cooked: { eq: true } } }, { node_ids: ['n3'] }] } })).toEqual(['n1', 'n3']);
    });
  });

  describe('includes operator (JSON array membership)', () => {
    it('returns nodes whose list field contains the value', () => {
      const { rows, total } = runQuery({ fields: { context: { includes: 'personal' } } });
      // n1=["work"], n3=["personal","work"] — only n3 includes "personal"
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n3');
    });

    it('returns multiple nodes when value appears in multiple lists', () => {
      const { rows, total } = runQuery({ fields: { context: { includes: 'work' } } });
      // n1=["work"], n3=["personal","work"] — both include "work"
      expect(total).toBe(2);
      const ids = rows.map(r => r.id).sort();
      expect(ids).toEqual(['n1', 'n3']);
    });

    it('returns empty when no list contains the value', () => {
      const { rows, total } = runQuery({ fields: { context: { includes: 'nonexistent' } } });
      expect(total).toBe(0);
      expect(rows).toHaveLength(0);
    });
  });

  // #649: `_` and `%` in a contains value are not wildcards.
  describe('contains operator reads its value literally', () => {
    beforeEach(() => {
      const insertNode = db.prepare(
        'INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      const insertField = db.prepare(
        'INSERT INTO node_fields (node_id, field_name, value_text, value_number, value_date, value_json, source) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      for (const [id, text, json] of [
        ['c1', 'in_progress', null], ['c2', 'in-progress', null],
        ['c3', '50% done', null], ['c4', '50 units done', null],
        ['c5', null, '["a_b","other"]'], ['c6', null, '["axb"]'],
      ] as const) {
        insertNode.run(id, `stage/${id}.md`, id, '', id, 1, 1);
        insertField.run(id, 'stage', text, null, null, json, 'frontmatter');
      }
    });
    const ids = (value: string): string[] => runQuery({ fields: { stage: { contains: value } } }).rows.map(r => r.id).sort();

    it('matches an underscore only as an underscore', () => {
      expect(ids('in_progress')).toEqual(['c1']);
      expect(ids('a_b')).toEqual(['c5']);
    });

    it('matches a percent sign only as a percent sign', () => {
      expect(ids('50%')).toEqual(['c3']);
      expect(ids('%')).toEqual(['c3']);
    });

    it('still matches part of a value, ignoring ASCII case', () => {
      expect(ids('PROGRESS')).toEqual(['c1', 'c2']);
      expect(ids('done')).toEqual(['c3', 'c4']);
    });
  });

  describe('contains operator on list fields', () => {
    it('matches inside JSON array values', () => {
      const { rows, total } = runQuery({ fields: { context: { contains: 'work' } } });
      // Both n1 (["work"]) and n3 (["personal","work"]) have "work" in their JSON
      expect(total).toBe(2);
      const ids = rows.map(r => r.id).sort();
      expect(ids).toEqual(['n1', 'n3']);
    });

    it('still works on scalar text fields', () => {
      const { rows, total } = runQuery({ fields: { project: { contains: 'Vault' } } });
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n1');
    });
  });

  describe('date comparison operators', () => {
    it('lte returns nodes with date on or before the threshold', () => {
      // n1=2026-01-15, n2=2026-04-01, n3=2026-06-30
      const { rows, total } = runQuery({ fields: { scheduled: { lte: '2026-04-01' } } });
      expect(total).toBe(2);
      const ids = rows.map(r => r.id).sort();
      expect(ids).toEqual(['n1', 'n2']);
    });

    it('gte returns nodes with date on or after the threshold', () => {
      const { rows, total } = runQuery({ fields: { scheduled: { gte: '2026-04-01' } } });
      expect(total).toBe(2);
      const ids = rows.map(r => r.id).sort();
      expect(ids).toEqual(['n2', 'n3']);
    });

    it('gt returns nodes with date strictly after the threshold', () => {
      const { rows, total } = runQuery({ fields: { scheduled: { gt: '2026-04-01' } } });
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n3');
    });

    it('lt returns nodes with date strictly before the threshold', () => {
      const { rows, total } = runQuery({ fields: { scheduled: { lt: '2026-04-01' } } });
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n1');
    });

    it('date range with gte + lte combined on same field', () => {
      const { rows, total } = runQuery({
        fields: { scheduled: { gte: '2026-02-01', lte: '2026-05-01' } },
      });
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n2');
    });

    it('eq on date string matches via value_text', () => {
      const { rows, total } = runQuery({ fields: { scheduled: { eq: '2026-04-01' } } });
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n2');
    });
  });

  describe('date comparison operators against value_date column', () => {
    // The indexer stores Date-typed field values in node_fields.value_date
    // (see classifyValue in src/pipeline/classify-value.ts). The seed at the
    // top of this file stores `scheduled` in value_text instead, which masks
    // the bug. These tests insert into value_date directly to verify that
    // gt/lt/gte/lte/eq/ne work against properly typed date fields.
    function seedDateNode(id: string, title: string, due: string) {
      db.prepare(
        'INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(id, `dated/${id}.md`, title, '', `h-${id}`, 1000, 2000);
      db.prepare(
        'INSERT INTO node_fields (node_id, field_name, value_text, value_number, value_date, value_json, source) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(id, 'due', null, null, due, null, 'frontmatter');
    }

    beforeEach(() => {
      seedDateNode('d1', 'Past', '2026-01-15');
      seedDateNode('d2', 'Mid',  '2026-04-01');
      seedDateNode('d3', 'Late', '2026-06-30');
    });

    it('gte against value_date returns rows on or after threshold', () => {
      const { rows } = runQuery({ fields: { due: { gte: '2026-04-01' } } });
      const ids = rows.map(r => r.id).sort();
      expect(ids).toEqual(['d2', 'd3']);
    });

    it('lte against value_date returns rows on or before threshold', () => {
      const { rows } = runQuery({ fields: { due: { lte: '2026-04-01' } } });
      const ids = rows.map(r => r.id).sort();
      expect(ids).toEqual(['d1', 'd2']);
    });

    it('gt against value_date is strict', () => {
      const { rows } = runQuery({ fields: { due: { gt: '2026-04-01' } } });
      expect(rows.map(r => r.id)).toEqual(['d3']);
    });

    it('lt against value_date is strict', () => {
      const { rows } = runQuery({ fields: { due: { lt: '2026-04-01' } } });
      expect(rows.map(r => r.id)).toEqual(['d1']);
    });

    it('eq against value_date matches the row', () => {
      const { rows } = runQuery({ fields: { due: { eq: '2026-04-01' } } });
      expect(rows.map(r => r.id)).toEqual(['d2']);
    });

    it('ne against value_date excludes the row', () => {
      const { rows } = runQuery({ fields: { due: { ne: '2026-04-01' } } });
      const ids = rows.map(r => r.id).sort();
      expect(ids).toEqual(['d1', 'd3']);
    });
  });

  describe('multi-field filters (param ordering)', () => {
    it('includes + eq across two fields returns correct results', () => {
      // n1: context=["work"], status=open
      // n3: context=["personal","work"], status=open
      // n2: status=done (no context)
      const { rows, total } = runQuery({
        fields: { context: { includes: 'work' }, status: { eq: 'open' } },
      });
      expect(total).toBe(2);
      const ids = rows.map(r => r.id).sort();
      expect(ids).toEqual(['n1', 'n3']);
    });

    it('includes narrowing on specific value + eq', () => {
      const { rows, total } = runQuery({
        fields: { context: { includes: 'personal' }, status: { eq: 'open' } },
      });
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n3');
    });

    it('ne + eq across two fields', () => {
      // status ne "done" (n1=open, n3=open) + priority exists with eq 1 (n3)
      const { rows, total } = runQuery({
        fields: { status: { ne: 'done' }, priority: { eq: 1 } },
      });
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n3');
    });

    it('contains on list + eq on scalar', () => {
      const { rows, total } = runQuery({
        fields: { context: { contains: 'personal' }, status: { eq: 'open' } },
      });
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n3');
    });
  });

  describe('combined filters', () => {
    it('types + path_prefix narrows correctly', () => {
      // n1 is in meetings/ and has type meeting
      const { rows, total } = runQuery({ types: ['meeting'], path_prefix: 'meetings/' });
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n1');
    });

    it('types + without_types is handled (redundant but valid)', () => {
      // ask for note type but exclude note — should return 0
      const { rows, total } = runQuery({ types: ['note'], without_types: ['note'] });
      expect(total).toBe(0);
    });

    it('without_types + without_fields', () => {
      // Exclude note type (removes n1, n2), exclude priority field (removes n3) — nothing left
      const { rows, total } = runQuery({ without_types: ['note'], without_fields: ['priority'] });
      expect(total).toBe(0);
    });

    it('path_prefix + without_fields', () => {
      // notes/ prefix → n2. n2 has old_field, not project. without_fields: [old_field] removes n2.
      const { rows, total } = runQuery({ path_prefix: 'notes/', without_fields: ['old_field'] });
      expect(total).toBe(0);
    });
  });

  describe('modified_since filter', () => {
    it('returns nodes modified at or after the timestamp', () => {
      // n1 mtime=1000, n2 mtime=2000, n3 mtime=3000 (unix seconds)
      // modified_since is parsed as a date string; use a far-past date to get all
      const { rows, total } = runQuery({ modified_since: '1970-01-01' });
      expect(total).toBe(3);
    });

    it('uses >= comparison in sql', () => {
      const { sql } = buildNodeQuery({ modified_since: '2020-01-01' });
      expect(sql).toContain('n.file_mtime >= ?');
    });

    it('compares against milliseconds (matches indexer storage)', () => {
      // Indexer writes Math.floor(st.mtimeMs); see src/indexer/indexer.ts.
      // A cutoff in the future must exclude an mtime in the past, even when
      // they are millisecond-scale numbers (~1.7e12) rather than seconds.
      const recentMs  = Date.UTC(2026, 0, 1); // 2026-01-01T00:00:00Z in ms
      const futureIso = '2027-01-01';
      db.prepare(
        'INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run('m1', 'mtime/m1.md', 'M1', '', 'hm1', recentMs, recentMs);

      const { rows: included } = runQuery({ modified_since: '2025-01-01' });
      expect(included.some(r => r.id === 'm1')).toBe(true);

      const { rows: excluded } = runQuery({ modified_since: futureIso });
      expect(excluded.some(r => r.id === 'm1')).toBe(false);
    });
  });

  describe('references filter - outgoing', () => {
    it('returns nodes that link outgoing to target', () => {
      // n1 links to 'Quick Note' (n2)
      const { rows, total } = runQuery({ references: { target: 'Quick Note', direction: 'outgoing' } });
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n1');
    });

    it('returns empty when no node links to target', () => {
      const { rows, total } = runQuery({ references: { target: 'Nonexistent', direction: 'outgoing' } });
      expect(total).toBe(0);
    });
  });

  describe('references filter - incoming', () => {
    it('returns nodes that are linked to (incoming) from others', () => {
      // n2 (Quick Note) is linked to by n1
      const { rows, total } = runQuery({ references: { target: 'Quick Note', direction: 'incoming' } });
      expect(total).toBe(1);
      expect(rows[0].id).toBe('n1');
    });

    it('returns empty when target does not resolve', () => {
      const { rows, total } = runQuery({ references: { target: 'Ghost Node', direction: 'incoming' } });
      expect(total).toBe(0);
    });

    it('throws when db is not provided for incoming direction', () => {
      expect(() => buildNodeQuery({ references: { target: 'x', direction: 'incoming' } })).toThrow();
    });
  });
});

describe('join_filters compile to EXISTS clauses', () => {
  beforeEach(() => {
    // Reset and seed: task t1 (status=open) linked to project p1 (status=done),
    // task t2 (status=open) linked to project p2 (status=todo).
    db = createTestDb();

    const ins = db.prepare('INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    ins.run('t1', 'Tasks/t1.md', 'T1', '', null, null, null);
    ins.run('t2', 'Tasks/t2.md', 'T2', '', null, null, null);
    ins.run('p1', 'Projects/p1.md', 'P1', '', null, null, null);
    ins.run('p2', 'Projects/p2.md', 'P2', '', null, null, null);

    const ty = db.prepare('INSERT INTO node_types (node_id, schema_type) VALUES (?, ?)');
    ty.run('t1', 'task'); ty.run('t2', 'task'); ty.run('p1', 'project'); ty.run('p2', 'project');

    const fld = db.prepare('INSERT INTO node_fields (node_id, field_name, value_text, value_number, value_date, value_json, source) VALUES (?, ?, ?, ?, ?, ?, ?)');
    fld.run('t1', 'status', 'open', null, null, null, 'yaml');
    fld.run('t2', 'status', 'open', null, null, null, 'yaml');
    fld.run('p1', 'status', 'done', null, null, null, 'yaml');
    fld.run('p2', 'status', 'todo', null, null, null, 'yaml');

    const rel = db.prepare('INSERT INTO relationships (source_id, target, rel_type, context, resolved_target_id) VALUES (?, ?, ?, NULL, ?)');
    rel.run('t1', 'P1', 'project', 'p1');
    rel.run('t2', 'P2', 'project', 'p2');
  });

  it('outgoing join_filter with rel_type only returns tasks that have any project edge', () => {
    const { rows } = runQuery({
      types: ['task'],
      join_filters: [{ rel_type: 'project' }],
    });
    expect(rows.map(r => r.id).sort()).toEqual(['t1', 't2']);
  });

  it('outgoing join_filter with target filter narrows to matching targets', () => {
    const { rows } = runQuery({
      types: ['task'],
      join_filters: [{
        rel_type: 'project',
        target: { fields: { status: { eq: 'done' } } },
      }],
    });
    expect(rows.map(r => r.id)).toEqual(['t1']);
  });

  it('rel_type array compiles to IN and matches any listed type', () => {
    const { rows } = runQuery({
      types: ['task'],
      join_filters: [{ rel_type: ['project', 'parent_project'] }],
    });
    expect(rows.map(r => r.id).sort()).toEqual(['t1', 't2']);
  });

  it('direction: incoming flips edge predicate', () => {
    const { rows } = runQuery({
      types: ['project'],
      join_filters: [{
        direction: 'incoming',
        rel_type: 'project',
        target: { types: ['task'], fields: { status: { eq: 'open' } } },
      }],
    });
    expect(rows.map(r => r.id).sort()).toEqual(['p1', 'p2']);
  });

  it('multiple join_filters AND together (independent matches allowed)', () => {
    // Add assignee relationship on t1 only.
    db.prepare('INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('u1', 'People/u1.md', 'U1', '', null, null, null);
    db.prepare('INSERT INTO node_types (node_id, schema_type) VALUES (?, ?)').run('u1', 'person');
    db.prepare('INSERT INTO node_fields (node_id, field_name, value_text, value_number, value_date, value_json, source) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('u1', 'role', 'engineer', null, null, null, 'yaml');
    db.prepare('INSERT INTO relationships (source_id, target, rel_type, context, resolved_target_id) VALUES (?, ?, ?, NULL, ?)')
      .run('t1', 'U1', 'assignee', 'u1');

    const { rows } = runQuery({
      types: ['task'],
      join_filters: [
        { rel_type: 'project', target: { fields: { status: { eq: 'done' } } } },
        { rel_type: 'assignee', target: { fields: { role: { eq: 'engineer' } } } },
      ],
    });
    expect(rows.map(r => r.id)).toEqual(['t1']);
  });

  it('without_joins compiles to NOT EXISTS', () => {
    const { rows } = runQuery({
      types: ['task'],
      without_joins: [{ rel_type: 'project', target: { fields: { status: { eq: 'done' } } } }],
    });
    expect(rows.map(r => r.id)).toEqual(['t2']);
  });

  it('unresolved edges are invisible to join_filters', () => {
    // Add t3 with an unresolved project edge.
    db.prepare('INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('t3', 'Tasks/t3.md', 'T3', '', null, null, null);
    db.prepare('INSERT INTO node_types (node_id, schema_type) VALUES (?, ?)').run('t3', 'task');
    db.prepare('INSERT INTO node_fields (node_id, field_name, value_text, value_number, value_date, value_json, source) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('t3', 'status', 'open', null, null, null, 'yaml');
    db.prepare('INSERT INTO relationships (source_id, target, rel_type, context, resolved_target_id) VALUES (?, ?, ?, NULL, NULL)')
      .run('t3', 'GhostProject', 'project');

    const { rows } = runQuery({
      types: ['task'],
      join_filters: [{ rel_type: 'project' }],
    });
    // t3 has only an unresolved edge, so join_filters without target still excludes it.
    expect(rows.map(r => r.id).sort()).toEqual(['t1', 't2']);
  });

  it('JoinFilter with neither rel_type nor target is rejected', () => {
    expect(() => buildNodeQuery({
      join_filters: [{} as JoinFilter],
    }, db)).toThrow(/INVALID_PARAMS/);
  });

  it('nested join_filters inside target are rejected (multi-hop deferred)', () => {
    expect(() => buildNodeQuery({
      types: ['task'],
      join_filters: [{
        rel_type: 'project',
        target: {
          // @ts-expect-error deliberately invalid multi-hop target
          join_filters: [{ rel_type: 'parent_project' }],
        },
      }],
    }, db)).toThrow(/INVALID_PARAMS/);
  });

  it('alias uniqueness under nesting', () => {
    // Outer types + nested target types: both would want t0, but scoping keeps them unique.
    const { rows } = runQuery({
      types: ['task'],
      fields: { status: { eq: 'open' } },
      join_filters: [{
        rel_type: 'project',
        target: { types: ['project'], fields: { status: { eq: 'done' } } },
      }],
    });
    expect(rows.map(r => r.id)).toEqual(['t1']);
  });
});

describe('full_text filter', () => {
  it('matches a literal substring in the body, case-insensitively', () => {
    const { sql, params } = buildNodeQuery({ full_text: 'meeting BODY' }, db);
    const rows = db.prepare(sql).all(...params) as Array<{ id: string }>;
    expect(rows.map((r) => r.id)).toEqual(['n1']);
  });

  it('matches against the title as well as the body', () => {
    const { sql, params } = buildNodeQuery({ full_text: 'Fix Bug' }, db);
    const rows = db.prepare(sql).all(...params) as Array<{ id: string }>;
    expect(rows.map((r) => r.id)).toEqual(['n3']);
  });

  it('combines with other filters using AND semantics', () => {
    // 'Meeting' is not implied by types:['note'] (both n1 and n2 are notes), so a
    // result of only n1 proves full_text genuinely narrows within the type filter.
    const { sql, params } = buildNodeQuery({ types: ['note'], full_text: 'Meeting' }, db);
    const rows = db.prepare(sql).all(...params) as Array<{ id: string }>;
    expect(rows.map((r) => r.id)).toEqual(['n1']);
  });

  it('treats LIKE wildcards as literal characters (escapes %)', () => {
    const ins = db.prepare(
      'INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    ins.run('n4', 'misc/a.md', 'Sale A', '50% off everything', 'h4', 5000, 6000);
    ins.run('n5', 'misc/b.md', 'Sale B', '50 dollars saved', 'h5', 5001, 6001);
    // Literal '50%' must match only n4. If wildcards leaked, '%50%%' would also match
    // n5's '50 dollars'.
    const { sql, params } = buildNodeQuery({ full_text: '50%' }, db);
    const ids = (db.prepare(sql).all(...params) as Array<{ id: string }>).map((r) => r.id);
    expect(ids).toEqual(['n4']);
  });

  it('emits no clause for an empty full_text (no-op)', () => {
    const { sql, params } = buildNodeQuery({ full_text: '' }, db);
    const rows = db.prepare(sql).all(...params) as Array<{ id: string }>;
    expect(rows.length).toBe(3); // all seeded nodes, unfiltered
  });
});

describe('bounded Boolean predicates', () => {
  it('OR includes independent branches with missing fields and deduplicates identities', () => {
    const where: NonNullable<Parameters<typeof buildNodeQuery>[0]['where']> = { any: [{ fields: { old_field: { eq: 'leftover' } } }, { fields: { priority: { eq: 1 } } }] };
    const result = runQuery({where});
    expect(result.rows.map(r=>r.id).sort()).toEqual(['n2','n3']);
    expect(result.total).toBe(2);
    expect(runQuery({types:['task'],where}).rows.map(r=>r.id)).toEqual(['n3']);
    expect(runQuery({where:{any:[where,where]}}).total).toBe(2);
  });
  it('uses branch-local target expressions and preserves parameter order', () => {
    const result=runQuery({where:{any:[{join_filters:[{rel_type:'wiki-link',target:{where:{any:[{fields:{old_field:{eq:'leftover'}}},{title_eq:'absent'}]}}}]},{title_eq:'Fix Bug'}]}});
    expect(result.rows.map(r=>r.id).sort()).toEqual(['n1','n3']);
    expect(result.total).toBe(2);
  });
  it('binds literal values and leaves missing/list operator semantics intact', () => {
    expect(runQuery({where:{any:[{title_eq:"' OR 1=1 --"},{fields:{context:{includes:'personal'}}}]}}).rows.map(r=>r.id)).toEqual(['n3']);
    expect(runQuery({where:{all:[{fields:{priority:{exists:false}}},{without_types:['meeting']}]}}).rows.map(r=>r.id)).toEqual(['n2']);
  });
});
