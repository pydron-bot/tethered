// The dev panel's sim clock: time scale, pause and single-step on top of the
// fixed 60 Hz tick. The sim itself never changes: slow motion just runs fewer
// ticks per real second, fast-forward more (capped per frame), so a match is
// the same tick for tick at any speed.

import { TICK } from '../sim/world.ts';

/** The speeds the Match tab offers. */
export const TIME_SCALES = [0.1, 0.25, 0.5, 1, 2, 4] as const;

export interface SimClock {
  /** Sim time owed (s), less than one tick after a frame unless capped. */
  acc: number;
  /** Sim seconds per real second. */
  scale: number;
  /** Sim paused (dev): only queued single steps run. */
  paused: boolean;
  /** Single ticks queued while paused (the `.` key). */
  pending: number;
}

export function newClock(): SimClock {
  return { acc: 0, scale: 1, paused: false, pending: 0 };
}

/** Most ticks one frame may run at this scale (6 at 1×, as before; more when fast-forwarding). */
export function maxSteps(scale: number): number {
  return Math.ceil(6 * Math.max(1, scale));
}

/**
 * How many ticks to run this frame for `dt` real seconds. Advances the clock.
 * When the cap is hit the debt is dropped (a slow frame doesn't snowball).
 */
export function stepsFor(c: SimClock, dt: number, tick = TICK): number {
  if (c.paused) {
    const n = Math.min(c.pending, maxSteps(1));
    c.pending -= n;
    return n;
  }
  c.pending = 0;
  c.acc += dt * c.scale;
  const max = maxSteps(c.scale);
  let n = 0;
  while (c.acc >= tick && n < max) {
    c.acc -= tick;
    n++;
  }
  if (n === max) c.acc = 0;
  return n;
}
