// Undo / redo as a stack of snapshots (maps are small: a few hundred boxes).

export class History<T> {
  private past: T[] = [];
  private future: T[] = [];

  constructor(
    private readonly clone: (t: T) => T = (t) => structuredClone(t),
    private readonly limit = 200,
  ) {}

  /** Record the state *before* a change. Clears the redo stack. */
  push(before: T): void {
    this.past.push(this.clone(before));
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }

  /** Undo: give the state to restore (or null), saving `current` for redo. */
  undo(current: T): T | null {
    const prev = this.past.pop();
    if (prev === undefined) return null;
    this.future.push(this.clone(current));
    return prev;
  }

  redo(current: T): T | null {
    const next = this.future.pop();
    if (next === undefined) return null;
    this.past.push(this.clone(current));
    return next;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }

  clear(): void {
    this.past = [];
    this.future = [];
  }
}
