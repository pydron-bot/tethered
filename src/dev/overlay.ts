// In-game debug overlays: see what the sim and the bots are doing.
//
//   F2  overlay menu (checkboxes)     F3  perf HUD          F4  nav graph
//   F6  bot brains                    F7  hitboxes & shots  F8  pickup timers
//
// Also `?overlay=bots,nav` (or `?overlay=all`) in the URL. The dev panel can
// drive them through setOverlay(name, on) / overlayNames() / onOverlayChange().
//
// Read-only: everything here reads the World, the bots' debugView() and the
// tick's events; nothing writes back. Nothing is built until an overlay is
// first switched on, and with all of them off each hook returns at once.

import * as THREE from 'three';
import type { Renderer } from '../client/render.ts';
import { BOT_FOV_DEG, BOT_HEARING, PERCEPTION, type Bot, type BotDebug } from '../sim/bot.ts';
import type { Match } from '../sim/match.ts';
import type { NavGraph } from '../sim/nav.ts';
import { RADIUS } from '../sim/physics.ts';
import { WEAPONS } from '../sim/weapons.ts';
import { blastOf, headBox, PROJECTILE_PAD, torsoBox, type GameEvent, type Player, type World } from '../sim/world.ts';
import { Lines } from './overlay-lines.ts';
import { devPanel } from './panel.ts';
import { checkbox, el } from './ui.ts';

// ------------------------------------------------------------------ API

export const OVERLAYS = ['perf', 'nav', 'bots', 'hitboxes', 'pickups'] as const;
export type OverlayName = (typeof OVERLAYS)[number];

const INFO: Record<OverlayName, { label: string; key: string }> = {
  perf: { label: 'Perf HUD', key: 'F3' },
  nav: { label: 'Nav graph', key: 'F4' },
  bots: { label: 'Bot brains', key: 'F6' },
  hitboxes: { label: 'Hitboxes & shots', key: 'F7' },
  pickups: { label: 'Pickup timers', key: 'F8' },
};
const MENU_KEY = 'F2';
const STORE = 'tethered.overlays';

const on: Record<OverlayName, boolean> = { perf: false, nav: false, bots: false, hitboxes: false, pickups: false };
const listeners = new Set<(name: OverlayName, on: boolean) => void>();

const isName = (n: string): n is OverlayName => (OVERLAYS as readonly string[]).includes(n);

/** Every overlay's name, in menu order. */
export function overlayNames(): OverlayName[] {
  return [...OVERLAYS];
}

/** Display label and hotkey, e.g. { label: 'Nav graph', key: 'F4' }. */
export function overlayInfo(name: OverlayName): { label: string; key: string } {
  return INFO[name];
}

export function getOverlay(name: string): boolean {
  return isName(name) && on[name];
}

/** Switch an overlay on or off (unknown names are ignored). Remembered in localStorage. */
export function setOverlay(name: string, value: boolean): void {
  if (!isName(name) || on[name] === value) return;
  on[name] = value;
  try {
    localStorage.setItem(STORE, JSON.stringify(OVERLAYS.filter((n) => on[n])));
  } catch {
    // private mode: fine
  }
  for (const l of listeners) l(name, value);
}

