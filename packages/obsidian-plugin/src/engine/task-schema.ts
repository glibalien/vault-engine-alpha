import { connectEngine } from './transport.js';
import type { VaultPluginSettings } from '../settings.js';
import { readTaskSchema, type TaskSchema } from './task-schema-shape.js';

// What a task kind's schema is and how it is read from a describe-schema answer is in
// task-schema-shape.ts, which opens no connection, so it can be used where Obsidian is not
// (the root parity test for #842). This file adds the connection and the last-known copy.
export * from './task-schema-shape.js';

/** Read the schema over a short-lived connection. */
export async function readTaskSchemaOver(settings: Pick<VaultPluginSettings, 'engineUrl' | 'token'>, type: string): Promise<TaskSchema | null> {
  const conn = await connectEngine(settings.engineUrl, settings.token);
  try { return await readTaskSchema(conn.call, type); } finally { await conn.close().catch(() => {}); }
}

/** How long a read is reused, as for the vault map. */
const TTL_MS = 10 * 60_000;

/**
 * The task kind's schema, known without waiting, like the vault map (VaultMapIndex): served as
 * last known, read in the background when stale or when the vault map names another task kind,
 * and kept when a read fails. It holds a schema only for the current task kind: with the kind
 * none, or another kind than the one it was read for, there is no schema.
 */
export class TaskSchemaIndex {
  private schema: TaskSchema | null = null;
  /** A read has succeeded (it may have found no schema): a stored copy is no longer taken. */
  private landed = false;
  /** The kind last asked for, and when: a read is repeated for another kind, or after the TTL. */
  private triedFor: string | null = null;
  private triedAt = -Infinity;
  private loading: Promise<void> | null = null;
  private generation = 0;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly read: (type: string) => Promise<TaskSchema | null>,
    private readonly taskType: () => string | null,
    private readonly now: () => number = Date.now,
  ) {}

  /** The schema of the vault map's task kind, as last known; null when unknown or there is none. */
  readonly current = (): TaskSchema | null => {
    const type = this.taskType();
    return type !== null && this.schema?.type === type ? this.schema : null;
  };

  /** Start a background read when the schema is stale or was read for another task kind. */
  refresh(): void {
    void this.load();
  }

  /** The schema, read first when stale. Never rejects: on failure, the last known. */
  async load(): Promise<TaskSchema | null> {
    // Twice at most: a read in flight for a kind the vault map has since replaced is waited out,
    // then the new kind is read.
    for (let pass = 0; pass < 2; pass++) {
      const type = this.taskType();
      if (type === null || (this.triedFor === type && this.now() - this.triedAt < TTL_MS)) break;
      this.loading ??= this.fetch(type);
      await this.loading;
    }
    return this.current();
  }

  /** Use a stored schema until a read lands. Ignored once one has. */
  seed(schema: TaskSchema | null): void {
    if (schema === null || this.landed) return;
    this.set(schema);
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /** The Engine connection changed: what is known came from the old Engine. */
  reset(): void {
    this.generation++;
    this.landed = false;
    this.triedFor = null;
    this.triedAt = -Infinity;
    this.loading = null;
    this.set(null);
  }

  private async fetch(type: string): Promise<void> {
    const generation = this.generation;
    try {
      const schema = await this.read(type);
      if (generation !== this.generation) return;
      this.landed = true;
      // A kind Engine has no schema for clears a schema held for that kind, and no other.
      if (schema !== null || this.schema?.type === type) this.set(schema);
    } catch { /* Keep the last known schema. */ } finally {
      // Success and failure both wait out the TTL for this kind: no hammering an unreachable Engine.
      if (generation === this.generation) { this.triedFor = type; this.triedAt = this.now(); this.loading = null; }
    }
  }

  private set(schema: TaskSchema | null): void {
    if (JSON.stringify(schema) === JSON.stringify(this.schema)) return;
    this.schema = schema;
    for (const listener of [...this.listeners]) listener();
  }
}
