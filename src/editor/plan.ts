// The top-down plan: the main editing surface. Screen x = world x, screen y =
// world z (a true top view, looking down -y). Height shows as fill colour and
// labels; mirrored (generated) entities are drawn faded and select their source.

import { OBJECTIVES } from '../sim/assault.ts';
import type { GameMap, PickupKind } from '../sim/map.ts';
import type { Box, V3 } from '../sim/math.ts';
import { Collider } from '../sim/physics.ts';
import { entBounds, entKey, findEnt, isGhost, KIND_HEIGHTS, PICKUP_RESPAWN, stageBox, translate, type EBox, type EntKey, type EntType, type EPad, type ESpawn, type GenRef } from './doc.ts';
import { fmt, heightColor, padFlight, snap, type Flight } from './geom.ts';
import type { EditorState } from './state.ts';
import { wrapAngle, type Flip } from './symmetry.ts';

const TEAM_CSS = ['#4f8cff', '#ff5a5a'];
const GATE_CSS = '#b070ff';
const OBJ_CSS = '#ffd27a';
const SRC: Flip = { x: false, z: false };
const PICKUP_CSS: Record<PickupKind, [string, string]> = {
  health: ['#5fd47a', 'H'],
  armour: ['#ffb347', 'A'],
  plating: ['#c9c2b0', 'P'],
  shield: ['#57d0ff', 'S'],
  hydra: ['#ff7a3d', 'R'],
  ammo: ['#d8c24a', 'M'],
  rail: ['#b98cff', 'L'],
  mortar: ['#7fe0c0', 'O'],
  shard: ['#ff9a9a', 'G'],
  overload: ['#f5f5f5', 'V'],
  haze: ['#9aa3b5', 'Z'],
  mine: ['#ff5a5a', 'T'],
};

interface Hit {
  key: EntKey;
  ref: GenRef;
}

type Handle = { kind: 'edge'; xs: -1 | 0 | 1; zs: -1 | 0 | 1 } | { kind: 'yaw' } | { kind: 'launch' };

type Drag =
  | { kind: 'pan'; sx: number; sy: number; cx: number; cz: number }
  | { kind: 'move'; start: { x: number; z: number }; ref: { x: number; z: number }; flip: Flip; applied: { x: number; z: number } }
  | { kind: 'handle'; key: EntKey; handle: Handle }
  | { kind: 'marquee'; sx: number; sy: number; ex: number; ey: number; add: boolean }
  | { kind: 'create'; type: 'box' | 'pad' | 'gate'; x0: number; z0: number; x1: number; z1: number };

/** How long (s) the launch handle projects the pad's horizontal launch speed. */
const LAUNCH_HANDLE_T = 0.5;

export class PlanView {
  readonly ctx: CanvasRenderingContext2D;
  scale = 6;
  cx = 0;
  cz = 0;
  cursor: { x: number; z: number } | null = null;
  private drag: Drag | null = null;
  private pulse: { p: V3; t0: number } | null = null;
  private queued = false;
  private w = 1;
  private h = 1;
  private dpr = 1;
  private flights = new Map<number, Flight>();
  private flightsGen = -1;
  private spaceDown = false;
  /** Called on double-click: look at this spot in the 3D preview. */
  onLook: ((p: V3) => void) | null = null;
  onCursor: (() => void) | null = null;

