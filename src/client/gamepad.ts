// Game controllers (the browser Gamepad API, "standard" mapping: Xbox / PlayStation
// layouts). Pad reads the first connected controller once per rendered frame and
// keeps held / pressed / released state; the helpers turn sticks into movement,
// look and dodge directions. No DOM here: the source of pads is injected, so the
// maths runs in tests.

import { clamp } from '../sim/math.ts';

/** Standard-mapping button indices. */
export const BTN = {
  A: 0,
  B: 1,
  X: 2,
  Y: 3,
  LB: 4,
  RB: 5,
  LT: 6,
  RT: 7,
  Back: 8,
  Start: 9,
  LS: 10,
  RS: 11,
  Up: 12,
  Down: 13,
  Left: 14,
  Right: 15,
} as const;

/** Stick and trigger feel. */
export const PAD = {
  /** Radial dead zones (stick drift); the rest of the throw is rescaled to 0..1. */
  moveDead: 0.2,
  lookDead: 0.14,
  /** Look response curve: deflection^curve, so small pushes aim finely. */
  curve: 2.2,
  /** Full-deflection turn speed (rad/s) at stick speed 1, and pitch speed. */
  yawSpeed: 3.4,
  pitchSpeed: 2.3,
  /** Holding the stick fully sideways ramps the turn up to × `boost` after `boostDelay` s, over `boostRamp` s. */
  boost: 1.7,
  boostDelay: 0.22,
  boostRamp: 0.3,
  /** Analog trigger travel that counts as pressed. */
  trigger: 0.35,
  /** A stick pushed this far counts as a direction for menus. */
  navPush: 0.6,
};

export interface Stick {
  x: number;
  y: number;
}

/** Radial dead zone: inside `dead` → 0; outside, rescaled so the edge of the dead zone is 0 and full throw is 1. */
export function radial(x: number, y: number, dead: number): Stick {
  const m = Math.hypot(x, y);
  if (m <= dead) return { x: 0, y: 0 };
  const k = Math.min(1, (m - dead) / (1 - dead)) / m;
  return { x: x * k, y: y * k };
}

/** Look rate from the right stick (after its dead zone): rad/s for yaw and pitch, with the response curve and turn boost. */
export function lookRate(s: Stick, boostT: number): { yaw: number; pitch: number } {
  const m = Math.hypot(s.x, s.y);
  if (m === 0) return { yaw: 0, pitch: 0 };
  const k = Math.pow(m, PAD.curve) / m;
  const boost = 1 + (PAD.boost - 1) * clamp((boostT - PAD.boostDelay) / PAD.boostRamp, 0, 1);
  return { yaw: s.x * k * PAD.yawSpeed * boost, pitch: s.y * k * PAD.pitchSpeed };
}

/** Is the stick held hard over sideways (what builds the turn boost)? */
export function turning(s: Stick): boolean {
  return Math.abs(s.x) > 0.9;
}

/** Dodge direction from the move stick (Dodge values: 1 forward, 2 back, 3 left, 4 right); a centred stick dodges forward. */
export function dodgeDir(s: Stick): number {
  if (Math.hypot(s.x, s.y) < 0.3) return 1;
  if (Math.abs(s.x) > Math.abs(s.y)) return s.x < 0 ? 3 : 4;
  return s.y > 0 ? 2 : 1;
}

/** What Pad reads: the shape of a browser Gamepad it needs. */
export interface PadLike {
  connected: boolean;
  mapping: string;
  axes: readonly number[];
  buttons: readonly { pressed: boolean; value: number }[];
}

export type PadSource = () => readonly (PadLike | null)[];

export class Pad {
  /** A controller is connected and has been seen (browsers hide pads until a button is pressed). */
  present = false;
  private cur: boolean[] = [];
  private prev: boolean[] = [];
  /** Buttons held when swallow() was called: ignored until let go (a menu press doesn't jump on arrival). */
  private eaten = new Set<number>();
  private axes: number[] = [0, 0, 0, 0];
  /** Buttons seen down by sample() since the last poll (a tap shorter than a slow frame still counts). */
  private latch: boolean[] = [];

  constructor(private source: PadSource) {}

