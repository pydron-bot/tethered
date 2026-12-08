// Frame movement and collision against the map's boxes. Shared by the match
// simulation and by the bot navigation builder (which test-walks links with
// exactly the same rules, so bots never plan a route they can't move along).

import type { GameMap, MapBox } from './map.ts';
import { boxesOverlap, clamp, rayBox, type Box, type V3, type RayHit } from './math.ts';
import { heightAt, rayTerrain, TERRAIN, type Terrain } from './terrain.ts';

export const RADIUS = 0.4;
export const HEIGHT = 1.8;
export const CROUCH_HEIGHT = 1.2;
export const EYE = 1.6;
export const CROUCH_EYE = 1.05;
export const STEP = 0.55;

/**
 * Movement tuning. One mutable object so the dev tuning panel (src/sim/tuning.ts)
 * can change it live; read the fields at use, never copy them into module consts.
 */
// Pace (0.16): about 13% calmer than the UT-speed original (run 9, dodge 13, slide 11.5).
// Jump height and gravity are unchanged, so every ledge and gap that was reachable still is.
export const MOVE = {
  gravity: 20,
  run: 7.8,
  crouchSpeed: 3.5,
  groundAccel: 60,
  airControl: 2,
  jump: 7.2,
  dodge: 11.3,
  dodgeUp: 5.5,
  wallDodge: 10.4,
  wallDodgeUp: 6.5,
  dodgeRecover: 0.3,
  slideTime: 0.7,
  slideMinSpeed: 6,
  slideSpeed: 10,
  /** Slide friction (1/s): a slide carries most of its speed to the end. */
  slideFriction: 0.6,
  /** Slides steer a little towards the stick (rad/s) without gaining speed. */
  slideSteer: 1.6,
  /** Ground acceleration while crouched: slow enough that a slide eases out instead of stopping dead. */
  crouchAccel: 28,
  /** Speed above run speed (dodges, slides, knockback) bleeds off this slowly in the air (m/s²). */
  airDrag: 1.5,
  /** A jump pressed this long before landing still happens on landing. */
  jumpBuffer: 0.12,
  /** ...and you can still jump this long after running off a ledge. */
  coyoteTime: 0.1,
  /** How close a wall must be (beyond your radius) to wall-dodge off it. */
  wallDodgeReach: 0.55,
};

export interface Body {
  pos: V3; // feet centre
  vel: V3;
  onGround: boolean;
  height: number;
  /** Collision half-width (default RADIUS; vehicles are wider). */
  radius?: number;
}

export function bodyBox(pos: V3, height: number, r = RADIUS): Box {
  return {
    min: { x: pos.x - r, y: pos.y, z: pos.z - r },
    max: { x: pos.x + r, y: pos.y + height, z: pos.z + r },
  };
}

const CELL = 4;

/**
 * A shield gate (attack/defend maps): while closed it stops shots for everyone
 * and frames of every team but `pass` (the defenders walk through their own shields).
 */
export interface Gate extends MapBox {
  closed: boolean;
  pass: number;
}

export class Collider {
  readonly boxes: MapBox[];
  /** Shield gates (World sets them for attack/defend maps; the nav builder leaves them out, i.e. open). */
  gates: Gate[] = [];
  /** Team of the frame being moved right now (gates let their own team through); -1: every closed gate blocks. */
  mover = -1;
  // Broadphase: boxes bucketed by 4 m ground cells.
  private cells = new Map<number, number[]>();
  private stamp: Uint32Array;
  private stampN = 0;

  /** Heightfield ground (terrain.ts), if the map has one. Boxes sit on it. */
  readonly terrain: Terrain | null;

  constructor(map: GameMap) {
    this.boxes = map.boxes;
    this.terrain = map.terrain ?? null;
    this.stamp = new Uint32Array(this.boxes.length);
    this.boxes.forEach((b, i) => {
      for (let ix = Math.floor(b.min.x / CELL); ix <= Math.floor(b.max.x / CELL); ix++) {
        for (let iz = Math.floor(b.min.z / CELL); iz <= Math.floor(b.max.z / CELL); iz++) {
          const k = key(ix, iz);
          let list = this.cells.get(k);
          if (!list) this.cells.set(k, (list = []));
          list.push(i);
        }
      }
    });
  }

  /** Boxes whose ground cells touch b (a superset of the overlapping ones). */
  near(b: Box): MapBox[] {
    const out: MapBox[] = [];
    const s = ++this.stampN;
    for (let ix = Math.floor(b.min.x / CELL); ix <= Math.floor(b.max.x / CELL); ix++) {
      for (let iz = Math.floor(b.min.z / CELL); iz <= Math.floor(b.max.z / CELL); iz++) {
        const list = this.cells.get(key(ix, iz));
        if (!list) continue;
        for (const i of list) {
          if (this.stamp[i] === s) continue;
          this.stamp[i] = s;
          out.push(this.boxes[i]);
        }
      }
    }
    return out;
  }

