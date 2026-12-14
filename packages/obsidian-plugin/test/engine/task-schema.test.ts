import { describe, expect, it, vi } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  TaskSchemaIndex, readTaskSchema, storedTaskSchema, taskSchemaFrom, type TaskSchema,
} from '../../src/engine/task-schema.js';
import { DESCRIBE_TASK, TASK_SCHEMA } from '../tasks/fixtures.js';

const envelope = (body: unknown): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(body) }] }) as CallToolResult;
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('taskSchemaFrom: the task kind as describe-schema answers it (#814)', () => {
  it('reads the folder, the template and each field in order, with what it takes and its default', () => {
    expect(taskSchemaFrom('task', DESCRIBE_TASK)).toEqual(TASK_SCHEMA);
  });

  it('reads an empty folder or template as none, and leaves out a field of a type it does not know', () => {
    const schema = taskSchemaFrom('todo', {
      default_directory: '', filename_template: '{{date}} {{title}}',
      fields: [{ name: 'state', type: 'enum', enum_values: ['a', 7] }, { name: 'shape', type: 'geometry' }, { type: 'string' }, 'nonsense'],
    });
    expect(schema).toMatchObject({ type: 'todo', directory: null, filenameTemplate: '{{date}} {{title}}' });
    expect(schema.fields.map(f => f.name)).toEqual(['state']);
    expect(schema.fields[0]).toMatchObject({ enumValues: ['a'], required: false, defaultValue: null });
  });

  it('refuses a payload that is no schema', () => {
    expect(() => taskSchemaFrom('task', { name: 'task' })).toThrow(/did not describe/);
    expect(() => taskSchemaFrom('task', null)).toThrow();
  });
});

describe('readTaskSchema', () => {
  it('asks describe-schema for the kind', async () => {
    const call = vi.fn(async () => envelope({ ok: true, data: DESCRIBE_TASK }));
    expect(await readTaskSchema(call, 'task')).toEqual(TASK_SCHEMA);
    expect(call).toHaveBeenCalledWith({ name: 'describe-schema', arguments: { name: 'task' } });
  });

  it('is null when Engine has no schema of that name, and fails on any other refusal', async () => {
    expect(await readTaskSchema(async () => envelope({ ok: false, error: { code: 'NOT_FOUND', message: "Schema 'task' not found" } }), 'task')).toBeNull();
    await expect(readTaskSchema(async () => envelope({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'boom' } }), 'task')).rejects.toThrow('boom');
  });
});

describe('storedTaskSchema: the copy kept across restarts', () => {
  it('round-trips through JSON', () => {
    expect(storedTaskSchema(JSON.parse(JSON.stringify(TASK_SCHEMA)))).toEqual(TASK_SCHEMA);
  });

  it('is null for anything that is not a schema', () => {
    for (const bad of [null, 'task', {}, { type: 'task' }, { type: '', fields: [] }, { type: 'task', fields: [{ name: 'x', type: 'geometry' }] }, { type: 'task', fields: ['x'] }])
      expect(storedTaskSchema(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe('TaskSchemaIndex: the schema, known without waiting', () => {
  const other: TaskSchema = { ...TASK_SCHEMA, type: 'todo' };

  it('has none until a read lands, then serves it without asking again inside ten minutes', async () => {
    let now = 0;
    const read = vi.fn(async () => TASK_SCHEMA);
    const index = new TaskSchemaIndex(read, () => 'task', () => now);
    const heard = vi.fn();
    index.subscribe(heard);
    expect(index.current()).toBeNull();
    index.refresh();
    await flush();
    expect(index.current()).toEqual(TASK_SCHEMA);
    expect(heard).toHaveBeenCalledTimes(1);
    index.refresh();
    now = 9 * 60_000;
    index.refresh();
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
    now = 10 * 60_000;
    index.refresh();
    await flush();
    expect(read).toHaveBeenCalledTimes(2);
    expect(heard).toHaveBeenCalledTimes(1);   // the same schema: nothing changed
  });

  it('serves a stored schema until a read lands, and ignores one offered after', async () => {
    const fresh: TaskSchema = { ...TASK_SCHEMA, directory: 'Work/Tasks' };
    const index = new TaskSchemaIndex(async () => fresh, () => 'task');
    index.seed(TASK_SCHEMA);
    expect(index.current()).toEqual(TASK_SCHEMA);
    await index.load();
    expect(index.current()).toEqual(fresh);
    index.seed(TASK_SCHEMA);
    expect(index.current()).toEqual(fresh);
  });

  it('keeps the last known schema when a read fails, and waits before asking again', async () => {
    let now = 0;
    const read = vi.fn<(type: string) => Promise<TaskSchema | null>>().mockRejectedValue(new Error('offline'));
    const index = new TaskSchemaIndex(read, () => 'task', () => now);
    index.seed(TASK_SCHEMA);
    expect(await index.load()).toEqual(TASK_SCHEMA);
    await index.load();
    expect(read).toHaveBeenCalledTimes(1);
    now = 10 * 60_000;
    await index.load();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('holds a schema only for the current task kind, and reads again when the kind changes', async () => {
    let type: string | null = 'task';
    const read = vi.fn(async (asked: string) => asked === 'task' ? TASK_SCHEMA : other);
    const index = new TaskSchemaIndex(read, () => type);
    await index.load();
    type = 'todo';
    expect(index.current()).toBeNull();           // read for another kind
    expect(await index.load()).toEqual(other);
    expect(read).toHaveBeenLastCalledWith('todo');
    type = null;
    expect(index.current()).toBeNull();
    await index.load();
    expect(read).toHaveBeenCalledTimes(2);        // no kind: nothing to read
  });

  it('reads the new kind after a read for the old one that was still on its way', async () => {
    let type = 'task';
    const answers: Array<(schema: TaskSchema) => void> = [];
    const read = vi.fn((_asked: string) => new Promise<TaskSchema>(resolve => { answers.push(resolve); }));
    const index = new TaskSchemaIndex(read, () => type);
    const first = index.load();
    type = 'todo';
    const second = index.load();
    answers[0]!(TASK_SCHEMA);
    await flush();
    answers[1]!(other);
    await Promise.all([first, second]);
    expect(read.mock.calls.map(([asked]) => asked)).toEqual(['task', 'todo']);
    expect(index.current()).toEqual(other);
  });

  it('has none for a kind Engine has no schema for, and forgets everything on reset', async () => {
    const read = vi.fn<(type: string) => Promise<TaskSchema | null>>().mockResolvedValueOnce(TASK_SCHEMA).mockResolvedValue(null);
    let now = 0;
    const index = new TaskSchemaIndex(read, () => 'task', () => now);
    await index.load();
    now = 10 * 60_000;
    expect(await index.load()).toBeNull();
    index.seed(TASK_SCHEMA);
    expect(index.current()).toBeNull();           // a read has landed: a stored copy is older
    index.reset();
    index.seed(TASK_SCHEMA);
    expect(index.current()).toEqual(TASK_SCHEMA);
  });

  it('drops a read that was on its way when the connection changed', async () => {
    let answer!: (schema: TaskSchema) => void;
    const read = vi.fn<(type: string) => Promise<TaskSchema | null>>()
      .mockImplementationOnce(() => new Promise<TaskSchema>(resolve => { answer = resolve; }))
      .mockResolvedValue(other);
    const index = new TaskSchemaIndex(read, () => 'task');
    index.refresh();
    index.reset();
    answer(TASK_SCHEMA);
    await flush();
    expect(index.current()).toBeNull();
  });
});
