// Map designer state: the document, its built map, selection, undo history
// and view settings. UI modules call `change()` to edit and listen with `on()`.

import type { BoxKind, PickupKind } from '../sim/map.ts';
import { buildMap, entKey, ENT_TYPES, findEnt, listOf, parseKey, type AnyEnt, type Built, type EditorDoc, type EntKey, type EntType, type GenRef } from './doc.ts';
import { History } from './history.ts';
import type { PlaytestResult } from './playtest.ts';
import type { Issue, NavSummary } from './validate.ts';

export type Tool = 'select' | 'box' | 'spawn' | 'pickup' | 'pad' | 'lamp' | 'gate';

export interface Layers {
  /** Height filter: only entities at this level are drawn solid and pickable. */
  lo: number;
  hi: number;
  show: Record<EntType, boolean>;
  nav: boolean;
  heat: boolean;
  arcs: boolean;
  labels: boolean;
}

export type Event = 'doc' | 'select' | 'view' | 'results';

export class EditorState {
  doc: EditorDoc;
  built: Built;
  selection = new Set<EntKey>();
  readonly history = new History<EditorDoc>();
  tool: Tool = 'select';
  snapStep = 1;
  newKind: BoxKind = 'crate';
  newTeam = -1;
  newPickup: PickupKind = 'health';
  /**
   * Attack/defend: the stage being worked on (uid; 0 = all). Spawns of other
   * stages fade on the plan, and new spawns join it (with "all": every stage).
   */
  stageView = 0;
  layers: Layers = {
    lo: -2,
    hi: 40,
    show: { box: true, spawn: true, pickup: true, pad: true, lamp: true, gate: true, stage: true },
    nav: false,
    heat: true,
    arcs: true,
    labels: true,
  };
  /** Id this doc was last saved under (null: never saved). */
  savedId: string | null = null;
  dirty = false;
  issues: Issue[] = [];
  nav: NavSummary | null = null;
  /** Generation counter of the doc the validation / test results belong to. */
  resultsGen = -1;
  test: PlaytestResult | null = null;
  /** Bumped on every doc change. */
  gen = 0;
  private listeners = new Map<Event, Set<() => void>>();
  /** Snapshot taken at the start of a drag (pushed to history on the first real change). */
  private dragBefore: EditorDoc | null = null;
  private dragMoved = false;

  constructor(doc: EditorDoc) {
    this.doc = doc;
    this.built = buildMap(doc);
  }

  on(ev: Event, fn: () => void): void {
    let s = this.listeners.get(ev);
    if (!s) this.listeners.set(ev, (s = new Set()));
    s.add(fn);
  }

  emit(ev: Event): void {
    for (const fn of this.listeners.get(ev) ?? []) fn();
  }

  /** Replace the whole document (load / new / undo). */
  setDoc(doc: EditorDoc, keepHistory = false): void {
    this.doc = doc;
    if (!keepHistory) this.history.clear();
    for (const k of [...this.selection]) if (!findEnt(doc, k)) this.selection.delete(k);
    this.rebuild();
    this.emit('select');
  }

  private rebuild(): void {
    if (this.stageView && !this.doc.stages.some((s) => s.uid === this.stageView)) this.stageView = 0;
    this.built = buildMap(this.doc);
    this.gen++;
    this.emit('doc');
  }

  /** One undoable edit. */
  change(fn: (d: EditorDoc) => void): void {
    this.history.push(this.doc);
    fn(this.doc);
    this.dirty = true;
    this.rebuild();
  }

  /** Continuous edits (drags): one undo step for the whole gesture. */
  beginGesture(): void {
    this.dragBefore = structuredClone(this.doc);
    this.dragMoved = false;
  }
  gesture(fn: (d: EditorDoc) => void): void {
    if (!this.dragMoved && this.dragBefore) {
      this.history.push(this.dragBefore);
      this.dragMoved = true;
    }
    fn(this.doc);
    this.dirty = true;
    this.rebuild();
  }
  endGesture(): void {
    this.dragBefore = null;
  }

  undo(): void {
    const prev = this.history.undo(this.doc);
    if (prev) {
      this.doc = prev;
      this.dirty = true;
      for (const k of [...this.selection]) if (!findEnt(prev, k)) this.selection.delete(k);
      this.rebuild();
      this.emit('select');
    }
  }

  redo(): void {
    const next = this.history.redo(this.doc);
    if (next) {
      this.doc = next;
      this.dirty = true;
      for (const k of [...this.selection]) if (!findEnt(next, k)) this.selection.delete(k);
      this.rebuild();
      this.emit('select');
    }
  }

  select(keys: Iterable<EntKey>, add = false): void {
    if (!add) this.selection.clear();
    for (const k of keys) this.selection.add(k);
    this.emit('select');
  }

  toggle(key: EntKey): void {
    if (this.selection.has(key)) this.selection.delete(key);
    else this.selection.add(key);
    this.emit('select');
  }

  selected(): { key: EntKey; type: EntType; ent: AnyEnt }[] {
    const out: { key: EntKey; type: EntType; ent: AnyEnt }[] = [];
    for (const key of this.selection) {
      const ent = findEnt(this.doc, key);
      if (ent) out.push({ key, type: parseKey(key).type, ent });
    }
    return out;
  }

  /** Every source entity key (for select all). */
  allKeys(): EntKey[] {
    const out: EntKey[] = [];
    for (const t of ENT_TYPES) for (const e of listOf(this.doc, t)) out.push(entKey(t, e.uid));
    return out;
  }

  /** Is a y range at the current layer? (tops in range, or spanning it) */
  inLayer(lo: number, hi: number): boolean {
    const L = this.layers;
    return (hi >= L.lo && hi <= L.hi) || (lo <= L.lo && hi >= L.hi);
  }

  refKey(r: GenRef): EntKey {
    return entKey(r.type, r.uid);
  }

  /** Are the validation / test results for the current doc? */
  get resultsStale(): boolean {
    return this.resultsGen !== this.gen;
  }
}