  constructor(
    readonly canvas: HTMLCanvasElement,
    readonly st: EditorState,
  ) {
    this.ctx = canvas.getContext('2d')!;
    for (const ev of ['doc', 'select', 'view', 'results'] as const) st.on(ev, () => this.invalidate());
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('pointercancel', () => this.cancel());
    canvas.addEventListener('pointerleave', () => {
      this.cursor = null;
      this.onCursor?.();
      this.invalidate();
    });
    canvas.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    canvas.addEventListener('dblclick', (e) => {
      const w = this.toWorld(e.offsetX, e.offsetY);
      this.onLook?.({ x: w.x, y: this.groundAt(w.x, w.z), z: w.z });
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement)) {
        this.spaceDown = true;
        this.canvas.style.cursor = 'grab';
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.spaceDown = false;
        this.canvas.style.cursor = '';
      }
    });
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
  }

  // ------------------------------------------------------------ coordinates

  toScreen(x: number, z: number): [number, number] {
    return [(x - this.cx) * this.scale + this.w / 2, (z - this.cz) * this.scale + this.h / 2];
  }
  toWorld(sx: number, sy: number): { x: number; z: number } {
    return { x: (sx - this.w / 2) / this.scale + this.cx, z: (sy - this.h / 2) / this.scale + this.cz };
  }

  resize(): void {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = Math.max(1, r.width);
    this.h = Math.max(1, r.height);
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    this.invalidate();
  }

  /** Frame the whole map (or a box) in view. */
  fit(b?: Box): void {
    let bb = b;
    if (!bb) {
      const m = this.st.built.map;
      const min = { x: Infinity, y: 0, z: Infinity };
      const max = { x: -Infinity, y: 0, z: -Infinity };
      for (const x of m.boxes) {
        min.x = Math.min(min.x, x.min.x);
        min.z = Math.min(min.z, x.min.z);
        max.x = Math.max(max.x, x.max.x);
        max.z = Math.max(max.z, x.max.z);
      }
      bb = { min, max };
    }
    const wx = Math.max(4, bb.max.x - bb.min.x);
    const wz = Math.max(4, bb.max.z - bb.min.z);
    this.scale = Math.min(30, Math.max(1, Math.min((this.w - 40) / wx, (this.h - 40) / wz)));
    this.cx = (bb.min.x + bb.max.x) / 2;
    this.cz = (bb.min.z + bb.max.z) / 2;
    this.st.emit('view');
  }

  /** Centre on a spot and flash a ring there. */
  focus(p: V3, zoom = false): void {
    this.cx = p.x;
    this.cz = p.z;
    if (zoom) this.scale = Math.max(this.scale, 12);
    this.pulse = { p, t0: performance.now() };
    this.st.emit('view');
  }

  invalidate(): void {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.draw();
    });
  }

  /** Highest visible surface at (x, z) (0 if none). */
  groundAt(x: number, z: number, ignore?: Set<EntKey>): number {
    let top = -Infinity;
    const m = this.st.built.map;
    m.boxes.forEach((b, i) => {
      if (b.kind === 'wall' || ignore?.has(this.st.refKey(this.st.built.boxes[i]))) return;
      if (x >= b.min.x && x <= b.max.x && z >= b.min.z && z <= b.max.z && this.st.inLayer(b.min.y, b.max.y)) top = Math.max(top, b.max.y);
    });
    return top === -Infinity ? 0 : top;
  }

  // ------------------------------------------------------------ hit testing

  private pickRadius(): number {
    return Math.max(0.6, 9 / this.scale);
  }

  hitTest(sx: number, sy: number): Hit | null {
    const st = this.st;
    const w = this.toWorld(sx, sy);
    const m = st.built.map;
    const r = this.pickRadius();
    const near = (p: V3) => Math.hypot(p.x - w.x, p.z - w.z) <= r && st.inLayer(p.y, p.y);
    const asl = st.doc.mode === 'assault';
    if (asl && st.layers.show.stage) for (const sg of st.doc.stages) if (near(sg.pos)) return this.hit({ type: 'stage', uid: sg.uid, flip: SRC });
    if (st.layers.show.lamp) for (let i = m.lamps.length - 1; i >= 0; i--) if (near(m.lamps[i])) return this.hit(st.built.lamps[i]);
    if (st.layers.show.spawn)
      for (let t = 1; t >= 0; t--) for (let i = m.spawns[t].length - 1; i >= 0; i--) if (near(m.spawns[t][i].pos)) return this.hit(st.built.spawns[t][i]);
    if (st.layers.show.pickup) for (let i = m.pickups.length - 1; i >= 0; i--) if (near(m.pickups[i].pos)) return this.hit(st.built.pickups[i]);
    const inside = (b: Box) => w.x >= b.min.x && w.x <= b.max.x && w.z >= b.min.z && w.z <= b.max.z;
    if (st.layers.show.pad) for (let i = m.pads.length - 1; i >= 0; i--) if (inside(m.pads[i].zone) && st.inLayer(m.pads[i].zone.min.y, m.pads[i].zone.max.y)) return this.hit(st.built.pads[i]);
    if (asl && st.layers.show.gate)
      for (let i = st.doc.gates.length - 1; i >= 0; i--) {
        const g = st.doc.gates[i];
        if (inside(g) && st.inLayer(g.min.y, g.max.y)) return this.hit({ type: 'gate', uid: g.uid, flip: SRC });
      }
    if (!st.layers.show.box) return null;
    // Topmost box under the cursor; among equal tops, the smallest.
    let best = -1;
    for (let i = 0; i < m.boxes.length; i++) {
      const b = m.boxes[i];
      if (!inside(b) || !st.inLayer(b.min.y, b.max.y)) continue;
      if (best < 0) {
        best = i;
        continue;
      }
      const o = m.boxes[best];
      const area = (x: Box) => (x.max.x - x.min.x) * (x.max.z - x.min.z);
      if (b.max.y > o.max.y + 1e-6 || (Math.abs(b.max.y - o.max.y) < 1e-6 && area(b) < area(o))) best = i;
    }
    return best >= 0 ? this.hit(st.built.boxes[best]) : null;
  }

  private hit(ref: GenRef): Hit {
    return { key: entKey(ref.type, ref.uid), ref };
  }

  /** Handles of the (single) selected source entity, in screen space. */
  private handles(): { key: EntKey; handle: Handle; sx: number; sy: number }[] {
    const sel = this.st.selected();
    if (sel.length !== 1) return [];
    const { key, type, ent } = sel[0];
    const out: { key: EntKey; handle: Handle; sx: number; sy: number }[] = [];
    if (type === 'box' || type === 'pad' || type === 'gate') {
      const b = entBounds(type, ent);
      for (const xs of [-1, 0, 1] as const)
        for (const zs of [-1, 0, 1] as const) {
          if (!xs && !zs) continue;
          const x = xs < 0 ? b.min.x : xs > 0 ? b.max.x : (b.min.x + b.max.x) / 2;
          const z = zs < 0 ? b.min.z : zs > 0 ? b.max.z : (b.min.z + b.max.z) / 2;
          const [sx, sy] = this.toScreen(x, z);
          out.push({ key, handle: { kind: 'edge', xs, zs }, sx, sy });
        }
    }
    if (type === 'spawn') {
      const s = ent as ESpawn;
      const L = Math.min(60, Math.max(12, 1.8 * this.scale)) / this.scale; // where the arrow tip is drawn
      const [sx, sy] = this.toScreen(s.pos.x - Math.sin(s.yaw) * L, s.pos.z - Math.cos(s.yaw) * L);
      out.push({ key, handle: { kind: 'yaw' }, sx, sy });
    }
    if (type === 'pad') {
      const p = ent as EPad;
      const c = { x: (p.zone.min.x + p.zone.max.x) / 2, z: (p.zone.min.z + p.zone.max.z) / 2 };
      const [sx, sy] = this.toScreen(c.x + p.launch.x * LAUNCH_HANDLE_T, c.z + p.launch.z * LAUNCH_HANDLE_T);
      out.push({ key, handle: { kind: 'launch' }, sx, sy });
    }
    return out;
  }

  // ------------------------------------------------------------ input

  private down(e: PointerEvent): void {
    this.canvas.focus();
    this.canvas.setPointerCapture(e.pointerId);
    const st = this.st;
    const sx = e.offsetX;
    const sy = e.offsetY;
    if (e.button === 1 || e.button === 2 || this.spaceDown) {
      this.drag = { kind: 'pan', sx, sy, cx: this.cx, cz: this.cz };
      this.canvas.style.cursor = 'grabbing';
      return;
    }
    if (e.button !== 0) return;
    const w = this.toWorld(sx, sy);
    const step = e.altKey ? 0 : st.snapStep;
    if (st.tool === 'box' || st.tool === 'pad' || st.tool === 'gate') {
      const x = snap(w.x, step);
      const z = snap(w.z, step);
      this.drag = { kind: 'create', type: st.tool, x0: x, z0: z, x1: x, z1: z };
      return;
    }
    if (st.tool !== 'select') {
      this.place(st.tool, snap(w.x, step), snap(w.z, step));
      return;
    }
    for (const h of this.handles()) {
      if (Math.abs(h.sx - sx) <= 6 && Math.abs(h.sy - sy) <= 6) {
        st.beginGesture();
        this.drag = { kind: 'handle', key: h.key, handle: h.handle };
        return;
      }
    }
    const hit = this.hitTest(sx, sy);
    if (!hit) {
      this.drag = { kind: 'marquee', sx, sy, ex: sx, ey: sy, add: e.shiftKey || e.ctrlKey || e.metaKey };
      return;
    }
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      st.toggle(hit.key);
      if (!st.selection.has(hit.key)) return;
    } else if (!st.selection.has(hit.key)) st.select([hit.key]);
    // Drag to move the selection. Snap the grabbed entity's reference corner.
    const ent = findEnt(st.doc, hit.key)!;
    const b = entBounds(hit.ref.type, ent);
    st.beginGesture();
    this.drag = { kind: 'move', start: w, ref: { x: b.min.x, z: b.min.z }, flip: hit.ref.flip, applied: { x: 0, z: 0 } };
  }

  private move(e: PointerEvent): void {
    const sx = e.offsetX;
    const sy = e.offsetY;
    const w = this.toWorld(sx, sy);
    this.cursor = w;
    this.onCursor?.();
    const d = this.drag;
    const st = this.st;
    const step = e.altKey ? 0 : st.snapStep;
    if (!d) {
      if (st.tool === 'select') {
        const overHandle = this.handles().some((h) => Math.abs(h.sx - sx) <= 6 && Math.abs(h.sy - sy) <= 6);
        this.canvas.style.cursor = this.spaceDown ? 'grab' : overHandle ? 'crosshair' : this.hitTest(sx, sy) ? 'move' : '';
      } else this.canvas.style.cursor = 'crosshair';
      this.invalidate();
      return;
    }
    switch (d.kind) {
      case 'pan':
        this.cx = d.cx - (sx - d.sx) / this.scale;
        this.cz = d.cz - (sy - d.sy) / this.scale;
        st.emit('view');
        break;
      case 'marquee':
        d.ex = sx;
        d.ey = sy;
        this.invalidate();
        break;
      case 'create':
        d.x1 = snap(w.x, step);
        d.z1 = snap(w.z, step);
        this.invalidate();
        break;
      case 'move': {
        let dx = w.x - d.start.x;
        let dz = w.z - d.start.z;
        if (d.flip.x) dx = -dx;
        if (d.flip.z) dz = -dz;
        if (e.shiftKey) {
          // Constrain to one axis.
          if (Math.abs(dx) > Math.abs(dz)) dz = 0;
          else dx = 0;
        }
        // In source space: the reference corner of a flipped ghost is the other corner, but the grid is symmetric.
        const tx = snap(d.ref.x + dx, step) - d.ref.x;
        const tz = snap(d.ref.z + dz, step) - d.ref.z;
        const ix = tx - d.applied.x;
        const iz = tz - d.applied.z;
        if (Math.abs(ix) < 1e-9 && Math.abs(iz) < 1e-9) break;
        d.applied = { x: tx, z: tz };
        const sel = st.selected();
        st.gesture(() => {
          for (const s of sel) translate(s.type, s.ent, ix, 0, iz);
        });
        break;
      }
      case 'handle':
        this.dragHandle(d.key, d.handle, w, step, e.shiftKey);
        break;
    }
  }

  private dragHandle(key: EntKey, h: Handle, w: { x: number; z: number }, step: number, fine: boolean): void {
    const st = this.st;
    const ent = findEnt(st.doc, key);
    if (!ent) return;
    st.gesture((doc) => {
      const e = findEnt(doc, key)!;
      if (h.kind === 'edge') {
        const b = key.startsWith('pad:') ? (e as EPad).zone : (e as EBox);
        const MIN = 0.1;
        if (h.xs < 0) b.min.x = Math.min(snap(w.x, step), b.max.x - MIN);
        if (h.xs > 0) b.max.x = Math.max(snap(w.x, step), b.min.x + MIN);
        if (h.zs < 0) b.min.z = Math.min(snap(w.z, step), b.max.z - MIN);
        if (h.zs > 0) b.max.z = Math.max(snap(w.z, step), b.min.z + MIN);
      } else if (h.kind === 'yaw') {
        const s = e as ESpawn;
        // Look direction (-sin yaw, -cos yaw) points at the cursor.
        let yaw = Math.atan2(-(w.x - s.pos.x), -(w.z - s.pos.z));
        if (!fine) yaw = Math.round(yaw / (Math.PI / 12)) * (Math.PI / 12);
        s.yaw = wrapAngle(yaw);
      } else {
        const p = e as EPad;
        const c = { x: (p.zone.min.x + p.zone.max.x) / 2, z: (p.zone.min.z + p.zone.max.z) / 2 };
        const q = fine ? 0.1 : 0.5;
        p.launch.x = snap((w.x - c.x) / LAUNCH_HANDLE_T, q);
        p.launch.z = snap((w.z - c.z) / LAUNCH_HANDLE_T, q);
      }
    });
  }

  private up(e: PointerEvent): void {
    const d = this.drag;
    this.drag = null;
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    this.canvas.style.cursor = this.spaceDown ? 'grab' : '';
    const st = this.st;
    if (!d) return;
    if (d.kind === 'move' || d.kind === 'handle') st.endGesture();
    if (d.kind === 'marquee') {
      const a = this.toWorld(Math.min(d.sx, d.ex), Math.min(d.sy, d.ey));
      const b = this.toWorld(Math.max(d.sx, d.ex), Math.max(d.sy, d.ey));
      if (Math.abs(d.ex - d.sx) < 3 && Math.abs(d.ey - d.sy) < 3) {
        if (!d.add) st.select([]);
        return;
      }
      st.select(this.inRect(a, b), d.add);
    }
    if (d.kind === 'create') {
      let x0 = Math.min(d.x0, d.x1);
      let x1 = Math.max(d.x0, d.x1);
      let z0 = Math.min(d.z0, d.z1);
      let z1 = Math.max(d.z0, d.z1);
      const s = Math.max(st.snapStep, 0.5);
      if (x1 - x0 < 0.1) x1 = x0 + (d.type === 'pad' ? 2 : s * 2);
      if (z1 - z0 < 0.1) z1 = z0 + (d.type === 'pad' ? 2 : s * 2);
      if (d.type === 'pad' && x1 - x0 === 2 && z1 - z0 === 2 && d.x0 === d.x1) {
        // A click: centre the default pad on it.
        x0 -= 1;
        x1 -= 1;
        z0 -= 1;
        z1 -= 1;
      }
      this.createRect(d.type, x0, z0, x1, z1);
    }
  }

  private cancel(): void {
    if (this.drag?.kind === 'move' || this.drag?.kind === 'handle') this.st.endGesture();
    this.drag = null;
  }

  private wheel(e: WheelEvent): void {
    e.preventDefault();
    const before = this.toWorld(e.offsetX, e.offsetY);
    const k = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015));
    this.scale = Math.min(120, Math.max(0.8, this.scale * k));
    const after = this.toWorld(e.offsetX, e.offsetY);
    this.cx += before.x - after.x;
    this.cz += before.z - after.z;
    this.st.emit('view');
  }

  /** Source keys of everything visible whose footprint lies in the rect. */
  private inRect(a: { x: number; z: number }, b: { x: number; z: number }): EntKey[] {
    const st = this.st;
    const m = st.built.map;
    const keys = new Set<EntKey>();
    const inR = (bx: Box) => bx.min.x >= a.x && bx.max.x <= b.x && bx.min.z >= a.z && bx.max.z <= b.z;
    const pt = (p: V3) => ({ min: p, max: p });
    const take = (ref: GenRef, bx: Box) => {
      if (inR(bx) && st.inLayer(bx.min.y, bx.max.y)) keys.add(st.refKey(ref));
    };
    if (st.layers.show.box) m.boxes.forEach((x, i) => take(st.built.boxes[i], x));
    if (st.layers.show.pad) m.pads.forEach((x, i) => take(st.built.pads[i], x.zone));
    if (st.layers.show.pickup) m.pickups.forEach((x, i) => take(st.built.pickups[i], pt(x.pos)));
    if (st.layers.show.spawn) m.spawns.forEach((t, ti) => t.forEach((x, i) => take(st.built.spawns[ti][i], pt(x.pos))));
    if (st.layers.show.lamp) m.lamps.forEach((x, i) => take(st.built.lamps[i], pt(x)));
    if (st.doc.mode === 'assault') {
      if (st.layers.show.gate) for (const g of st.doc.gates) take({ type: 'gate', uid: g.uid, flip: SRC }, g);
      if (st.layers.show.stage) for (const sg of st.doc.stages) take({ type: 'stage', uid: sg.uid, flip: SRC }, pt(sg.pos));
    }
    return [...keys];
  }

  // ------------------------------------------------------------ creating

  private createRect(type: 'box' | 'pad' | 'gate', x0: number, z0: number, x1: number, z1: number): void {
    const st = this.st;
    const g = this.groundAt((x0 + x1) / 2, (z0 + z1) / 2);
    let key: EntKey = '';
    st.change((d) => {
      const uid = d.nextUid++;
      if (type === 'box') {
        const [base, hgt] = KIND_HEIGHTS[st.newKind];
        const y0 = base ?? g;
        d.boxes.push({ uid, kind: st.newKind, team: st.newTeam, min: { x: x0, y: y0, z: z0 }, max: { x: x1, y: y0 + hgt, z: z1 } });
        key = entKey('box', uid);
      } else if (type === 'gate') {
        // A doorway-high shield; opens (for the attackers) when stage 2 starts, by default.
        d.gates.push({ uid, min: { x: x0, y: g, z: z0 }, max: { x: x1, y: g + 3.5, z: z1 }, opens: d.stages[1]?.uid ?? 0 });
        key = entKey('gate', uid);
      } else {
        const cx = (x0 + x1) / 2;
        d.pads.push({ uid, zone: { min: { x: x0, y: g - 0.1, z: z0 }, max: { x: x1, y: g + 0.3, z: z1 } }, launch: { x: cx > 0 ? -7 : cx < 0 ? 7 : 0, y: 14, z: 0 } });
        key = entKey('pad', uid);
      }
    });
    st.select([key]);
  }

  private place(tool: EntType | 'select', x: number, z: number): void {
    const st = this.st;
    const y = this.groundAt(x, z);
    let key: EntKey = '';
    st.change((d) => {
      const uid = d.nextUid++;
      if (tool === 'spawn') {
        const team = st.newTeam >= 0 ? st.newTeam : x < 0 ? 0 : 1;
        const sp: ESpawn = { uid, team, pos: { x, y, z }, yaw: x > 0 ? Math.PI / 2 : x < 0 ? -Math.PI / 2 : 0 };
        // Attack/defend: it serves the stage being worked on (or all of them).
        if (d.mode === 'assault') sp.stages = st.stageView ? [st.stageView] : d.stages.map((x) => x.uid);
        d.spawns.push(sp);
        key = entKey('spawn', uid);
      } else if (tool === 'pickup') {
        d.pickups.push({ uid, kind: st.newPickup, pos: { x, y, z }, respawn: PICKUP_RESPAWN[st.newPickup] });
        key = entKey('pickup', uid);
      } else if (tool === 'lamp') {
        d.lamps.push({ uid, pos: { x, y: y + 8, z } });
        key = entKey('lamp', uid);
      }
    });
    if (key) st.select([key]);
  }

  // ------------------------------------------------------------ drawing

  private padFlights(map: GameMap): Map<number, Flight> {
    if (this.flightsGen !== this.st.gen) {
      this.flights.clear();
      const col = new Collider(map);
      map.pads.forEach((p, i) => this.flights.set(i, padFlight(map, p, col)));
      this.flightsGen = this.st.gen;
    }
    return this.flights;
  }

  draw(): void {
    const { ctx, st } = this;
    const m = st.built.map;
    const L = st.layers;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = '#0b0c10';
    ctx.fillRect(0, 0, this.w, this.h);
    this.drawGrid();

    // Mirror axis + generated halves.
    if (st.doc.mirrorX) {
      const [ax] = this.toScreen(0, 0);
      ctx.fillStyle = 'rgba(255,255,255,0.025)';
      ctx.fillRect(0, 0, Math.max(0, ax), this.h);
    }
    if (st.doc.mirrorZ) {
      const [, az] = this.toScreen(0, 0);
      ctx.fillStyle = 'rgba(255,255,255,0.025)';
      ctx.fillRect(0, 0, this.w, Math.max(0, az));
    }

    // Boxes, lowest top first.
    const order = m.boxes.map((_, i) => i).sort((a, b) => m.boxes[a].max.y - m.boxes[b].max.y);
    const sel = st.selection;
    ctx.lineJoin = 'round';
    for (const i of order) {
      if (!L.show.box) break;
      const b = m.boxes[i];
      const ref = st.built.boxes[i];
      const on = st.inLayer(b.min.y, b.max.y);
      const [x0, y0] = this.toScreen(b.min.x, b.min.z);
      const [x1, y1] = this.toScreen(b.max.x, b.max.z);
      const ghost = isGhost(ref);
      ctx.globalAlpha = on ? (ghost ? 0.55 : 1) : 0.1;
      ctx.fillStyle = b.kind === 'wall' ? '#3a3d44' : b.kind === 'floor' ? '#16181d' : heightColor(b.max.y);
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      ctx.strokeStyle = b.team >= 0 ? TEAM_CSS[b.team] : b.kind === 'floor' ? '#2a2c31' : '#0b0c10';
      ctx.lineWidth = 1;
      if (b.min.y > 0.05) ctx.setLineDash([4, 3]);
      ctx.strokeRect(x0 + 0.5, y0 + 0.5, x1 - x0 - 1, y1 - y0 - 1);
      ctx.setLineDash([]);
      if (sel.has(st.refKey(ref))) {
        ctx.globalAlpha = on ? 1 : 0.4;
        ctx.strokeStyle = ghost ? 'rgba(255,179,71,0.6)' : '#ffb347';
        ctx.lineWidth = 2;
        ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      }
      if (on && L.labels && b.kind !== 'floor') {
        const bw = x1 - x0;
        const bh = y1 - y0;
        if (bw > 22 && bh > 11) {
          ctx.globalAlpha = ghost ? 0.6 : 0.95;
          ctx.fillStyle = '#e9e6dd';
          ctx.font = '10px ui-monospace, monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const t = b.min.y > 0.05 ? `${fmt(b.min.y)}–${fmt(b.max.y)}` : fmt(b.max.y);
          ctx.fillText(t, (x0 + x1) / 2, (y0 + y1) / 2);
          if (bw > 64 && bh > 30) {
            ctx.fillStyle = '#8f8b82';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'top';
            ctx.fillText(b.kind, x0 + 3, y0 + 2);
          }
        }
      }
    }
    ctx.globalAlpha = 1;

    if (st.doc.mode === 'assault') this.drawAssaultUnder();

    if (L.nav && st.nav) this.drawNav();
    if (L.heat && st.test) this.drawHeat();

    // Jump pads + predicted flights.
    if (L.show.pad) {
      const flights = L.arcs ? this.padFlights(m) : null;
      m.pads.forEach((p, i) => {
        const ref = st.built.pads[i];
        const on = st.inLayer(p.zone.min.y, p.zone.max.y);
        const ghost = isGhost(ref);
        const [x0, y0] = this.toScreen(p.zone.min.x, p.zone.min.z);
        const [x1, y1] = this.toScreen(p.zone.max.x, p.zone.max.z);
        ctx.globalAlpha = on ? (ghost ? 0.5 : 1) : 0.15;
        ctx.fillStyle = 'rgba(63,224,255,0.25)';
        ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
        ctx.strokeStyle = sel.has(st.refKey(ref)) ? '#ffb347' : '#3fe0ff';
        ctx.lineWidth = sel.has(st.refKey(ref)) ? 2 : 1;
        ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
        const f = flights?.get(i);
        if (f && on) {
          ctx.strokeStyle = f.end === 'landed' ? 'rgba(63,224,255,0.85)' : '#ff4d4d';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([5, 4]);
          ctx.beginPath();
          f.points.forEach((q, j) => {
            const [sx, sy] = this.toScreen(q.x, q.z);
            if (j === 0) ctx.moveTo(sx, sy);
            else ctx.lineTo(sx, sy);
          });
          ctx.stroke();
          ctx.setLineDash([]);
          // Ticks every 0.25 s.
          ctx.fillStyle = '#3fe0ff';
          for (let j = 15; j < f.points.length; j += 15) {
            const [sx, sy] = this.toScreen(f.points[j].x, f.points[j].z);
            ctx.fillRect(sx - 1.5, sy - 1.5, 3, 3);
          }
          const [lx, ly] = this.toScreen(f.land.x, f.land.z);
          ctx.strokeStyle = f.end === 'landed' ? '#3fe0ff' : '#ff4d4d';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(lx - 5, ly - 5);
          ctx.lineTo(lx + 5, ly + 5);
          ctx.moveTo(lx + 5, ly - 5);
          ctx.lineTo(lx - 5, ly + 5);
          ctx.stroke();
          if (L.labels && !ghost) {
            ctx.fillStyle = '#bff4ff';
            ctx.font = '10px ui-monospace, monospace';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'bottom';
            ctx.fillText(f.end === 'landed' ? `${fmt(f.land.y, 1)} m · apex ${fmt(f.apex, 1)} · ${fmt(f.time, 1)} s` : f.end === 'fell' ? 'falls out!' : 'no landing', lx + 6, ly - 3);
          }
        }
      });
      ctx.globalAlpha = 1;
    }

    // Pickups.
    if (L.show.pickup) {
      m.pickups.forEach((p, i) => {
        const ref = st.built.pickups[i];
        const on = st.inLayer(p.pos.y, p.pos.y);
        const [sx, sy] = this.toScreen(p.pos.x, p.pos.z);
        const [col, letter] = PICKUP_CSS[p.kind];
        const r = Math.min(12, Math.max(4, 0.7 * this.scale));
        ctx.globalAlpha = on ? (isGhost(ref) ? 0.55 : 1) : 0.15;
        ctx.fillStyle = '#0b0c10';
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = sel.has(st.refKey(ref)) ? '#ffb347' : col;
        ctx.lineWidth = sel.has(st.refKey(ref)) ? 3 : 2;
        ctx.stroke();
        if (r >= 5) {
          ctx.fillStyle = col;
          ctx.font = `bold ${Math.min(14, Math.round(r * 1.2))}px ui-monospace, monospace`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(letter, sx, sy + 0.5);
        }
        if (on && L.labels && this.scale > 4 && p.pos.y > 0.05) {
          ctx.fillStyle = '#8f8b82';
          ctx.font = '9px ui-monospace, monospace';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          ctx.fillText(`y${fmt(p.pos.y)}`, sx + r + 1, sy + 1);
        }
        const taken = st.test && !st.resultsStale ? st.test.pickups[i] : undefined;
        if (taken !== undefined && L.heat) {
          ctx.globalAlpha = 1;
          ctx.fillStyle = taken ? '#ffb347' : '#ff4d4d';
          ctx.font = 'bold 10px ui-monospace, monospace';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'bottom';
          ctx.fillText(`×${taken}`, sx + r + 1, sy - 1);
        }
      });
      ctx.globalAlpha = 1;
    }

    // Spawns.
    const asl = st.doc.mode === 'assault';
    if (L.show.spawn) {
      m.spawns.forEach((team, t) =>
        team.forEach((s, i) => {
          const ref = st.built.spawns[t][i];
          const src = asl ? (findEnt(st.doc, st.refKey(ref)) as ESpawn | undefined) : undefined;
          const inStage = !asl || !st.stageView || !!src?.stages?.includes(st.stageView);
          const on = st.inLayer(s.pos.y, s.pos.y) && inStage;
          const [sx, sy] = this.toScreen(s.pos.x, s.pos.z);
          const r = Math.min(9, Math.max(4, 0.45 * this.scale));
          const len = Math.min(60, Math.max(12, 1.8 * this.scale));
          const dx = -Math.sin(s.yaw);
          const dz = -Math.cos(s.yaw);
          ctx.globalAlpha = on ? (isGhost(ref) ? 0.55 : 1) : 0.15;
          ctx.strokeStyle = TEAM_CSS[t];
          ctx.fillStyle = TEAM_CSS[t];
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(sx + dx * len, sy + dz * len);
          ctx.stroke();
          ctx.beginPath();
          const ax = sx + dx * len;
          const ay = sy + dz * len;
          ctx.moveTo(ax, ay);
          ctx.lineTo(ax - dx * 6 - dz * 4, ay - dz * 6 + dx * 4);
          ctx.lineTo(ax - dx * 6 + dz * 4, ay - dz * 6 - dx * 4);
          ctx.closePath();
          ctx.fill();
          ctx.beginPath();
          ctx.arc(sx, sy, r, 0, Math.PI * 2);
          ctx.fillStyle = '#0b0c10';
          ctx.fill();
          ctx.strokeStyle = sel.has(st.refKey(ref)) ? '#ffb347' : TEAM_CSS[t];
          ctx.lineWidth = sel.has(st.refKey(ref)) ? 3 : 2;
          ctx.stroke();
          if (on && L.labels && this.scale > 4 && s.pos.y > 0.05) {
            ctx.fillStyle = '#8f8b82';
            ctx.font = '9px ui-monospace, monospace';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'top';
            ctx.fillText(`y${fmt(s.pos.y)}`, sx + r + 1, sy + 1);
          }
          if (asl && src && (this.scale > 3 || !src.stages?.length)) {
            // Which stages it serves ("1 2"); red "–" when none (unused in attack/defend).
            const nums = st.doc.stages.map((x, k) => (src.stages?.includes(x.uid) ? k + 1 : 0)).filter(Boolean);
            ctx.globalAlpha = on ? 1 : 0.3;
            ctx.fillStyle = nums.length ? '#e9e6dd' : '#ff4d4d';
            ctx.font = 'bold 9px ui-monospace, monospace';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'bottom';
            ctx.fillText(nums.length ? nums.join(' ') : '–', sx + r + 1, sy - 1);
          }
        }),
      );
      ctx.globalAlpha = 1;
    }

    // Lamps.
    if (L.show.lamp) {
      m.lamps.forEach((l, i) => {
        const ref = st.built.lamps[i];
        const on = st.inLayer(l.y, l.y);
        const [sx, sy] = this.toScreen(l.x, l.z);
        ctx.globalAlpha = on ? (isGhost(ref) ? 0.55 : 1) : 0.2;
        ctx.strokeStyle = sel.has(st.refKey(ref)) ? '#ffffff' : '#ffb060';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        for (let k = 0; k < 8; k++) {
          const a = (k * Math.PI) / 4;
          ctx.moveTo(sx + Math.cos(a) * 4, sy + Math.sin(a) * 4);
          ctx.lineTo(sx + Math.cos(a) * 8, sy + Math.sin(a) * 8);
        }
        ctx.stroke();
        ctx.fillStyle = '#ffb060';
        ctx.beginPath();
        ctx.arc(sx, sy, 3, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.globalAlpha = 1;
    }

    if (asl) this.drawStages();

    // Issue markers from the last validation.
    if (!st.resultsStale || st.issues.length) {
      ctx.lineWidth = 1.5;
      for (const is of st.issues) {
        if (!is.pos || is.sev === 'info') continue;
        const [sx, sy] = this.toScreen(is.pos.x, is.pos.z);
        ctx.strokeStyle = is.sev === 'error' ? 'rgba(255,77,77,0.9)' : 'rgba(255,179,71,0.8)';
        ctx.beginPath();
        ctx.moveTo(sx, sy - 9);
        ctx.lineTo(sx + 8, sy + 6);
        ctx.lineTo(sx - 8, sy + 6);
        ctx.closePath();
        ctx.stroke();
      }
    }

    // Handles.
    for (const h of this.handles()) {
      ctx.fillStyle = h.handle.kind === 'edge' ? '#ffb347' : h.handle.kind === 'yaw' ? '#ffffff' : '#3fe0ff';
      ctx.strokeStyle = '#0b0c10';
      ctx.lineWidth = 1;
      if (h.handle.kind === 'edge') {
        ctx.fillRect(h.sx - 4, h.sy - 4, 8, 8);
        ctx.strokeRect(h.sx - 4, h.sy - 4, 8, 8);
      } else {
        ctx.beginPath();
        ctx.arc(h.sx, h.sy, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    const d = this.drag;
    if (d?.kind === 'marquee') {
      ctx.strokeStyle = '#ffb347';
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1;
      ctx.strokeRect(Math.min(d.sx, d.ex) + 0.5, Math.min(d.sy, d.ey) + 0.5, Math.abs(d.ex - d.sx), Math.abs(d.ey - d.sy));
      ctx.setLineDash([]);
    }
    if (d?.kind === 'create') {
      const [x0, y0] = this.toScreen(Math.min(d.x0, d.x1), Math.min(d.z0, d.z1));
      const [x1, y1] = this.toScreen(Math.max(d.x0, d.x1), Math.max(d.z0, d.z1));
      ctx.fillStyle = d.type === 'pad' ? 'rgba(63,224,255,0.25)' : d.type === 'gate' ? 'rgba(176,112,255,0.3)' : 'rgba(255,179,71,0.25)';
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      ctx.strokeStyle = '#ffb347';
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      ctx.fillStyle = '#e9e6dd';
      ctx.font = '11px ui-monospace, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`${fmt(Math.abs(d.x1 - d.x0))} × ${fmt(Math.abs(d.z1 - d.z0))} m`, x1 + 4, y0);
    }

    // Cursor crosshair at the snapped spot.
    if (this.cursor && st.tool !== 'select') {
      const [sx, sy] = this.toScreen(snap(this.cursor.x, st.snapStep), snap(this.cursor.z, st.snapStep));
      ctx.strokeStyle = 'rgba(255,179,71,0.8)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(sx - 8, sy);
      ctx.lineTo(sx + 8, sy);
      ctx.moveTo(sx, sy - 8);
      ctx.lineTo(sx, sy + 8);
      ctx.stroke();
    }

    // Focus pulse.
    if (this.pulse) {
      const t = (performance.now() - this.pulse.t0) / 1000;
      if (t > 2) this.pulse = null;
      else {
        const [sx, sy] = this.toScreen(this.pulse.p.x, this.pulse.p.z);
        ctx.strokeStyle = `rgba(255,255,255,${1 - t / 2})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(sx, sy, 8 + ((t * 30) % 30), 0, Math.PI * 2);
        ctx.stroke();
        this.invalidate();
      }
    }

    // Axis legend.
    ctx.fillStyle = '#5a5852';
    ctx.font = '10px ui-monospace, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText('+x →   +z ↓   (top view)', 8, this.h - 6);
  }

  /** Attack/defend, under the pads and spawns: gates, and each stage's objective box marked. */
  private drawAssaultUnder(): void {
    const { ctx, st } = this;
    const L = st.layers;
    const d = st.doc;
    if (L.show.gate) {
      for (const g of d.gates) {
        const on = st.inLayer(g.min.y, g.max.y);
        const [x0, y0] = this.toScreen(g.min.x, g.min.z);
        const [x1, y1] = this.toScreen(g.max.x, g.max.z);
        const selected = st.selection.has(entKey('gate', g.uid));
        ctx.globalAlpha = on ? 1 : 0.15;
        ctx.fillStyle = 'rgba(176,112,255,0.35)';
        ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
        ctx.strokeStyle = selected ? '#ffb347' : GATE_CSS;
        ctx.lineWidth = selected ? 2 : 1.5;
        ctx.setLineDash([3, 2]);
        ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
        ctx.setLineDash([]);
        if (on && L.labels) {
          const i = d.stages.findIndex((s) => s.uid === g.opens);
          ctx.fillStyle = '#e4d2ff';
          ctx.font = 'bold 10px ui-monospace, monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const tx = (x0 + x1) / 2;
          const ty = (y0 + y1) / 2;
          const label = i < 0 ? '⊘' : `→${i + 1}`;
          // Thin gates: put the label beside them.
          if (x1 - x0 < 18 && y1 - y0 < 18) ctx.fillText(label, tx, y0 - 7);
          else ctx.fillText(label, tx, ty);
        }
      }
    }
    if (L.show.stage) {
      d.stages.forEach((sg, k) => {
        const b = stageBox(d, sg);
        if (!b) return;
        const faded = st.stageView && st.stageView !== sg.uid;
        const [x0, y0] = this.toScreen(b.min.x, b.min.z);
        const [x1, y1] = this.toScreen(b.max.x, b.max.z);
        ctx.globalAlpha = faded ? 0.35 : 1;
        ctx.strokeStyle = OBJ_CSS;
        ctx.lineWidth = 2;
        ctx.strokeRect(x0 - 2, y0 - 2, x1 - x0 + 4, y1 - y0 + 4);
        this.badge(x0 - 2, y0 - 2, String(k + 1));
      });
    }
    ctx.globalAlpha = 1;
  }

  /** Attack/defend, on top: each stage's work spot (draggable) and the zone it's worked from. */
  private drawStages(): void {
    const { ctx, st } = this;
    if (!st.layers.show.stage) return;
    const d = st.doc;
    d.stages.forEach((sg, k) => {
      const b = stageBox(d, sg);
      const selected = st.selection.has(entKey('stage', sg.uid));
      const faded = st.stageView && st.stageView !== sg.uid && !selected;
      const on = st.inLayer(sg.pos.y, sg.pos.y);
      ctx.globalAlpha = faded || !on ? 0.3 : 1;
      const [sx, sy] = this.toScreen(sg.pos.x, sg.pos.z);
      // Zone: the console's hack radius around the spot; the generator's repair range around the box.
      ctx.strokeStyle = 'rgba(255,210,122,0.7)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      if (b?.kind === 'console') ctx.arc(sx, sy, OBJECTIVES.hackRadius * this.scale, 0, Math.PI * 2);
      else if (b) {
        const R = OBJECTIVES.repairRange;
        const [x0, y0] = this.toScreen(b.min.x - R, b.min.z - R);
        const [x1, y1] = this.toScreen(b.max.x + R, b.max.z + R);
        ctx.roundRect(x0, y0, x1 - x0, y1 - y0, R * this.scale);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      // A line from the spot to its box, so a stray spot is easy to see.
      if (b) {
        const [cx, cz] = this.toScreen((b.min.x + b.max.x) / 2, (b.min.z + b.max.z) / 2);
        ctx.strokeStyle = 'rgba(255,210,122,0.5)';
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(cx, cz);
        ctx.stroke();
      }
      // The spot: a diamond with the stage number.
      const r = selected ? 10 : 8;
      ctx.beginPath();
      ctx.moveTo(sx, sy - r);
      ctx.lineTo(sx + r, sy);
      ctx.lineTo(sx, sy + r);
      ctx.lineTo(sx - r, sy);
      ctx.closePath();
      ctx.fillStyle = '#0b0c10';
      ctx.fill();
      ctx.strokeStyle = selected ? '#ffffff' : b ? OBJ_CSS : '#ff4d4d';
      ctx.lineWidth = selected ? 3 : 2;
      ctx.stroke();
      ctx.fillStyle = b ? OBJ_CSS : '#ff4d4d';
      ctx.font = 'bold 10px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(k + 1), sx, sy + 0.5);
      if (st.layers.labels && this.scale > 2) {
        ctx.fillStyle = b ? '#f3e3bd' : '#ff8080';
        ctx.font = '10px ui-monospace, monospace';
        ctx.textAlign = 'left';
        ctx.fillText(b ? sg.name : `${sg.name}: no objective box`, sx + r + 3, sy);
      }
    });
    ctx.globalAlpha = 1;
  }

  /** A small numbered tag at a screen point. */
  private badge(x: number, y: number, text: string): void {
    const { ctx } = this;
    ctx.fillStyle = OBJ_CSS;
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#0b0c10';
    ctx.font = 'bold 10px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 0.5);
  }

  private drawGrid(): void {
    const { ctx } = this;
    const a = this.toWorld(0, 0);
    const b = this.toWorld(this.w, this.h);
    const lines = (step: number, color: string) => {
      if (step * this.scale < 6) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = Math.ceil(a.x / step) * step; x <= b.x; x += step) {
        const [sx] = this.toScreen(x, 0);
        ctx.moveTo(Math.round(sx) + 0.5, 0);
        ctx.lineTo(Math.round(sx) + 0.5, this.h);
      }
      for (let z = Math.ceil(a.z / step) * step; z <= b.z; z += step) {
        const [, sy] = this.toScreen(0, z);
        ctx.moveTo(0, Math.round(sy) + 0.5);
        ctx.lineTo(this.w, Math.round(sy) + 0.5);
      }
      ctx.stroke();
    };
    lines(this.st.snapStep || 1, '#14161b');
    const major = this.scale > 14 ? 4 : this.scale > 5 ? 8 : 16;
    lines(major, '#1d2027');
    // Axes.
    const [ox, oy] = this.toScreen(0, 0);
    ctx.strokeStyle = this.st.doc.mirrorX ? 'rgba(255,179,71,0.55)' : '#2c2f37';
    ctx.beginPath();
    ctx.moveTo(Math.round(ox) + 0.5, 0);
    ctx.lineTo(Math.round(ox) + 0.5, this.h);
    ctx.stroke();
    ctx.strokeStyle = this.st.doc.mirrorZ ? 'rgba(255,179,71,0.55)' : '#2c2f37';
    ctx.beginPath();
    ctx.moveTo(0, Math.round(oy) + 0.5);
    ctx.lineTo(this.w, Math.round(oy) + 0.5);
    ctx.stroke();
    // Coordinates along the top and left.
    ctx.fillStyle = '#4a4a46';
    ctx.font = '9px ui-monospace, monospace';
    ctx.textBaseline = 'top';
    ctx.textAlign = 'center';
    const lstep = major * (this.scale * major < 40 ? 2 : 1);
    for (let x = Math.ceil(a.x / lstep) * lstep; x <= b.x; x += lstep) ctx.fillText(String(x), this.toScreen(x, 0)[0], 2);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let z = Math.ceil(a.z / lstep) * lstep; z <= b.z; z += lstep) ctx.fillText(String(z), 2, this.toScreen(0, z)[1]);
  }

  private drawNav(): void {
    const { ctx, st } = this;
    const nav = st.nav!;
    const P = nav.pos;
    const inL = (i: number) => st.inLayer(P[i * 3 + 1], P[i * 3 + 1]);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(110,220,140,0.22)';
    ctx.beginPath();
    const n = nav.links.length / 2;
    for (let k = 0; k < n; k++) {
      const a = nav.links[k * 2];
      const b = nav.links[k * 2 + 1];
      if (nav.jump[k] || !inL(a)) continue;
      const [x0, y0] = this.toScreen(P[a * 3], P[a * 3 + 2]);
      const [x1, y1] = this.toScreen(P[b * 3], P[b * 3 + 2]);
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
    }
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,220,90,0.5)';
    ctx.beginPath();
    for (let k = 0; k < n; k++) {
      const a = nav.links[k * 2];
      const b = nav.links[k * 2 + 1];
      if (!nav.jump[k] || !inL(a)) continue;
      const [x0, y0] = this.toScreen(P[a * 3], P[a * 3 + 2]);
      const [x1, y1] = this.toScreen(P[b * 3], P[b * 3 + 2]);
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
    }
    ctx.stroke();
    const cols = ['rgba(110,220,140,0.9)', 'rgba(140,140,140,0.6)', '#ff3bd0'];
    for (let i = 0; i < nav.state.length; i++) {
      if (!inL(i)) continue;
      const [sx, sy] = this.toScreen(P[i * 3], P[i * 3 + 2]);
      const s = nav.state[i];
      ctx.fillStyle = cols[s];
      const r = s === 2 ? 3 : 1.5;
      ctx.fillRect(sx - r, sy - r, r * 2, r * 2);
    }
  }

  private drawHeat(): void {
    const { ctx, st } = this;
    const t = st.test!;
    const r = Math.max(6, 3 * this.scale);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const d of t.deaths) {
      if (!st.inLayer(d.y, d.y) && st.layers.lo > -2) continue;
      const [sx, sy] = this.toScreen(d.x, d.z);
      const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, r);
      const c = d.team === 0 ? '79,140,255' : '255,90,90';
      g.addColorStop(0, `rgba(${c},0.32)`);
      g.addColorStop(1, `rgba(${c},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(sx - r, sy - r, r * 2, r * 2);
    }
    ctx.restore();
    if (t.maxIdleAt && t.maxIdle > 6) {
      const [sx, sy] = this.toScreen(t.maxIdleAt.x, t.maxIdleAt.z);
      ctx.strokeStyle = '#ff3bd0';
      ctx.lineWidth = 2;
      ctx.strokeRect(sx - 6, sy - 6, 12, 12);
    }
  }
}