  overlaps(b: Box): MapBox | null {
    for (const m of this.near(b)) if (boxesOverlap(b, m)) return m;
    for (const g of this.gates) if (g.closed && g.pass !== this.mover && boxesOverlap(b, g)) return g;
    return null;
  }

  /** Nearest box (or closed gate) hit along a ray (unit dir) within maxT. */
  ray(o: V3, d: V3, maxT: number): RayHit | null {
    let best: RayHit | null = null;
    for (const m of this.boxes) {
      const h = rayBox(o, d, m, best ? best.t : maxT);
      if (h && (!best || h.t < best.t)) best = h;
    }
    for (const g of this.gates) {
      if (!g.closed) continue;
      const h = rayBox(o, d, g, best ? best.t : maxT);
      if (h && (!best || h.t < best.t)) best = h;
    }
    if (this.terrain) {
      const h = rayTerrain(this.terrain, o, d, best ? best.t : maxT);
      if (h && (!best || h.t < best.t)) best = h;
    }
    return best;
  }

  /** True if nothing blocks the segment a→b. */
  clear(a: V3, b: V3): boolean {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const l = Math.hypot(dx, dy, dz);
    if (l < 1e-6) return true;
    return this.ray(a, { x: dx / l, y: dy / l, z: dz / l }, l) === null;
  }

  /** Highest box top under the footprint, between y-down and y (or null). */
  groundBelow(pos: V3, down: number): number | null {
    const probe = bodyBox({ x: pos.x, y: pos.y - down, z: pos.z }, down + 0.01);
    let top: number | null = null;
    for (const m of this.near(probe)) {
      if (boxesOverlap(probe, m) && m.max.y <= pos.y + 0.01 && (top === null || m.max.y > top)) top = m.max.y;
    }
    if (this.terrain) {
      const g = heightAt(this.terrain, pos.x, pos.z);
      if (g <= pos.y + 0.01 && g >= pos.y - down - 0.01 && (top === null || g > top)) top = g;
    }
    return top;
  }

  /**
   * Move a body by its velocity for dt with collision, step-up and ground snap.
   * Returns whether a wall was hit horizontally.
   */
  move(body: Body, dt: number): boolean {
    const speed = Math.hypot(body.vel.x, body.vel.y, body.vel.z);
    const n = Math.max(1, Math.ceil((speed * dt) / 0.15));
    const h = dt / n;
    let hitWall = false;
    const r = body.radius ?? RADIUS;
    const wasGround = body.onGround;
    body.onGround = false;
    for (let i = 0; i < n; i++) {
      for (const axis of ['x', 'z'] as const) {
        const dv = body.vel[axis] * h;
        if (dv === 0) continue;
        body.pos[axis] += dv;
        if (this.overlaps(bodyBox(body.pos, body.height, r))) {
          // Try stepping up onto it. In the air this is a ledge catch: clipping the
          // lip of a step or crate with your feet lifts you onto it instead of
          // killing your speed against its edge.
          let stepped = false;
          const grounded = wasGround || body.onGround;
          const up = { x: body.pos.x, y: body.pos.y + STEP, z: body.pos.z };
          if (!this.overlaps(bodyBox(up, body.height, r))) {
            const g = this.groundBelow(up, STEP);
            if (g !== null && g > body.pos.y) {
              body.pos.y = g;
              stepped = true;
              if (grounded || body.vel.y <= 0) {
                body.onGround = true;
                if (body.vel.y < 0) body.vel.y = 0;
              }
            }
          }
          if (!stepped) {
            body.pos[axis] -= dv;
            body.vel[axis] = 0;
            hitWall = true;
            continue;
          }
        }
        // Terrain: walk up a slope that isn't too steep; a steeper one stops you like a wall.
        if (this.terrain) {
          const g = heightAt(this.terrain, body.pos.x, body.pos.z);
          if (g > body.pos.y) {
            const rise = g - body.pos.y;
            if (rise <= Math.abs(dv) * TERRAIN.maxSlope + 0.03 && !this.overlaps(bodyBox({ x: body.pos.x, y: g, z: body.pos.z }, body.height, r))) {
              body.pos.y = g;
              if (wasGround || body.onGround || body.vel.y <= 0) {
                body.onGround = true;
                if (body.vel.y < 0) body.vel.y = 0;
              }
            } else {
              body.pos[axis] -= dv;
              body.vel[axis] = 0;
              hitWall = true;
            }
          }
        }
      }
      const dy = body.vel.y * h;
      body.pos.y += dy;
      const hit = this.overlaps(bodyBox(body.pos, body.height, r));
      if (hit) {
        if (dy <= 0) {
          // Land on the highest top we're overlapping.
          let top = hit.max.y;
          const bb = bodyBox(body.pos, body.height, r);
          for (const m of this.near(bb)) if (boxesOverlap(bb, m) && m.max.y > top) top = m.max.y;
          body.pos.y = top;
          body.vel.y = 0;
          body.onGround = true;
        } else {
          body.pos.y -= dy;
          body.vel.y = 0;
        }
      }
      if (this.terrain) {
        const g = heightAt(this.terrain, body.pos.x, body.pos.z);
        if (body.pos.y < g) {
          body.pos.y = g;
          if (body.vel.y < 0) body.vel.y = 0;
          body.onGround = true;
        }
      }
    }
    // Stay glued to the ground walking down steps/slight drops.
    if (!body.onGround && wasGround && body.vel.y <= 0) {
      const g = this.groundBelow(body.pos, STEP);
      if (g !== null) {
        body.pos.y = g;
        body.vel.y = 0;
        body.onGround = true;
      }
    }
    if (!body.onGround) {
      const g = this.groundBelow(body.pos, 0.02);
      if (g !== null && body.vel.y <= 0) body.onGround = true;
    }
    return hitWall;
  }

