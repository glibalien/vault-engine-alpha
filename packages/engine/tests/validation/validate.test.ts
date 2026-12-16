import { describe, it, expect } from 'vitest';
import { choicesStandTogether } from '@vault/contract';
import { validateProposedState } from '../../src/validation/validate.js';
import type {
  GlobalFieldDefinition,
  FieldClaim,
  EnumMismatchDetails,
  RequiredMissingDetails,
  TypeMismatchDetails,
} from '../../src/validation/types.js';
import type { FileContext } from '../../src/validation/resolve-default.js';

// ── Helpers ──────────────────────────────────────────────────────────────

function gf(
  overrides: Partial<Omit<GlobalFieldDefinition, 'overrides_allowed'>> & {
    name: string;
    overrides_allowed?: Partial<GlobalFieldDefinition['overrides_allowed']>;
  },
): GlobalFieldDefinition {
  const { overrides_allowed, ...rest } = overrides;
  return {
    field_type: 'string',
    enum_values: null,
    reference_target: null,
    description: null,
    default_value: null,
    required: false,
    ai_guessable: false,
    overrides_allowed: { required: false, default_value: false, enum_values: false, ai_guessable: false, ...overrides_allowed },
    list_item_type: null,
    ui_hints: null,
    ...rest,
  };
}

function claim(overrides: Partial<FieldClaim> & { schema_name: string; field: string }): FieldClaim {
  return {
    label: null,
    description: null,
    sort_order: 1000,
    required_override: null,
    default_value_override: { kind: 'inherit' },
    enum_values_override: null,
    ai_guessable_override: null,
    ...overrides,
  };
}

// ── Tests ────────────────────────────────────────────────────────────────

