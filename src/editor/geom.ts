// Small pure helpers for the map designer: snapping, jump-pad flight
// prediction with the real movement code, height colours.

import type { GameMap, JumpPad } from '../sim/map.ts';
import type { V3 } from '../sim/math.ts';
import { Collider, HEIGHT, MOVE, type Body } from '../sim/physics.ts';

/** Snap to the nearest multiple of step (step <= 0: no snapping). */
export function snap(v: number, step: number): number {
  if (step <= 0) return v;
  const r = Math.round(v / step) * step;
  // Keep decimals clean (0.1 + 0.2 style noise).
  const out = Math.round(r * 1e6) / 1e6;
  return out === 0 ? 0 : out;
}

export interface Flight {
  /** Sampled positions (feet) every `dt` seconds from launch. */
  points: V3[];
  dt: number;
  /** Where it ends: landed on something, fell out of the world, or still flying after maxT. */
  end: 'landed' | 'fell' | 'timeout';
  land: V3;
  time: number;
  /** Highest point of the flight (feet). */
  apex: number;
}

/**
 * A frame standing still on the pad's centre gets launched: where does it go?
 * Uses the sim's own collision (Collider.move) and MOVE.gravity, no steering.
 */
export function padFlight(map: GameMap, pad: JumpPad, col: Collider = new Collider(map), maxT = 6): Flight {
  const c = { x: (pad.zone.min.x + pad.zone.max.x) / 2, z: (pad.zone.min.z + pad.zone.max.z) / 2 };
  const g = col.groundBelow({ x: c.x, y: pad.zone.max.y, z: c.z }, pad.zone.max.y - pad.zone.min.y + 0.5);
  const body: Body = { pos: { x: c.x, y: g ?? Math.max(0, pad.zone.min.y), z: c.z }, vel: { ...pad.launch }, onGround: false, height: HEIGHT };
  const dt = 1 / 60;
  const points: V3[] = [{ ...body.pos }];
  let apex = body.pos.y;
  let t = 0;
  for (; t < maxT; t += dt) {
    body.vel.y -= MOVE.gravity * dt;
    col.move(body, dt);
    points.push({ ...body.pos });
    apex = Math.max(apex, body.pos.y);
    if (body.pos.y < map.killY) return { points, dt, end: 'fell', land: { ...body.pos }, time: t, apex };
    if (body.onGround && t > 0.05) return { points, dt, end: 'landed', land: { ...body.pos }, time: t, apex };
  }
  return { points, dt, end: 'timeout', land: { ...body.pos }, time: t, apex };
}

/** Plan colour for a surface at height y (dark slate at 0 to warm amber high up). */
export function heightColor(y: number, alpha = 1): string {
  const stops: [number, [number, number, number]][] = [
    [-1, [26, 28, 34]],
    [0, [38, 42, 50]],
    [1.5, [46, 74, 86]],
    [3, [52, 104, 102]],
    [5, [110, 118, 64]],
    [7, [168, 120, 48]],
    [10, [196, 92, 52]],
    [14, [210, 70, 90]],
  ];
  let c = stops[stops.length - 1][1];
  for (let i = 0; i < stops.length - 1; i++) {
    const [y0, c0] = stops[i];
    const [y1, c1] = stops[i + 1];
    if (y <= y0) {
      c = c0;
      break;
    }
    if (y <= y1) {
      const t = (y - y0) / (y1 - y0);
      c = [c0[0] + (c1[0] - c0[0]) * t, c0[1] + (c1[1] - c0[1]) * t, c0[2] + (c1[2] - c0[2]) * t];
      break;
    }
  }
  return `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${alpha})`;
}

/** Short number for labels: 3, 2.5, 0.25. */
export function fmt(n: number, digits = 2): string {
  const s = n.toFixed(digits);
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}
