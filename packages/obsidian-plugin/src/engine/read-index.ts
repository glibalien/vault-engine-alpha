/** How long a read is reused, as for the project type (project-wikis.ts). */
const TTL_MS = 10 * 60_000;

/**
 * Something read from Engine, known without waiting: a reading-view post-processor, a menu or a
 * view's presets can't wait for Engine. Read in the background when stale and served as last
 * known; until a read succeeds, the value it starts with. A failed read keeps the last known value
 * and waits out the same interval. Listeners hear when a read changes it.
 */
export class ReadIndex<T> {
  private value: T;
  /** A read has succeeded: a stored copy is no longer taken (seed). */
  private landed = false;
  /** A stored copy was put in place (seed) and no read has replaced it. */
  private seeded = false;
  private readAt = -Infinity;
  private loading: Promise<void> | null = null;
  private generation = 0;
  private readonly listeners = new Set<() => void>();

  /** `initial` is the value served until the first read lands. */
  constructor(
    private readonly read: () => Promise<T>,
    initial: T,
    private readonly now: () => number = Date.now,
  ) {
    this.value = initial;
  }

  /** The last known value. Pure, so a view can read it during render. */
  readonly current = (): T => this.value;

  /** Start a background read if the value is stale. */
  refresh(): void {
    void this.load();
  }

  /** The value, read first when stale. Never rejects: on failure, the last known one. */
  async load(): Promise<T> {
    if (this.now() - this.readAt >= TTL_MS) {
      this.loading ??= this.fetch();
      await this.loading;
    }
    return this.value;
  }

  /**
   * Use a stored value (the plugin's last read, kept across restarts) until a read lands, so the
   * vault's own names are known at once and when Engine can't be reached. Ignored once a read has
   * landed: that is newer.
   */
  seed(value: T): void {
    if (this.landed) return;
    this.seeded = true;
    this.set(value);
  }

  /** Whether the value was read from the current Engine connection (not a default or a stored copy). */
  isRead(): boolean { return this.landed; }

  /** Whether the value is this Engine's: read from it, or the copy kept from an earlier read. False
   *  while it is still the default, and after the connection changed until the new Engine answers. */
  isFromEngine(): boolean { return this.landed || this.seeded; }

  /** Called whenever the value changes. Returns the unsubscribe. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /** The Engine connection changed: the next refresh reads again, and a read still in flight from
   *  the old connection is dropped. Until a new read lands, the last known value stays. */
  forget(): void {
    this.generation++;
    this.landed = false;
    this.seeded = false;
    this.readAt = -Infinity;
    this.loading = null;
  }

  /** Forget, and read again now. */
  reset(): void {
    this.forget();
    this.refresh();
  }

  private async fetch(): Promise<void> {
    const generation = this.generation;
    try {
      const value = await this.read();
      if (generation === this.generation) { this.landed = true; this.set(value); }
    } catch { /* Keep the last known value. */ } finally {
      // Success and failure both wait out the TTL: no hammering an unreachable Engine.
      if (generation === this.generation) { this.readAt = this.now(); this.loading = null; }
    }
  }

  private set(value: T): void {
    if (JSON.stringify(value) === JSON.stringify(this.value)) return;
    this.value = value;
    for (const listener of [...this.listeners]) listener();
  }
}