  /** Is there a wall within `reach` of the body in direction (dx,dz)? */
  wallNear(pos: V3, height: number, dx: number, dz: number, reach = MOVE.wallDodgeReach): boolean {
    const p = { x: pos.x + dx * reach, y: pos.y + 0.2, z: pos.z + dz * reach };
    return this.overlaps(bodyBox(p, height - 0.4)) !== null;
  }
}

function key(ix: number, iz: number): number {
  return (ix + 512) * 1024 + (iz + 512);
}

/**
 * Steer horizontal velocity towards a wish velocity: snappy on the ground,
 * limited air control. In the air, speed above run speed (a dodge, a slide
 * jump) only bleeds off by MOVE.airDrag unless you steer against your motion, so
 * holding a direction never brakes you.
 */
export function accelerate(body: Body, wishX: number, wishZ: number, dt: number, sliding: boolean, accel = MOVE.groundAccel): void {
  if (body.onGround && !sliding) {
    const dx = wishX - body.vel.x;
    const dz = wishZ - body.vel.z;
    const d = Math.hypot(dx, dz);
    const step = accel * dt;
    if (d <= step) {
      body.vel.x = wishX;
      body.vel.z = wishZ;
    } else {
      body.vel.x += (dx / d) * step;
      body.vel.z += (dz / d) * step;
    }
  } else if (sliding) {
    const f = Math.max(0, 1 - MOVE.slideFriction * dt);
    body.vel.x *= f;
    body.vel.z *= f;
    // Lean into the slide: turn towards the stick, keeping speed.
    if (wishX !== 0 || wishZ !== 0) {
      const sp = Math.hypot(body.vel.x, body.vel.z);
      if (sp > 0.5) {
        const cur = Math.atan2(body.vel.x, body.vel.z);
        let diff = Math.atan2(wishX, wishZ) - cur;
        diff = Math.atan2(Math.sin(diff), Math.cos(diff));
        if (Math.abs(diff) < Math.PI * 0.6) {
          const a = cur + clamp(diff, -MOVE.slideSteer * dt, MOVE.slideSteer * dt);
          body.vel.x = Math.sin(a) * sp;
          body.vel.z = Math.cos(a) * sp;
        }
      }
    }
  } else if (wishX !== 0 || wishZ !== 0) {
    const k = clamp(MOVE.airControl * dt, 0, 1);
    const sp0 = Math.hypot(body.vel.x, body.vel.z);
    body.vel.x += (wishX - body.vel.x) * k;
    body.vel.z += (wishZ - body.vel.z) * k;
    if (sp0 > MOVE.run && wishX * body.vel.x + wishZ * body.vel.z > 0) {
      const sp = Math.hypot(body.vel.x, body.vel.z);
      const keep = Math.max(MOVE.run, sp0 - MOVE.airDrag * dt);
      if (sp < keep && sp > 1e-6) {
        body.vel.x *= keep / sp;
        body.vel.z *= keep / sp;
      }
    }
  }
}

/** Apply a jump pad if standing on one. Returns true if launched. */
export function applyPads(map: GameMap, body: Body): boolean {
  if (!body.onGround) return false;
  for (const p of map.pads) {
    const z = p.zone;
    const q = body.pos;
    if (q.x >= z.min.x && q.x <= z.max.x && q.z >= z.min.z && q.z <= z.max.z && q.y >= z.min.y && q.y <= z.max.y) {
      body.vel.x = p.launch.x;
      body.vel.y = p.launch.y;
      body.vel.z = p.launch.z;
      body.onGround = false;
      return true;
    }
  }
  return false;
}