describe('validateProposedState', () => {
  it('valid state passes — string field with string value', () => {
    const globals = new Map([
      ['title', gf({ name: 'title' })],
    ]);
    const claims = new Map([
      ['note', [claim({ schema_name: 'note', field: 'title' })]],
    ]);

    const result = validateProposedState(
      { title: 'Hello' },
      ['note'],
      claims,
      globals,
    );

    expect(result.valid).toBe(true);
    expect(result.issues).toHaveLength(0);
    expect(result.coerced_state.title).toBeDefined();
    expect(result.coerced_state.title.value).toBe('Hello');
    expect(result.coerced_state.title.source).toBe('provided');
    expect(result.coerced_state.title.changed).toBe(false);
  });

  it('REQUIRED_MISSING — required field not provided', () => {
    const globals = new Map([
      ['title', gf({ name: 'title', required: true })],
    ]);
    const claims = new Map([
      ['note', [claim({ schema_name: 'note', field: 'title' })]],
    ]);

    const result = validateProposedState(
      {},
      ['note'],
      claims,
      globals,
    );

    expect(result.valid).toBe(false);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].code).toBe('REQUIRED_MISSING');
    expect(result.issues[0].field).toBe('title');
  });

  it('non-required field with default — NOT auto-populated (default is just metadata)', () => {
    const globals = new Map([
      ['status', gf({ name: 'status', default_value: 'open' })],
    ]);
    const claims = new Map([
      ['task', [claim({ schema_name: 'task', field: 'status' })]],
    ]);

    const result = validateProposedState(
      {},
      ['task'],
      claims,
      globals,
    );

    expect(result.valid).toBe(true);
    expect(result.coerced_state.status).toBeUndefined();
  });

  it('null overrides default on non-required — field excluded from coerced_state', () => {
    const globals = new Map([
      ['status', gf({ name: 'status', default_value: 'open' })],
    ]);
    const claims = new Map([
      ['task', [claim({ schema_name: 'task', field: 'status' })]],
    ]);

    const result = validateProposedState(
      { status: null },
      ['task'],
      claims,
      globals,
    );

    expect(result.valid).toBe(true);
    expect(result.coerced_state.status).toBeUndefined();
    expect(result.issues).toHaveLength(0);
  });

  it('null on required field — raises REQUIRED_MISSING', () => {
    const globals = new Map([
      ['title', gf({ name: 'title', required: true, default_value: 'untitled' })],
    ]);
    const claims = new Map([
      ['note', [claim({ schema_name: 'note', field: 'title' })]],
    ]);

    const result = validateProposedState(
      { title: null },
      ['note'],
      claims,
      globals,
    );

    expect(result.valid).toBe(false);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].code).toBe('REQUIRED_MISSING');
    expect(result.issues[0].field).toBe('title');
    expect(result.coerced_state.title).toBeUndefined();
  });

  it('coercion applied — string "5" for number field', () => {
    const globals = new Map([
      ['priority', gf({ name: 'priority', field_type: 'number' })],
    ]);
    const claims = new Map([
      ['task', [claim({ schema_name: 'task', field: 'priority' })]],
    ]);

    const result = validateProposedState(
      { priority: '5' },
      ['task'],
      claims,
      globals,
    );

    expect(result.valid).toBe(true);
    expect(result.coerced_state.priority.value).toBe(5);
    expect(result.coerced_state.priority.changed).toBe(true);
    expect(result.coerced_state.priority.original).toBe('5');
    expect(result.coerced_state.priority.source).toBe('provided');
  });

  it('enum mismatch — invalid enum value produces ENUM_MISMATCH with closest_matches', () => {
    const globals = new Map([
      ['status', gf({ name: 'status', field_type: 'enum', enum_values: ['open', 'closed', 'in-progress'] })],
    ]);
    const claims = new Map([
      ['task', [claim({ schema_name: 'task', field: 'status' })]],
    ]);

    const result = validateProposedState(
      { status: 'opne' },
      ['task'],
      claims,
      globals,
    );

    expect(result.valid).toBe(false);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].code).toBe('ENUM_MISMATCH');
    expect(result.issues[0].field).toBe('status');
    const details = result.issues[0].details as EnumMismatchDetails;
    expect(details.provided).toBe('opne');
    expect(details.allowed_values).toEqual(['open', 'closed', 'in-progress']);
    expect(details.closest_match).toBe('open');
  });

  it('enum mismatch — gibberish input produces null closest_match', () => {
    const globals = new Map([
      ['status', gf({ name: 'status', field_type: 'enum', enum_values: ['open', 'closed', 'in-progress'] })],
    ]);
    const claims = new Map([
      ['task', [claim({ schema_name: 'task', field: 'status' })]],
    ]);

    const result = validateProposedState(
      { status: 'xyzzy' },
      ['task'],
      claims,
      globals,
    );

    expect(result.valid).toBe(false);
    const details = result.issues[0].details as EnumMismatchDetails;
    expect(details.provided).toBe('xyzzy');
    expect(details.allowed_values).toEqual(['open', 'closed', 'in-progress']);
    expect(details.closest_match).toBeNull();
  });

  it('orphan pass-through — unknown field in coerced_state with source="orphan"', () => {
    const globals = new Map([
      ['title', gf({ name: 'title' })],
    ]);
    const claims = new Map([
      ['note', [claim({ schema_name: 'note', field: 'title' })]],
    ]);

    const result = validateProposedState(
      { title: 'Hello', custom_tag: 'my-tag' },
      ['note'],
      claims,
      globals,
    );

    expect(result.valid).toBe(true);
    expect(result.coerced_state.custom_tag).toBeDefined();
    expect(result.coerced_state.custom_tag.value).toBe('my-tag');
    expect(result.coerced_state.custom_tag.source).toBe('orphan');
    expect(result.coerced_state.custom_tag.changed).toBe(false);
    expect(result.orphan_fields).toContain('custom_tag');
  });

  it('required cancellation — disagreeing required overrides cancel to global default', () => {
    const globals = new Map([
      ['status', gf({ name: 'status', overrides_allowed: { required: true, default_value: true, enum_values: true } })],
      ['title', gf({ name: 'title', required: true })],
    ]);
    const claims = new Map([
      ['task', [
        claim({ schema_name: 'task', field: 'status', required_override: true }),
        claim({ schema_name: 'task', field: 'title' }),
      ]],
      ['note', [
        claim({ schema_name: 'note', field: 'status', required_override: false }),
        claim({ schema_name: 'note', field: 'title' }),
      ]],
    ]);

    const result = validateProposedState(
      {},
      ['task', 'note'],
      claims,
      globals,
    );

    // status: required overrides disagree, cancels to global required=false, so missing is fine
    // title: globally required, no value → REQUIRED_MISSING
    expect(result.valid).toBe(false);
    const codes = result.issues.map(i => i.code);
    expect(codes).toContain('REQUIRED_MISSING');
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].field).toBe('title');
  });

  it('all-schemaless — unknown types, all fields become orphans', () => {
    const globals = new Map<string, GlobalFieldDefinition>();
    const claims = new Map<string, FieldClaim[]>();

    const result = validateProposedState(
      { foo: 'bar', count: 42 },
      ['unknown-type'],
      claims,
      globals,
    );

    expect(result.valid).toBe(true);
    expect(result.effective_fields.size).toBe(0);
    expect(result.orphan_fields).toEqual(expect.arrayContaining(['foo', 'count']));
    expect(result.coerced_state.foo.source).toBe('orphan');
    expect(result.coerced_state.count.source).toBe('orphan');
  });

  // ── Cancellation semantics (required/default override conflicts) ──────

  it('cancellation — disagreeing required overrides cancel to global, provided value still coerced', () => {
    const globals = new Map([
      ['status', gf({ name: 'status', field_type: 'enum', enum_values: ['open', 'closed'], overrides_allowed: { required: true, default_value: true, enum_values: true } })],
    ]);
    const claims = new Map([
      ['task', [claim({ schema_name: 'task', field: 'status', required_override: true })]],
      ['project', [claim({ schema_name: 'project', field: 'status', required_override: false })]],
    ]);

    const result = validateProposedState(
      { status: 'open' },
      ['task', 'project'],
      claims,
      globals,
    );

    // Cancellation: required disagrees, falls back to global required=false. Value is valid.
    expect(result.valid).toBe(true);
    expect(result.coerced_state.status).toBeDefined();
    expect(result.coerced_state.status.value).toBe('open');
    expect(result.coerced_state.status.source).toBe('provided');
    expect(result.coerced_state.status.changed).toBe(false);
  });

  it('cancellation — coercion applied on field with cancelled required overrides', () => {
    const globals = new Map([
      ['status', gf({ name: 'status', field_type: 'enum', enum_values: ['open', 'closed'], overrides_allowed: { required: true, default_value: true, enum_values: true } })],
    ]);
    const claims = new Map([
      ['task', [claim({ schema_name: 'task', field: 'status', required_override: true })]],
      ['project', [claim({ schema_name: 'project', field: 'status', required_override: false })]],
    ]);

    const result = validateProposedState(
      { status: 'OPEN' },  // case mismatch, should be coerced
      ['task', 'project'],
      claims,
      globals,
    );

    expect(result.coerced_state.status).toBeDefined();
    expect(result.coerced_state.status.value).toBe('open');
    expect(result.coerced_state.status.changed).toBe(true);
    expect(result.coerced_state.status.original).toBe('OPEN');
  });

  it('cancellation — invalid value on cancelled-required field reports TYPE_MISMATCH', () => {
    const globals = new Map([
      ['priority', gf({ name: 'priority', field_type: 'number', overrides_allowed: { required: true, default_value: true, enum_values: true } })],
    ]);
    const claims = new Map([
      ['task', [claim({ schema_name: 'task', field: 'priority', required_override: true })]],
      ['project', [claim({ schema_name: 'project', field: 'priority', required_override: false })]],
    ]);

    const result = validateProposedState(
      { priority: 'not-a-number' },
      ['task', 'project'],
      claims,
      globals,
    );

    expect(result.valid).toBe(false);
    const codes = result.issues.map(i => i.code);
    expect(codes).toContain('TYPE_MISMATCH');
    expect(result.coerced_state.priority).toBeUndefined();
  });

  it('cancellation — missing field with cancelled required is fine (global required=false)', () => {
    const globals = new Map([
      ['status', gf({ name: 'status', overrides_allowed: { required: true, default_value: true, enum_values: true } })],
    ]);
    const claims = new Map([
      ['task', [claim({ schema_name: 'task', field: 'status', required_override: true })]],
      ['project', [claim({ schema_name: 'project', field: 'status', required_override: false })]],
    ]);

    const result = validateProposedState(
      {},
      ['task', 'project'],
      claims,
      globals,
    );

    // global required=false, overrides cancel → not required → valid
    expect(result.valid).toBe(true);
    expect(result.coerced_state.status).toBeUndefined();
  });

  it('cancellation — default conflicts cancel to global, required+no-default → REQUIRED_MISSING', () => {
    const globals = new Map([
      ['status', gf({ name: 'status', required: true, overrides_allowed: { required: true, default_value: true, enum_values: true } })],
    ]);
    const claims = new Map([
      ['task', [claim({ schema_name: 'task', field: 'status', default_value_override: { kind: 'override', value: 'open' } })]],
      ['project', [claim({ schema_name: 'project', field: 'status', default_value_override: { kind: 'override', value: 'active' } })]],
    ]);

    const result = validateProposedState(
      {},
      ['task', 'project'],
      claims,
      globals,
    );

    // Defaults cancel to global default (null). Required=true + no default → REQUIRED_MISSING
    expect(result.valid).toBe(false);
    const codes = result.issues.map(i => i.code);
    expect(codes).toContain('REQUIRED_MISSING');
    expect(result.coerced_state.status).toBeUndefined();
  });

  it('cancellation — null on cancelled-required field is deletion intent, no error', () => {
    const globals = new Map([
      ['status', gf({ name: 'status', overrides_allowed: { required: true, default_value: true, enum_values: true } })],
    ]);
    const claims = new Map([
      ['task', [claim({ schema_name: 'task', field: 'status', required_override: true })]],
      ['project', [claim({ schema_name: 'project', field: 'status', required_override: false })]],
    ]);

    const result = validateProposedState(
      { status: null },
      ['task', 'project'],
      claims,
      globals,
    );

    // null is deletion intent — field excluded, not required after cancellation
    expect(result.valid).toBe(true);
    expect(result.coerced_state.status).toBeUndefined();
    expect(result.issues).toHaveLength(0);
  });

  it('multi-type claimed field is not classified as orphan', () => {
    const globals = new Map([
      ['status', gf({ name: 'status', overrides_allowed: { required: true, default_value: true, enum_values: true } })],
    ]);
    const claims = new Map([
      ['task', [claim({ schema_name: 'task', field: 'status', required_override: true })]],
      ['project', [claim({ schema_name: 'project', field: 'status', required_override: false })]],
    ]);

    const result = validateProposedState(
      { status: 'hello' },
      ['task', 'project'],
      claims,
      globals,
    );

    expect(result.orphan_fields).not.toContain('status');
    expect(result.coerced_state.status).toBeDefined();
    expect(result.coerced_state.status.source).toBe('provided');
  });

  it('list element failure — list<number> with bad element', () => {
    const globals = new Map([
      ['scores', gf({ name: 'scores', field_type: 'list', list_item_type: 'number' })],
    ]);
    const claims = new Map([
      ['task', [claim({ schema_name: 'task', field: 'scores' })]],
    ]);

    const result = validateProposedState(
      { scores: ['1', 'bad', '3'] },
      ['task'],
      claims,
      globals,
    );

    expect(result.valid).toBe(false);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].code).toBe('LIST_ITEM_COERCION_FAILED');
    expect(result.issues[0].field).toBe('scores');
    const details = result.issues[0].details as { element_errors: Array<{ index: number }> };
    expect(details.element_errors).toBeDefined();
    expect(details.element_errors[0].index).toBe(1);
  });

  // ── Required + Default interaction ──────────────────────────────────

  it('required + default — missing field populated from default instead of erroring', () => {
    const globals = new Map([
      ['status', gf({ name: 'status', required: true, default_value: 'open' })],
    ]);
    const claims = new Map([
      ['task', [claim({ schema_name: 'task', field: 'status' })]],
    ]);

    const result = validateProposedState(
      {},
      ['task'],
      claims,
      globals,
    );

    expect(result.valid).toBe(true);
    expect(result.issues).toHaveLength(0);
    expect(result.coerced_state.status).toBeDefined();
    expect(result.coerced_state.status.value).toBe('open');
    expect(result.coerced_state.status.source).toBe('defaulted');
  });

  it('required + no default — still errors with REQUIRED_MISSING', () => {
    const globals = new Map([
      ['title', gf({ name: 'title', required: true })],
    ]);
    const claims = new Map([
      ['note', [claim({ schema_name: 'note', field: 'title' })]],
    ]);

    const result = validateProposedState(
      {},
      ['note'],
      claims,
      globals,
    );

    expect(result.valid).toBe(false);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].code).toBe('REQUIRED_MISSING');
  });

  // ── Date token resolution ───────────────────────────────────────────

  it('date token default — $ctime resolved from fileCtx.createdAtMs', () => {
    const fileCtx: FileContext = {
      mtimeMs: new Date('2025-01-01T12:00:00').getTime(),
      createdAtMs: new Date('2024-06-15T09:00:00').getTime(),
    };
    const globals = new Map([
      ['date', gf({ name: 'date', field_type: 'reference', required: true, default_value: '$ctime:YYYY-MM-DD' })],
    ]);
    const claims = new Map([
      ['note', [claim({ schema_name: 'note', field: 'date' })]],
    ]);

    const result = validateProposedState(
      {},
      ['note'],
      claims,
      globals,
      fileCtx,
    );

    expect(result.valid).toBe(true);
    expect(result.coerced_state.date.value).toBe('2024-06-15');
    expect(result.coerced_state.date.source).toBe('defaulted');
  });

  it('date token default — $mtime resolved from fileCtx', () => {
    const fileCtx: FileContext = {
      mtimeMs: new Date('2025-01-01T12:00:00').getTime(),
    };
    const globals = new Map([
      ['updated', gf({ name: 'updated', required: true, default_value: '$mtime:YYYY-MM-DD' })],
    ]);
    const claims = new Map([
      ['note', [claim({ schema_name: 'note', field: 'updated' })]],
    ]);

    const result = validateProposedState(
      {},
      ['note'],
      claims,
      globals,
      fileCtx,
    );

    expect(result.valid).toBe(true);
    expect(result.coerced_state.updated.value).toBe('2025-01-01');
    expect(result.coerced_state.updated.source).toBe('defaulted');
  });

  it('date token default — existing value not overwritten', () => {
    const fileCtx: FileContext = {
      mtimeMs: new Date('2025-01-01T12:00:00').getTime(),
    };
    const globals = new Map([
      ['date', gf({ name: 'date', field_type: 'reference', default_value: '$mtime:YYYY-MM-DD' })],
    ]);
    const claims = new Map([
      ['note', [claim({ schema_name: 'note', field: 'date' })]],
    ]);

    const result = validateProposedState(
      { date: '2023-01-01' },
      ['note'],
      claims,
      globals,
      fileCtx,
    );

    expect(result.coerced_state.date.value).toBe('2023-01-01');
    expect(result.coerced_state.date.source).toBe('provided');
  });

  it('date token default — required + token resolves without error', () => {
    const fileCtx: FileContext = {
      mtimeMs: new Date('2025-01-01T12:00:00').getTime(),
    };
    const globals = new Map([
      ['date', gf({ name: 'date', field_type: 'reference', required: true, default_value: '$mtime:YYYY-MM-DD' })],
    ]);
    const claims = new Map([
      ['note', [claim({ schema_name: 'note', field: 'date' })]],
    ]);

    const result = validateProposedState(
      {},
      ['note'],
      claims,
      globals,
      fileCtx,
    );

    expect(result.valid).toBe(true);
    expect(result.coerced_state.date.value).toBe('2025-01-01');
    expect(result.coerced_state.date.source).toBe('defaulted');
  });

  it('date token default — no fileCtx falls back to $now', () => {
    const globals = new Map([
      ['date', gf({ name: 'date', required: true, default_value: '$mtime:YYYY-MM-DD' })],
    ]);
    const claims = new Map([
      ['note', [claim({ schema_name: 'note', field: 'date' })]],
    ]);

    const result = validateProposedState(
      {},
      ['note'],
      claims,
      globals,
    );

    const today = new Date();
    const expected = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    expect(result.coerced_state.date.value).toBe(expected);
  });

  it('date token in provided value — $now resolved on reference field', () => {
    const globals = new Map([
      ['date', gf({ name: 'date', field_type: 'reference', required: true, default_value: '$now:YYYY-MM-DD' })],
    ]);
    const claims = new Map([
      ['note', [claim({ schema_name: 'note', field: 'date' })]],
    ]);

    const result = validateProposedState(
      { date: '$now:YYYY-MM-DD' },
      ['note'],
      claims,
      globals,
    );

    const today = new Date();
    const expected = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    expect(result.valid).toBe(true);
    expect(result.coerced_state.date.value).toBe(expected);
    expect(result.coerced_state.date.source).toBe('provided');
    expect(result.coerced_state.date.changed).toBe(true);
    expect(result.coerced_state.date.original).toBe('$now:YYYY-MM-DD');
    expect(result.coerced_state.date.coercion_code).toBe('DATE_TOKEN_RESOLVED');
  });

  it('date token in provided value — $mtime resolved from fileCtx on date field', () => {
    const fileCtx: FileContext = {
      mtimeMs: new Date('2025-01-01T12:00:00').getTime(),
    };
    const globals = new Map([
      ['scheduled', gf({ name: 'scheduled', field_type: 'date' })],
    ]);
    const claims = new Map([
      ['note', [claim({ schema_name: 'note', field: 'scheduled' })]],
    ]);

    const result = validateProposedState(
      { scheduled: '$mtime:YYYY-MM-DD' },
      ['note'],
      claims,
      globals,
      fileCtx,
    );

    expect(result.valid).toBe(true);
    expect(result.coerced_state.scheduled.value).toBe('2025-01-01');
    expect(result.coerced_state.scheduled.changed).toBe(true);
    expect(result.coerced_state.scheduled.original).toBe('$mtime:YYYY-MM-DD');
    expect(result.coerced_state.scheduled.coercion_code).toBe('DATE_TOKEN_RESOLVED');
  });

  it('non-token $-prefixed provided value stays literal', () => {
    const globals = new Map([
      ['note_field', gf({ name: 'note_field' })],
    ]);
    const claims = new Map([
      ['note', [claim({ schema_name: 'note', field: 'note_field' })]],
    ]);

    const result = validateProposedState(
      { note_field: '$nowhere:YYYY-MM-DD' },
      ['note'],
      claims,
      globals,
    );

    expect(result.coerced_state.note_field.value).toBe('$nowhere:YYYY-MM-DD');
    expect(result.coerced_state.note_field.changed).toBe(false);
  });

  // ── Structured error detail tests ────────────────────────────────────

  it('ENUM_MISMATCH — details include provided, allowed_values, and closest_match', () => {
    const globals = new Map([
      ['priority', gf({ name: 'priority', field_type: 'enum', enum_values: ['low', 'normal', 'high', 'critical'] })],
    ]);
    const claims = new Map([
      ['task', [claim({ schema_name: 'task', field: 'priority' })]],
    ]);

    const result = validateProposedState(
      { priority: 'normall' },
      ['task'],
      claims,
      globals,
    );

    expect(result.valid).toBe(false);
    const issue = result.issues.find(i => i.code === 'ENUM_MISMATCH')!;
    const details = issue.details as EnumMismatchDetails;
    expect(details.provided).toBe('normall');
    expect(details.allowed_values).toEqual(['low', 'normal', 'high', 'critical']);
    expect(details.closest_match).toBe('normal');
  });

  it('ENUM_MISMATCH on multi-type field — enriched details', () => {
    const globals = new Map([
      ['status', gf({ name: 'status', field_type: 'enum', enum_values: ['open', 'closed'], overrides_allowed: { required: true, default_value: true, enum_values: true } })],
    ]);
    const claims = new Map([
      ['task', [claim({ schema_name: 'task', field: 'status', required_override: true })]],
      ['project', [claim({ schema_name: 'project', field: 'status', required_override: false })]],
    ]);

    const result = validateProposedState(
      { status: 'opn' },
      ['task', 'project'],
      claims,
      globals,
    );

    const enumIssue = result.issues.find(i => i.code === 'ENUM_MISMATCH')!;
    const details = enumIssue.details as EnumMismatchDetails;
    expect(details.provided).toBe('opn');
    expect(details.allowed_values).toEqual(['open', 'closed']);
    expect(details.closest_match).toBe('open');
  });

  it('REQUIRED_MISSING — details include field_type and allowed_values for enum field', () => {
    const globals = new Map([
      ['status', gf({ name: 'status', field_type: 'enum', enum_values: ['open', 'in-progress', 'done'], required: true })],
    ]);
    const claims = new Map([
      ['task', [claim({ schema_name: 'task', field: 'status' })]],
    ]);

    const result = validateProposedState(
      {},
      ['task'],
      claims,
      globals,
    );

    const issue = result.issues.find(i => i.code === 'REQUIRED_MISSING')!;
    const details = issue.details as RequiredMissingDetails;
    expect(details.field_type).toBe('enum');
    expect(details.allowed_values).toEqual(['open', 'in-progress', 'done']);
    expect(details.default_value).toBeUndefined();
  });

  it('REQUIRED_MISSING — details include default_value when available', () => {
    const globals = new Map([
      ['status', gf({ name: 'status', field_type: 'enum', enum_values: ['open', 'done'], required: true, default_value: 'open' })],
    ]);
    const claims = new Map([
      ['task', [claim({ schema_name: 'task', field: 'status' })]],
    ]);

    const result = validateProposedState(
      {},
      ['task'],
      claims,
      globals,
      { skipDefaults: true },
    );

    const issue = result.issues.find(i => i.code === 'REQUIRED_MISSING')!;
    const details = issue.details as RequiredMissingDetails;
    expect(details.field_type).toBe('enum');
    expect(details.default_value).toBe('open');
  });

  it('REQUIRED_MISSING — details include reference_target for reference field', () => {
    const globals = new Map([
      ['project', gf({ name: 'project', field_type: 'reference', reference_target: 'project', required: true })],
    ]);
    const claims = new Map([
      ['task', [claim({ schema_name: 'task', field: 'project' })]],
    ]);

    const result = validateProposedState(
      {},
      ['task'],
      claims,
      globals,
    );

    const issue = result.issues.find(i => i.code === 'REQUIRED_MISSING')!;
    const details = issue.details as RequiredMissingDetails;
    expect(details.field_type).toBe('reference');
    expect(details.reference_target).toBe('project');
  });

  it('REQUIRED_MISSING on null — details include field_type for boolean field', () => {
    const globals = new Map([
      ['active', gf({ name: 'active', field_type: 'boolean', required: true })],
    ]);
    const claims = new Map([
      ['task', [claim({ schema_name: 'task', field: 'active' })]],
    ]);

    const result = validateProposedState(
      { active: null },
      ['task'],
      claims,
      globals,
    );

    const issue = result.issues.find(i => i.code === 'REQUIRED_MISSING')!;
    const details = issue.details as RequiredMissingDetails;
    expect(details.field_type).toBe('boolean');
  });

  it('TYPE_MISMATCH — details include expected_type, provided_type, coercion_failed_reason', () => {
    const globals = new Map([
      ['priority', gf({ name: 'priority', field_type: 'number' })],
    ]);
    const claims = new Map([
      ['task', [claim({ schema_name: 'task', field: 'priority' })]],
    ]);

    const result = validateProposedState(
      { priority: 'not-a-number' },
      ['task'],
      claims,
      globals,
    );

    expect(result.valid).toBe(false);
    const issue = result.issues.find(i => i.code === 'TYPE_MISMATCH')!;
    const details = issue.details as TypeMismatchDetails;
    expect(details.expected_type).toBe('number');
    expect(details.provided_type).toBe('string');
    expect(details.coercion_failed_reason).toContain('Cannot convert');
  });

  it('TYPE_MISMATCH on boolean field — correct types in details', () => {
    const globals = new Map([
      ['active', gf({ name: 'active', field_type: 'boolean' })],
    ]);
    const claims = new Map([
      ['task', [claim({ schema_name: 'task', field: 'active' })]],
    ]);

    const result = validateProposedState(
      { active: 'maybe' },
      ['task'],
      claims,
      globals,
    );

    const issue = result.issues.find(i => i.code === 'TYPE_MISMATCH')!;
    const details = issue.details as TypeMismatchDetails;
    expect(details.expected_type).toBe('boolean');
    expect(details.provided_type).toBe('string');
  });
});

// ── Choices on a note of several types ───────────────────────────────────

describe('a list of choices whose types each list their own', () => {
  it('is accepted exactly when the choices can stand together by the shared rule the Obsidian plugin offers them by (#869)', () => {
    const perType = [['a', 'b', 'shared'], ['c', 'shared']];
    const claims = new Map(perType.map((enum_values_override, i) => [`t${i}`, [claim({ schema_name: `t${i}`, field: 'context', enum_values_override })]]));
    const fields = new Map([['context', gf({ name: 'context', field_type: 'list', list_item_type: 'enum', enum_values: ['a'], overrides_allowed: { enum_values: true } })]]);
    const all = ['a', 'b', 'c', 'shared', 'x'];
    for (let picked = 1; picked < 2 ** all.length; picked++) {
      const choices = all.filter((_, i) => picked & (1 << i));
      const accepted = validateProposedState({ context: choices }, ['t0', 't1'], claims, fields).valid;
      expect([choices, accepted]).toEqual([choices, choicesStandTogether(choices, perType)]);
    }
  });
});
