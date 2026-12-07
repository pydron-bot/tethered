// In-game developer panel: live tuning, match / time controls and cheats.
// F1 or ` toggles it (play, pause and watch); `?dev` opens it at start.
//
// Other dev tools add their own controls without editing this file:
//
//   import { devPanel } from './dev/panel.ts';
//   devPanel.addSection('Overlays', (body, host) => {
//     body.append(checkbox('Nav graph', () => on, (v) => (on = v)).root);
//     return () => { /* optional: called ~5×/s while the panel is open */ };
//   }, { tab: 'Debug' });
//
// Sections can be added at any time (before or after the panel is built).

import type { PerspectiveCamera } from 'three';
import type { MatchOptions } from '../sim/match.ts';
import type { Match } from '../sim/match.ts';
import { diffTuning, getValue, TUNABLES, type Overrides } from '../sim/tuning.ts';
import type { Cheats } from '../sim/world.ts';
import { CHEAT_KEYS, syncCheats } from './cheats.ts';
import { buildCheatsTab } from './cheatsui.ts';
import { FreeCam } from './freecam.ts';
import { buildMatchTab } from './matchui.ts';
import './panel.css';
import { needsRestart } from './presets.ts';
import { newClock, type SimClock } from './timestep.ts';
import { buildTuningTab } from './tuningui.ts';
import { el } from './ui.ts';

/** What the panel needs from the game (main.ts implements it). */
export interface DevHost {
  readonly match: Match;
  readonly state: 'menu' | 'playing' | 'paused' | 'watch';
  /** The human's player id, or -1 (menu / watch mode). */
  readonly me: number;
  readonly camera: PerspectiveCamera;
  readonly canvas: HTMLCanvasElement;
  /** How the current match was made (Restart uses these). */
  readonly options: MatchOptions;
  /** Start a new match: humanTeam >= 0 plays it, -1 spectates (watch mode). */
  newMatch(o: MatchOptions): void;
  /** The panel opened or closed: free the mouse / lock it again when playing. */
  panelOpened(open: boolean): void;
}

/** Builds a section's contents; may return an update function, called ~5×/s while the panel is open. */
export type SectionBuild = (body: HTMLElement, host: DevHost) => void | (() => void);

interface Section {
  title: string;
  build: SectionBuild;
  tab: string;
  open: boolean;
  update?: () => void;
  built: boolean;
}

class DevPanel {
  /** Sim clock: time scale, pause, single step (main.ts's loop runs off it). */
  readonly clock: SimClock = newClock();
  /** Cheats wanted for the human (re-applied to each new match's human frame). */
  readonly cheats: Cheats = { god: false, infiniteAmmo: false, noclip: false, ignored: false };
  freezeBots = false;
  freecam: FreeCam | null = null;
  host: DevHost | null = null;
  isOpen = false;
  /** Refresh the DEV marker on the next frame (something changed). */
  markDirty = true;
  /** The restart-only tunables (needsRestart) as they were when the current match was built. */
  builtWith: Overrides = {};
  private lastMatch: Match | null = null;

  private root: HTMLDivElement | null = null;
  private tabBar: HTMLDivElement | null = null;
  private tabBodies = new Map<string, HTMLDivElement>();
  private activeTab = 'Tuning';
  private sections: Section[] = [];
  private updates: (() => void)[] = [];
  private updT = 0;
  private marker: HTMLDivElement | null = null;
  private tuned = 0;
  private markT = 0;
  /** Teleport-by-click armed: the next click on the view picks the point. */
  pick: ((x: number, y: number) => void) | null = null;

  /** Hook the panel to the game. Call once at boot; opens it if the URL has ?dev. */
  attach(host: DevHost): void {
    this.host = host;
    this.freecam = new FreeCam(host.canvas);
    this.marker = el('div', { class: 'dv-marker hidden' });
    document.body.append(this.marker);
    window.addEventListener('keydown', (e) => this.onKey(e, true), true);
    window.addEventListener('keyup', (e) => this.onKey(e, false), true);
    host.canvas.addEventListener('click', (e) => {
      if (!this.pick) return;
      const f = this.pick;
      this.pick = null;
      document.body.classList.remove('dv-picking');
      f(e.clientX, e.clientY);
    });
    if (new URLSearchParams(location.search).has('dev')) this.setOpen(true);
  }

  /** Add a tab (or get it if it exists). Returns its body element. */
  addTab(name: string): HTMLDivElement {
    let body = this.tabBodies.get(name);
    if (body) return body;
    body = el('div', { class: 'dv-tab hidden' });
    this.tabBodies.set(name, body);
    if (this.root) this.mountTab(name, body);
    return body;
  }

  /**
   * Add a collapsible section to a tab (default "Debug", created on demand).
   * `build(body, host)` runs when the panel is first shown (or right away if it already was).
   */
  addSection(title: string, build: SectionBuild, opts: { tab?: string; open?: boolean } = {}): void {
    const s: Section = { title, build, tab: opts.tab ?? 'Debug', open: opts.open ?? true, built: false };
    this.sections.push(s);
    if (this.root) this.buildSection(s);
  }

  toggle(): void {
    this.setOpen(!this.isOpen);
  }

  setOpen(open: boolean): void {
    if (!this.host || open === this.isOpen) return;
    if (open && !this.root) this.build();
    this.isOpen = open;
    this.root!.classList.toggle('hidden', !open);
    document.body.classList.toggle('dev-open', open);
    if (!open) {
      this.pick = null;
      document.body.classList.remove('dv-picking');
    }
    this.host.panelOpened(open);
    if (open) this.refresh();
  }