/** Called whenever an overlay is switched; returns an unsubscribe function. */
export function onOverlayChange(cb: (name: OverlayName, on: boolean) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function anyOn(): boolean {
  return on.perf || on.nav || on.bots || on.hitboxes || on.pickups;
}

// --------------------------------------------------------------- colours

const TEAM = [0x4f8cff, 0xff5a5a];
const TEAM_CSS = ['#7aa8ff', '#ff7a7a'];
const C = {
  walk: 0x5f8f6a,
  jump: 0xffd24a,
  drop: 0x3fc6ff,
  pad: 0xff5ad2,
  dead: 0xff3030,
  path: 0xffe14a,
  goal: 0x40e0ff,
  target: 0xff4040,
  sees: 0x60ff80,
  hears: 0xffa030,
  known: 0xd070ff,
  fov: 0xbfc8d8,
  head: 0xffe14a,
  proj: 0xffffff,
  blast: 0xff8a30,
  emp: 0x60c8ff,
};
const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

const CSS = `
.dbg-layer { position: fixed; inset: 0; pointer-events: none; z-index: 40; font: 11px/1.25 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: #e9e6dd; }
.dbg-label { position: absolute; left: 0; top: 0; white-space: pre; padding: 2px 5px; background: rgba(8, 9, 12, 0.72); border-left: 3px solid #888; transform-origin: 0 0; will-change: transform; }
.dbg-label.sel { background: rgba(8, 9, 12, 0.9); outline: 1px solid #ffe14a; }
.dbg-label.pk { border-left-color: #6a6; }
.dbg-label.pk.wait { border-left-color: #666; color: #aaa; }
.dbg-side { position: fixed; left: 10px; top: 40px; z-index: 41; display: flex; flex-direction: column; gap: 6px; align-items: flex-start; pointer-events: none; max-width: 360px; }
.dbg-perf { white-space: pre; padding: 6px 9px; background: rgba(8, 9, 12, 0.82); border: 1px solid #2a2c31; font: 12px/1.35 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: #cfe; }
.dbg-legend { padding: 5px 9px; background: rgba(8, 9, 12, 0.78); border: 1px solid #2a2c31; font: 11px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: #ccc; }
.dbg-legend .k { display: inline-block; margin-right: 10px; white-space: nowrap; }
.dbg-legend b { font-weight: normal; display: inline-block; width: 14px; height: 3px; vertical-align: middle; margin-right: 4px; }
.dbg-legend .h { color: #ffb347; margin-top: 3px; }
.dbg-menu { position: fixed; right: 12px; top: 120px; z-index: 42; pointer-events: auto; padding: 10px 12px; background: rgba(12, 13, 16, 0.93); border: 1px solid #2a2c31; border-top: 3px solid #ffb347; font: 13px/1.6 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: #e9e6dd; }
.dbg-menu h4 { margin: 0 0 4px; font-size: 12px; letter-spacing: 0.12em; color: #ffb347; }
.dbg-menu label { display: flex; gap: 8px; align-items: center; cursor: pointer; }
.dbg-menu kbd { margin-left: auto; padding-left: 14px; color: #8f8b82; font: inherit; }
`;

const GOAL_TEXT: Record<string, string> = {
  none: 'idle',
  roam: 'roam',
  hunt: 'hunt',
  engage: 'fight',
  cover: 'retreat to cover',
  pickup: 'get',
  attack: 'push objective',
  hack: 'hack console',
  guard: 'guard objective',
  contest: 'contest / repair',
};

interface Tracer {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  team: number;
  t: number;
}

interface Blast {
  x: number;
  y: number;
  z: number;
  r: number;
  emp: boolean;
  t: number;
}

const TRACERS = 256;
const BLASTS = 32;
const TRACER_LIFE = 1.2;
const BLAST_LIFE = 1;

// --------------------------------------------------------------- overlay

export class DebugOverlays {
  private renderer: Renderer;
  private built = false;
  private layer!: HTMLDivElement;
  private perfEl!: HTMLDivElement;
  private legendEl!: HTMLDivElement;
  private menuEl: HTMLDivElement | null = null;
  private navLines!: Lines;
  private dyn!: Lines;
  private group!: THREE.Group;
  private navFor: NavGraph | null = null;
  private navStats = '';

  // Labels: a pool of divs, anchors in world space (3 floats each).
  private labels: { el: HTMLDivElement; text: string; cls: string; shown: boolean }[] = [];
  private anchors = new Float32Array(3 * 64);
  private nLabels = 0;
  private textTick = true;
  private textT = 0;
  private tmp = new THREE.Vector3();

  // Recent shots and explosions (ring buffers, filled from tick events).
  private tracers: Tracer[] = [];
  private tracerI = 0;
  private blasts: Blast[] = [];
  private blastI = 0;
  private clock = 0;

  // Pickups: when each became available (for "up 23 s").
  private pickupUp: number[] = [];
  private pickupWorld: World | null = null;

  // Perf.
  private frameT0 = 0;
  private lastFrame = 0;
  private frames = 0;
  private frameMsSum = 0;
  private frameMsMax = 0;
  private workMsSum = 0;
  private simMsSum = 0;
  private simTicks = 0;
  private perfT = 0;
  private selected = -1;

  constructor(renderer: Renderer) {
    this.renderer = renderer;
    // Saved state, then the URL (?overlay=bots,nav or ?overlay=all) for this visit.
    try {
      const saved = JSON.parse(localStorage.getItem(STORE) ?? '[]') as string[];
      for (const n of saved) if (isName(n)) on[n] = true;
    } catch {
      // ignore
    }
    const q = new URLSearchParams(location.search).get('overlay');
    if (q) for (const n of q === 'all' ? OVERLAYS : q.split(',')) if (isName(n)) on[n] = true;
    window.addEventListener('keydown', (e) => this.onKey(e));
    // A checkbox per overlay in the dev panel's Debug tab (kept in sync with the hotkeys).
    devPanel.addSection(
      'Overlays',
      (body) => {
        const checks = OVERLAYS.map((n) => checkbox(`${INFO[n].label} (${INFO[n].key})`, () => on[n], (v) => setOverlay(n, v)));
        body.append(...checks.map((c) => c.root), el('div', { class: 'dv-info', text: `${MENU_KEY}: overlay menu without the panel · ?overlay=all in the URL` }));
        return () => checks.forEach((c) => c.sync());
      },
      { tab: 'Debug', open: true },
    );
    onOverlayChange((name, v) => {
      if (name === 'perf' && !v && this.built) this.renderer.gl.info.autoReset = true;
      if (name === 'perf' && v) this.lastFrame = 0;
      this.syncMenu();
    });
  }

  private onKey(e: KeyboardEvent): void {
    if (e.code === MENU_KEY) {
      e.preventDefault();
      this.toggleMenu();
      return;
    }
    for (const n of OVERLAYS) {
      if (e.code === INFO[n].key) {
        e.preventDefault();
        setOverlay(n, !on[n]);
        return;
      }
    }
  }

  private toggleMenu(): void {
    if (this.menuEl) {
      this.menuEl.remove();
      this.menuEl = null;
      return;
    }
    this.build();
    const m = document.createElement('div');
    m.className = 'dbg-menu';
    m.innerHTML = `<h4>DEBUG OVERLAYS <kbd>${MENU_KEY}</kbd></h4>`;
    for (const n of OVERLAYS) {
      const l = document.createElement('label');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.dataset.overlay = n;
      cb.checked = on[n];
      cb.addEventListener('change', () => setOverlay(n, cb.checked));
      l.append(cb, INFO[n].label);
      const k = document.createElement('kbd');
      k.textContent = INFO[n].key;
      l.append(k);
      m.append(l);
    }
    document.body.append(m);
    this.menuEl = m;
  }

  private syncMenu(): void {
    if (!this.menuEl) return;
    this.menuEl.querySelectorAll<HTMLInputElement>('input[data-overlay]').forEach((cb) => (cb.checked = on[cb.dataset.overlay as OverlayName]));
  }

  /** Lazily create the DOM layer, styles and line batches. */
  private build(): void {
    if (this.built) return;
    this.built = true;
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.append(style);
    this.layer = document.createElement('div');
    this.layer.className = 'dbg-layer';
    this.perfEl = document.createElement('div');
    this.perfEl.className = 'dbg-perf';
    this.legendEl = document.createElement('div');
    this.legendEl.className = 'dbg-legend';
    const side = document.createElement('div');
    side.className = 'dbg-side';
    side.append(this.perfEl, this.legendEl);
    document.body.append(this.layer, side);
    this.group = new THREE.Group();
    this.navLines = new Lines(4096, true, 0.85);
    this.dyn = new Lines(4096, false, 0.95);
    this.group.add(this.navLines.obj, this.dyn.obj);
    this.renderer.scene.add(this.group);
    for (let i = 0; i < TRACERS; i++) this.tracers.push({ ax: 0, ay: 0, az: 0, bx: 0, by: 0, bz: 0, team: 0, t: -99 });
    for (let i = 0; i < BLASTS; i++) this.blasts.push({ x: 0, y: 0, z: 0, r: 0, emp: false, t: -99 });
  }

  // ------------------------------------------------------------ hooks

  /** Top of the frame (before the sim steps). */
  begin(now: number): void {
    if (!on.perf) return;
    this.frameT0 = performance.now();
    if (this.lastFrame > 0) {
      const ms = now - this.lastFrame;
      this.frames++;
      this.frameMsSum += ms;
      if (ms > this.frameMsMax) this.frameMsMax = ms;
    }
    this.lastFrame = now;
  }

  /** Wall time one sim tick took (main.ts measures around match.step). */
  simTick(ms: number): void {
    if (!on.perf) return;
    this.simMsSum += ms;
    this.simTicks++;
  }

  /** One tick's events (shots and explosions for the hitbox overlay). */
  consume(events: readonly GameEvent[], world: World): void {
    if (!on.hitboxes || !this.built) return;
    for (const e of events) {
      if (e.type === 'tracer') {
        const t = this.tracers[this.tracerI++ % TRACERS];
        t.ax = e.from.x;
        t.ay = e.from.y;
        t.az = e.from.z;
        t.bx = e.to.x;
        t.by = e.to.y;
        t.bz = e.to.z;
        t.team = world.players[e.p]?.team ?? 0;
        t.t = this.clock;
      } else if (e.type === 'explode') {
        const b = this.blasts[this.blastI++ % BLASTS];
        b.x = e.pos.x;
        b.y = e.pos.y;
        b.z = e.pos.z;
        b.r = e.radius;
        b.emp = e.kind === 'emp';
        b.t = this.clock;
      }
    }
  }

  /** Before renderer.render: rebuild this frame's lines and label anchors. */
  draw(match: Match, alpha: number, viewId: number, dt: number): void {
    this.clock += dt;
    if (!anyOn()) {
      if (this.built) this.hideAll();
      return;
    }
    this.build();
    this.group.visible = true;
    if (on.perf) {
      this.renderer.gl.info.autoReset = false;
      this.renderer.gl.info.reset();
    }
    const w = match.world;
    this.textT -= dt;
    this.textTick = this.textT <= 0;
    if (this.textTick) this.textT = 0.12;
    this.nLabels = 0;
    this.dyn.clear();

    // Who's selected: the bot being watched, else the one nearest the crosshair.
    this.selected = this.pickSelected(match, viewId);

    if (on.nav) this.drawNav(match);
    this.navLines.obj.visible = on.nav;
    if (on.nav) this.drawSelectedPath(match, alpha);
    if (on.bots) this.drawBots(match, alpha);
    if (on.hitboxes) this.drawHitboxes(w, alpha);
    if (on.pickups) this.drawPickups(w);
    this.dyn.flush();
    if (this.textTick) this.updateLegend(match);
  }

  /** After renderer.render: place labels with this frame's camera, update the perf HUD. */
  end(camera: THREE.Camera, match: Match, dt: number): void {
    if (!this.built) return;
    if (!anyOn()) return;
    const W = window.innerWidth;
    const H = window.innerHeight;
    for (let i = 0; i < this.labels.length; i++) {
      const L = this.labels[i];
      let show = i < this.nLabels;
      if (show) {
        const v = this.tmp.set(this.anchors[i * 3], this.anchors[i * 3 + 1], this.anchors[i * 3 + 2]).project(camera);
        show = v.z < 1 && v.x > -1.2 && v.x < 1.2 && v.y > -1.2 && v.y < 1.2;
        if (show) L.el.style.transform = `translate(${(((v.x + 1) / 2) * W).toFixed(0)}px, ${(((1 - v.y) / 2) * H).toFixed(0)}px) translate(-50%, -100%)`;
      }
      if (show !== L.shown) {
        L.el.style.display = show ? '' : 'none';
        L.shown = show;
      }
    }
    this.perfEl.style.display = on.perf ? '' : 'none';
    if (on.perf) this.updatePerf(match, dt);
  }

  // ------------------------------------------------------------ pieces

  private hideAll(): void {
    this.group.visible = false;
    this.perfEl.style.display = 'none';
    this.legendEl.style.display = 'none';
    for (const L of this.labels) {
      if (L.shown) {
        L.el.style.display = 'none';
        L.shown = false;
      }
    }
  }

  private label(x: number, y: number, z: number, cls: string, text: () => string, color = ''): void {
    const i = this.nLabels++;
    if (this.anchors.length < this.nLabels * 3) {
      const a = new Float32Array(this.anchors.length * 2);
      a.set(this.anchors);
      this.anchors = a;
    }
    this.anchors[i * 3] = x;
    this.anchors[i * 3 + 1] = y;
    this.anchors[i * 3 + 2] = z;
    let L = this.labels[i];
    if (!L) {
      const el = document.createElement('div');
      el.className = 'dbg-label';
      el.style.display = 'none';
      this.layer.append(el);
      L = { el, text: '', cls: '', shown: false };
      this.labels.push(L);
    }
    if (this.textTick || L.text === '') {
      const t = text();
      if (t !== L.text) {
        L.el.textContent = t;
        L.text = t;
      }
      const c = `dbg-label ${cls}`;
      if (c !== L.cls) {
        L.el.className = c;
        L.cls = c;
      }
      if (color && L.el.style.borderLeftColor !== color) L.el.style.borderLeftColor = color;
    }
  }

  private pickSelected(match: Match, viewId: number): number {
    const w = match.world;
    if (viewId >= 0 && w.players[viewId]?.bot) return viewId;
    // Playing (or orbiting): the bot closest to the middle of the screen.
    const cam = this.renderer.camera;
    let best = -1;
    let bestD = 0.25;
    for (const b of match.bots) {
      const p = w.players[b.id];
      if (!p.alive) continue;
      const v = this.tmp.set(p.pos.x, p.pos.y + 1, p.pos.z).project(cam);
      if (v.z >= 1) continue;
      const d = Math.hypot(v.x, v.y);
      if (d < bestD) {
        bestD = d;
        best = b.id;
      }
    }
    return best >= 0 ? best : this.selected;
  }

  private drawNav(match: Match): void {
    if (this.navFor === match.nav) return;
    this.navFor = match.nav;
    const L = this.navLines;
    L.clear();
    const nodes = match.nav.nodes;
    const count = { walk: 0, jump: 0, drop: 0, pad: 0, dead: 0 };
    const up = 0.08;
    nodes.forEach((n, i) => {
      const p = n.pos;
      if (n.dead) {
        count.dead++;
        L.color(C.dead).cross(p.x, p.y + 0.15, p.z, 0.2);
      } else {
        L.color(n.pad ? C.pad : 0x9aa4b0).seg(p.x, p.y + up, p.z, p.x, p.y + 0.45, p.z);
      }
      for (const l of n.links) {
        const q = nodes[l.to].pos;
        const dy = q.y - p.y;
        const back = nodes[l.to].links.some((r) => r.to === i);
        let kind: keyof typeof count;
        if (n.pad && dy > 1) kind = 'pad';
        else if (l.jump) kind = 'jump';
        else if (dy < -1 && !back) kind = 'drop';
        else kind = 'walk';
        count[kind]++;
        // Two-way walking links once; one-way links fade towards where they lead.
        if (kind === 'walk' && back && l.to < i) continue;
        L.color(C[kind], n.dead ? 0.35 : 1);
        if (kind === 'walk' && back) L.seg(p.x, p.y + up, p.z, q.x, q.y + up, q.z);
        else if (kind === 'pad') {
          // Arc it so pad flights read as flights.
          const mx = (p.x + q.x) / 2;
          const mz = (p.z + q.z) / 2;
          const my = Math.max(p.y, q.y) + 3;
          L.segFade(p.x, p.y + up, p.z, mx, my, mz, 0.7);
          L.color(C[kind], 0.7).segFade(mx, my, mz, q.x, q.y + up, q.z, 0.4);
        } else L.segFade(p.x, p.y + up, p.z, q.x, q.y + up, q.z, 0.25);
      }
    });
    L.flush();
    this.navStats = `${nodes.length} nodes (${count.dead} unreachable) · walk ${count.walk} · jump ${count.jump} · drop ${count.drop} · pad ${count.pad}`;
  }

  private drawSelectedPath(match: Match, alpha: number): void {
    const b = this.botById(match, this.selected);
    if (!b) return;
    const p = match.world.players[b.id];
    if (!p.alive) return;
    const d = b.debugView();
    const L = this.dyn;
    const nodes = match.nav.nodes;
    let px = lerp(p.prevPos.x, p.pos.x, alpha);
    let py = lerp(p.prevPos.y, p.pos.y, alpha) + 0.2;
    let pz = lerp(p.prevPos.z, p.pos.z, alpha);
    for (let i = 0; i < d.path.length; i++) {
      const q = nodes[d.path[i]].pos;
      if (i < d.pathI) {
        L.color(C.path, 0.3).cross(q.x, q.y + 0.2, q.z, 0.15);
        continue;
      }
      L.color(C.path).seg(px, py, pz, q.x, q.y + 0.2, q.z);
      L.cross(q.x, q.y + 0.2, q.z, 0.2);
      px = q.x;
      py = q.y + 0.2;
      pz = q.z;
    }
  }

  private botById(match: Match, id: number): Bot | null {
    if (id < 0) return null;
    for (const b of match.bots) if (b.id === id) return b;
    return null;
  }

  private drawBots(match: Match, alpha: number): void {
    const w = match.world;
    const L = this.dyn;
    for (const b of match.bots) {
      const p = w.players[b.id];
      if (!p.alive) continue;
      const d = b.debugView();
      const sel = b.id === this.selected;
      const x = lerp(p.prevPos.x, p.pos.x, alpha);
      const y = lerp(p.prevPos.y, p.pos.y, alpha);
      const z = lerp(p.prevPos.z, p.pos.z, alpha);
      const ey = y + p.height - 0.2;
      const tgt = d.target >= 0 ? w.players[d.target] : null;
      const seen = tgt !== null && d.visible.has(tgt.id);
      // Line to the target (solid red when seen, dim when only remembered).
      if (tgt && tgt.alive) L.color(C.target, seen ? 1 : 0.4).seg(x, ey, z, tgt.pos.x, tgt.pos.y + tgt.height * 0.6, tgt.pos.z);
      // Line to the move goal.
      if (d.goal) {
        L.color(C.goal, sel ? 1 : 0.55).seg(x, y + 0.3, z, d.goal.x, d.goal.y + 0.3, d.goal.z);
        L.cross(d.goal.x, d.goal.y + 0.3, d.goal.z, 0.3);
      }
      // Where it's looking.
      const cp = Math.cos(d.pitch);
      L.color(0xffffff, 0.8).seg(x, ey, z, x - Math.sin(d.yaw) * cp * 2.5, ey + Math.sin(d.pitch) * 2.5, z - Math.cos(d.yaw) * cp * 2.5);
      if (sel) this.drawSenses(match, b, d, x, ey, z);
      this.label(x, y + p.height + 0.45, z, sel ? 'sel' : '', () => this.botText(match, b, d, p), TEAM_CSS[p.team]);
    }
  }

  /** The selected bot's view cone, who it sees and hears, and where it thinks an enemy is. */
  private drawSenses(match: Match, b: Bot, d: BotDebug, x: number, ey: number, z: number): void {
    const w = match.world;
    const L = this.dyn;
    const half = (BOT_FOV_DEG * Math.PI) / 180;
    // Field of view on the eye plane: edges and an arc at 14 m (sight goes on to 80 m).
    const a = -d.yaw - Math.PI / 2; // world angle of the facing in circle() terms
    const r = 14;
    L.color(C.fov, 0.7);
    L.seg(x, ey, z, x + Math.cos(a - half) * r, ey, z + Math.sin(a - half) * r);
    L.seg(x, ey, z, x + Math.cos(a + half) * r, ey, z + Math.sin(a + half) * r);
    L.circle(x, ey, z, r, 'y', 40, a - half, a + half);
    // Felt-at-touch bubble, footstep range and gunfire hearing range.
    L.color(C.fov, 0.4).circle(x, ey, z, PERCEPTION.touch, 'y', 16);
    L.color(C.hears, 0.25).circle(x, ey - 1.4, z, PERCEPTION.steps, 'y', 40);
    L.color(C.hears, 0.35).circle(x, ey - 1.2, z, BOT_HEARING, 'y', 64);
    for (const q of w.players) {
      if (!q.alive || q.team === w.players[b.id].team) continue;
      const qy = q.pos.y + q.height * 0.6;
      const noticing = d.aware.get(q.id) ?? 0;
      if (d.visible.has(q.id)) L.color(C.sees).seg(x, ey, z, q.pos.x, qy, q.pos.z);
      else if (noticing > 0) L.color(C.sees, 0.15 + noticing * 0.5).segFade(q.pos.x, qy, q.pos.z, x, ey, z, noticing);
      else if (w.time - q.lastFireT < 0.4 && Math.hypot(q.pos.x - x, q.pos.z - z) < BOT_HEARING) L.color(C.hears, 0.8).segFade(q.pos.x, qy, q.pos.z, x, ey, z, 0.3);
    }
    // Where it's glancing (or the half-seen thing it's checking).
    if (d.glance) L.color(C.fov, 0.6).segFade(x, ey, z, d.glance.x, d.glance.y, d.glance.z, 0.6);
    if (d.lastKnown && w.time - d.lastKnownT < 6) {
      const k = d.lastKnown;
      L.color(C.known).cross(k.x, k.y + 1, k.z, 0.5);
      L.circle(k.x, k.y + 0.05, k.z, 0.8, 'y', 12);
    }
  }

  private botText(match: Match, b: Bot, d: BotDebug, p: Player): string {
    const w = match.world;
    const tgt = d.target >= 0 ? w.players[d.target] : null;
    const seen = tgt !== null && d.visible.has(tgt.id);
    let goal = GOAL_TEXT[d.goalKind] ?? d.goalKind;
    if (d.goalKind === 'engage' && tgt) goal = `fight ${tgt.name}`;
    else if (d.goalKind === 'pickup' && d.goal) {
      const pk = w.pickups.find((q) => Math.abs(q.def.pos.x - d.goal!.x) < 0.01 && Math.abs(q.def.pos.z - d.goal!.z) < 0.01);
      const kind = pk?.def.kind ?? '?';
      const total = p.health + p.armour + p.shield;
      const hurt = total < 55 + (1 - b.profile.aggression) * 45 && (kind === 'health' || kind === 'armour' || kind === 'plating');
      goal = `${hurt ? 'heal: ' : 'get '}${kind}${pk && !pk.available ? ` (in ${pk.timer.toFixed(0)}s)` : ''}`;
    } else if (d.goalKind === 'hunt') {
      const own = d.lastKnown && d.goal && Math.hypot(d.lastKnown.x - d.goal.x, d.lastKnown.z - d.goal.z) < 0.5;
      goal = own ? 'hunt last seen/heard' : 'help (team callout)';
    } else if (d.goalKind === 'cover') goal = `retreat to cover ${Math.max(0, d.coverUntil - w.time).toFixed(1)}s`;
    const wep = WEAPONS[p.weapon]?.short ?? '?';
    const want = d.wantWeapon !== p.weapon ? `→${WEAPONS[d.wantWeapon]?.short ?? '?'}` : '';
    let line3 = '';
    if (tgt) {
      const since = w.time - d.acquiredAt;
      const react = since < b.profile.reaction ? `react ${since.toFixed(2)}/${b.profile.reaction.toFixed(2)}s` : 'firing ok';
      line3 = `\ntgt ${tgt.name} ${seen ? 'SEEN' : 'lost'} · ${react}`;
    }
    const sees = d.visible.size ? ` · sees ${d.visible.size}` : '';
    // The enemy it's closest to noticing (not yet seen).
    let most = 0.05;
    let noticing = '';
    for (const [id, a] of d.aware) {
      if (a >= 1 || a <= most) continue;
      most = a;
      noticing = `\nnoticing ${w.players[id].name} ${Math.round(a * 100)}%`;
    }
    return `${p.name} · ${goal}\n${wep}${want} H${Math.ceil(p.health)} A${Math.ceil(p.armour)}${p.shield > 0 ? ` S${Math.ceil(p.shield)}` : ''}${sees}${line3}${noticing}`;
  }

  private drawHitboxes(w: World, alpha: number): void {
    const L = this.dyn;
    const body = { pos: { x: 0, y: 0, z: 0 }, height: 0 };
    for (const p of w.players) {
      if (!p.alive) continue;
      body.pos.x = lerp(p.prevPos.x, p.pos.x, alpha);
      body.pos.y = lerp(p.prevPos.y, p.pos.y, alpha);
      body.pos.z = lerp(p.prevPos.z, p.pos.z, alpha);
      body.height = p.height;
      const t = torsoBox(body);
      L.color(TEAM[p.team]).box(t.min.x, t.min.y, t.min.z, t.max.x, t.max.y, t.max.z);
      const h = headBox(body);
      L.color(C.head).box(h.min.x, h.min.y, h.min.z, h.max.x, h.max.y, h.max.z);
    }
    for (const pr of w.projectiles) {
      const x = lerp(pr.prev.x, pr.pos.x, alpha);
      const y = lerp(pr.prev.y, pr.pos.y, alpha);
      const z = lerp(pr.prev.z, pr.pos.z, alpha);
      const emp = pr.kind === 'emp';
      // The projectile is a point; frames count as hit within PROJECTILE_PAD of their box.
      L.color(C.proj).cross(x, y, z, 0.25);
      L.circle(x, y, z, RADIUS + PROJECTILE_PAD, 'y', 10);
      L.color(emp ? C.emp : C.blast, 0.35).circle(x, y, z, blastOf(pr.kind).radius, 'y', 32);
      L.color(TEAM[pr.team], 0.6).seg(x, y, z, x - pr.vel.x * 0.05, y - pr.vel.y * 0.05, z - pr.vel.z * 0.05);
    }
    for (const b of this.blasts) {
      const age = this.clock - b.t;
      if (age > BLAST_LIFE) continue;
      const k = 1 - age / BLAST_LIFE;
      L.color(b.emp ? C.emp : C.blast, k);
      L.circle(b.x, b.y, b.z, b.r, 'y', 32);
      L.circle(b.x, b.y, b.z, b.r, 'x', 32);
      L.circle(b.x, b.y, b.z, b.r, 'z', 32);
    }
    for (const t of this.tracers) {
      const age = this.clock - t.t;
      if (age > TRACER_LIFE) continue;
      L.color(TEAM[t.team], 1 - age / TRACER_LIFE).segFade(t.ax, t.ay, t.az, t.bx, t.by, t.bz, 1);
      L.cross(t.bx, t.by, t.bz, 0.08);
    }
  }

  private drawPickups(w: World): void {
    if (this.pickupWorld !== w) {
      this.pickupWorld = w;
      this.pickupUp = w.pickups.map(() => w.time);
    }
    const L = this.dyn;
    w.pickups.forEach((pk, i) => {
      const p = pk.def.pos;
      if (!pk.available) this.pickupUp[i] = -1;
      else if (this.pickupUp[i] < 0) this.pickupUp[i] = w.time;
      // The pickup trigger: within 1.1 m across, -0.6..+1.6 m up (world.ts stepPickups).
      L.color(pk.available ? 0x80ff90 : 0x777777, pk.available ? 0.8 : 0.5).circle(p.x, p.y + 0.05, p.z, 1.1, 'y', 20);
      this.label(p.x, p.y + 1.6, p.z, pk.available ? 'pk' : 'pk wait', () =>
        pk.available ? `${pk.def.kind} ✓ up ${(w.time - this.pickupUp[i]).toFixed(0)}s` : `${pk.def.kind} ${pk.timer.toFixed(1)}s`,
      );
    });
  }

  private updateLegend(match: Match): void {
    const rows: string[] = [];
    const key = (c: number, t: string) => `<span class="k"><b style="background:${hex(c)}"></b>${t}</span>`;
    if (on.nav) {
      rows.push(`<div class="h">NAV · ${this.navStats}</div>`);
      rows.push(key(C.walk, 'walk') + key(C.jump, 'jump') + key(C.drop, 'drop') + key(C.pad, 'pad') + key(C.dead, 'unreachable') + key(C.path, 'selected path'));
    }
    if (on.bots) {
      const sel = this.selected >= 0 ? match.world.players[this.selected]?.name : '';
      rows.push(`<div class="h">BOTS · selected: ${sel || '— (aim at a bot)'}</div>`);
      rows.push(key(C.target, 'target') + key(C.goal, 'move goal') + key(C.sees, 'sees / noticing') + key(C.hears, 'hears') + key(C.known, 'last known') + key(C.fov, `view ±${BOT_FOV_DEG}°`));
    }
    if (on.hitboxes) rows.push('<div class="h">HITBOXES</div>' + key(C.head, 'head') + key(TEAM[0], 'body/shots (team)') + key(C.blast, 'Hydra radius') + key(C.emp, 'EMP radius'));
    const html = rows.join('');
    this.legendEl.style.display = html ? '' : 'none';
    if (this.legendEl.innerHTML !== html) this.legendEl.innerHTML = html;
  }

  private updatePerf(match: Match, dt: number): void {
    this.workMsSum += performance.now() - this.frameT0;
    this.perfT -= dt;
    if (this.perfT > 0) return;
    this.perfT = 0.25;
    const info = this.renderer.gl.info;
    const w = match.world;
    const n = Math.max(1, this.frames);
    const fps = this.frameMsSum > 0 ? (1000 * this.frames) / this.frameMsSum : 0;
    const alive = w.players.filter((p) => p.alive).length;
    const tri = info.render.triangles;
    this.perfEl.textContent =
      `FPS ${fps.toFixed(0).padStart(3)}  frame ${(this.frameMsSum / n).toFixed(1)} ms (max ${this.frameMsMax.toFixed(1)})\n` +
      `work ${(this.workMsSum / n).toFixed(1)} ms/frame (sim + render)\n` +
      `sim ${this.simTicks ? ((this.simMsSum / this.simTicks) * 1000).toFixed(0) : '–'} µs/tick · ${(this.simTicks / n).toFixed(2)} ticks/frame\n` +
      `draw ${info.render.calls} calls · ${tri > 1e6 ? (tri / 1e6).toFixed(2) + 'M' : (tri / 1e3).toFixed(0) + 'k'} tris · ${info.render.lines} lines\n` +
      `mem ${info.memory.geometries} geo · ${info.memory.textures} tex\n` +
      `frames ${alive}/${w.players.length} alive · ${w.projectiles.length} proj · t ${w.time.toFixed(0)}s`;
    this.frames = 0;
    this.frameMsSum = 0;
    this.frameMsMax = 0;
    this.workMsSum = 0;
    this.simMsSum = 0;
    this.simTicks = 0;
  }
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