  /**
   * Between frames (main.ts calls this on a fast timer): remember any button
   * seen down, so a press and release inside one long frame isn't lost.
   */
  sample(): void {
    const gp = this.find();
    if (!gp) return;
    gp.buttons.forEach((b, i) => {
      if (this.isDown(b, i)) this.latch[i] = true;
    });
  }

  private isDown(b: { pressed: boolean; value: number }, i: number): boolean {
    // Triggers are analog: pressed once pulled past PAD.trigger (a light touch doesn't fire).
    return (i === BTN.LT || i === BTN.RT) && typeof b.value === 'number' ? b.value > PAD.trigger : !!b.pressed;
  }

  private find(): PadLike | null {
    let pads: readonly (PadLike | null)[] = [];
    try {
      pads = this.source() ?? [];
    } catch {
      pads = [];
    }
    let gp: PadLike | null = null;
    for (const p of pads) {
      if (!p || !p.connected) continue;
      if (!gp || (p.mapping === 'standard' && gp.mapping !== 'standard')) gp = p;
    }
    return gp;
  }

  /** Read the controller (once per frame). False when none is connected. */
  poll(): boolean {
    const gp = this.find();
    this.prev = this.cur;
    const latch = this.latch;
    this.latch = [];
    if (!gp) {
      this.present = false;
      this.cur = [];
      this.axes = [0, 0, 0, 0];
      this.eaten.clear();
      return false;
    }
    this.present = true;
    // Down now, or down at some point since the last frame and not seen yet (the tap shows up for one frame).
    this.cur = gp.buttons.map((b, i) => this.isDown(b, i) || (!!latch[i] && !this.prev[i]));
    for (const b of [...this.eaten]) if (!this.cur[b]) this.eaten.delete(b);
    this.axes = [0, 1, 2, 3].map((i) => (Number.isFinite(gp.axes[i]) ? gp.axes[i] : 0));
    return true;
  }

  /** Held now. */
  down(b: number): boolean {
    return !!this.cur[b] && !this.eaten.has(b);
  }

  /** Went down this frame. */
  pressed(b: number): boolean {
    return !!this.cur[b] && !this.prev[b] && !this.eaten.has(b);
  }

  /** Came up this frame. */
  released(b: number): boolean {
    return !this.cur[b] && !!this.prev[b];
  }

  /** Any button pressed this frame, or a stick pushed well over (the player is using the pad). */
  active(): boolean {
    for (let i = 0; i < this.cur.length; i++) if (this.cur[i] && !this.prev[i]) return true;
    return Math.hypot(this.axes[0], this.axes[1]) > 0.5 || Math.hypot(this.axes[2], this.axes[3]) > 0.5;
  }

  /** Ignore everything held right now until it's released. */
  swallow(): void {
    for (let i = 0; i < this.cur.length; i++) if (this.cur[i]) this.eaten.add(i);
  }

  /** Left (0) or right (1) stick, raw (−1..1, +y = down). */
  raw(which: 0 | 1): Stick {
    return { x: this.axes[which * 2], y: this.axes[which * 2 + 1] };
  }

  /** Left stick with the movement dead zone. */
  move(): Stick {
    const r = this.raw(0);
    return radial(r.x, r.y, PAD.moveDead);
  }

  /** Right stick with the look dead zone. */
  look(): Stick {
    const r = this.raw(1);
    return radial(r.x, r.y, PAD.lookDead);
  }
}

/** Menu directions from the D-pad and left stick, with key-repeat while held. */
export class PadRepeat {
  private dir = '';
  private t = 0;

  /** The direction to act on this frame ('up' | 'down' | 'left' | 'right'), or ''. */
  step(pad: Pad, dt: number): string {
    const s = pad.raw(0);
    let d = '';
    if (pad.down(BTN.Up)) d = 'up';
    else if (pad.down(BTN.Down)) d = 'down';
    else if (pad.down(BTN.Left)) d = 'left';
    else if (pad.down(BTN.Right)) d = 'right';
    else if (Math.max(Math.abs(s.x), Math.abs(s.y)) > PAD.navPush) d = Math.abs(s.y) >= Math.abs(s.x) ? (s.y < 0 ? 'up' : 'down') : s.x < 0 ? 'left' : 'right';
    if (d !== this.dir) {
      this.dir = d;
      this.t = 0.4;
      return d;
    }
    if (!d) return '';
    this.t -= dt;
    if (this.t > 0) return '';
    this.t = 0.12;
    return d;
  }
}