  /** Free camera on/off (starts from wherever the game camera is). */
  setFreecam(on: boolean): void {
    if (!this.freecam || !this.host) return;
    if (on) this.freecam.enable(this.host.camera);
    else this.freecam.disable();
  }

  /** Anything that makes this not a normal session (drives the DEV marker). */
  status(): string[] {
    const out: string[] = [];
    if (this.tuned) out.push(`${this.tuned} tuned`);
    const c = this.cheats;
    if (c.god) out.push('god');
    if (c.infiniteAmmo) out.push('inf ammo');
    if (c.noclip) out.push('noclip');
    if (c.ignored) out.push('ignored');
    if (this.freezeBots) out.push('bots frozen');
    if (this.freecam?.on) out.push('free cam');
    if (this.clock.scale !== 1) out.push(`${this.clock.scale}×`);
    if (this.clock.paused) out.push('paused');
    return out;
  }

  /** Once per rendered frame, before the sim steps (real seconds). */
  frame(dt: number): void {
    const h = this.host;
    if (!h) return;
    const w = h.match.world;
    if (h.match !== this.lastMatch) {
      this.lastMatch = h.match;
      this.builtWith = Object.fromEntries(TUNABLES.filter((t) => needsRestart(t.path)).map((t) => [t.path, getValue(t.path)!]));
    }
    // Cheats follow the human into every new match; frozen bots too.
    if (h.me >= 0) syncCheats(w.players[h.me], this.cheats);
    w.dev.freezeBots = this.freezeBots;
    this.freecam?.update(dt);

    this.markT -= dt;
    if (this.markT <= 0 || this.markDirty) {
      this.markT = 0.5;
      this.tuned = Object.keys(diffTuning()).length;
      this.markDirty = false;
      const st = this.status();
      this.marker!.classList.toggle('hidden', st.length === 0);
      document.body.classList.toggle('dv-marked', st.length > 0);
      this.marker!.textContent = st.length ? `DEV · ${st.join(' · ')}` : '';
    }
    if (this.isOpen) {
      this.updT -= dt;
      if (this.updT <= 0) {
        this.updT = 0.2;
        this.refresh();
      }
    }
  }

  /** Any cheat on for the human right now? */
  anyCheat(): boolean {
    return CHEAT_KEYS.some((k) => this.cheats[k]);
  }

  // ------------------------------------------------------------------ build

  private refresh(): void {
    for (const u of this.updates) u();
    for (const s of this.sections) s.update?.();
  }

  private build(): void {
    const h = this.host!;
    const root = el('div', { class: 'dv-panel hidden' });
    const head = el('div', { class: 'dv-head' }, el('b', { text: 'DEV' }), el('span', { class: 'dv-keys', text: 'F1 / ` close · . step' }));
    this.tabBar = el('div', { class: 'dv-tabs' });
    root.append(head, this.tabBar);
    // Keep the game from seeing clicks/keys meant for the panel.
    root.addEventListener('mousedown', (e) => e.stopPropagation());
    root.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
    this.root = root;
    document.body.append(root);
    for (const name of ['Tuning', 'Match', 'Cheats']) this.addTab(name);
    for (const [name, body] of this.tabBodies) this.mountTab(name, body);
    this.updates.push(buildTuningTab(this, this.tabBodies.get('Tuning')!));
    this.updates.push(buildMatchTab(this, h, this.tabBodies.get('Match')!));
    this.updates.push(buildCheatsTab(this, h, this.tabBodies.get('Cheats')!));
    for (const s of this.sections) this.buildSection(s);
    this.showTab(this.activeTab);
  }

  private mountTab(name: string, body: HTMLDivElement): void {
    if (body.isConnected) return;
    const b = el('button', { text: name });
    b.type = 'button';
    b.dataset.tab = name;
    b.addEventListener('click', () => this.showTab(name));
    this.tabBar!.append(b);
    this.root!.append(body);
  }

  private showTab(name: string): void {
    this.activeTab = name;
    for (const [n, body] of this.tabBodies) body.classList.toggle('hidden', n !== name);
    this.tabBar!.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  }

  private buildSection(s: Section): void {
    if (s.built) return;
    s.built = true;
    const body = this.addTab(s.tab);
    const det = el('details', { class: 'dv-sec' });
    det.open = s.open;
    const inner = el('div', { class: 'dv-sec-body' });
    det.append(el('summary', { text: s.title }), inner);
    body.append(det);
    const u = s.build(inner, this.host!);
    if (u) s.update = u;
  }

  private onKey(e: KeyboardEvent, down: boolean): void {
    if (e.code === 'F1' || e.code === 'Backquote') {
      e.preventDefault();
      e.stopPropagation();
      if (down && !e.repeat) this.toggle();
      return;
    }
    const t = e.target as HTMLElement | null;
    if (t && this.root?.contains(t) && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) {
      // Typing in the panel: not for the game.
      e.stopPropagation();
      return;
    }
    if (down && e.code === 'Period' && this.clock.paused) {
      this.clock.pending++;
      e.stopPropagation();
      return;
    }
    if (this.freecam?.key(e.code, down)) {
      e.preventDefault();
      e.stopPropagation();
    }
  }
}

/** The one dev panel (main.ts attaches it at boot). */
export const devPanel = new DevPanel();
export type { DevPanel };
