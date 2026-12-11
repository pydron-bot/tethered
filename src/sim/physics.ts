// Frame movement and collision against the map's boxes. Shared by the match
// simulation and by the bot navigation builder (which test-walks links with
// exactly the same rules, so bots never plan a route they can't move along).

import type { GameMap, MapBox } from './map.ts';
import { clamp, rayBox, rayBoxT, type Box, type V3, type RayHit } from './math.ts';
import { heightAt, rayTerrain, terrainBlocks, terrainMax, TERRAIN, type Terrain } from './terrain.ts';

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
  // Broadphase: dense flat 2D grid of 4 m ground cells.
  private grid: (Int32Array | null)[] = [];
  private gx0 = 0;
  private gz0 = 0;
  private gx1 = -1;
  private gz1 = -1;
  private gnx = 0;
  private gnz = 0;
  private stamp: Uint32Array;
  private stampN = 0;

  /** Heightfield ground (terrain.ts), if the map has one. Boxes sit on it. */
  readonly terrain: Terrain | null;
  private readonly terrainTop: number;

  constructor(map: GameMap) {
    this.boxes = map.boxes;
    this.terrain = map.terrain ?? null;
    this.terrainTop = this.terrain ? terrainMax(this.terrain) : -Infinity;
    this.stamp = new Uint32Array(this.boxes.length);
    if (!this.boxes.length) return;
    let gx0 = Infinity;
    let gz0 = Infinity;
    let gx1 = -Infinity;
    let gz1 = -Infinity;
    for (let i = 0; i < this.boxes.length; i++) {
      const b = this.boxes[i];
      const x0 = Math.floor(b.min.x / CELL);
      const x1 = Math.floor(b.max.x / CELL);
      const z0 = Math.floor(b.min.z / CELL);
      const z1 = Math.floor(b.max.z / CELL);
      if (x0 < gx0) gx0 = x0;
      if (x1 > gx1) gx1 = x1;
      if (z0 < gz0) gz0 = z0;
      if (z1 > gz1) gz1 = z1;
    }
    this.gx0 = gx0;
    this.gz0 = gz0;
    this.gx1 = gx1;
    this.gz1 = gz1;
    this.gnx = gx1 - gx0 + 1;
    this.gnz = gz1 - gz0 + 1;
    const tmp: (number[] | null)[] = new Array(this.gnx * this.gnz).fill(null);
    for (let i = 0; i < this.boxes.length; i++) {
      const b = this.boxes[i];
      const x0 = Math.floor(b.min.x / CELL) - gx0;
      const x1 = Math.floor(b.max.x / CELL) - gx0;
      const z0 = Math.floor(b.min.z / CELL) - gz0;
      const z1 = Math.floor(b.max.z / CELL) - gz0;
      for (let iz = z0; iz <= z1; iz++) {
        const row = iz * this.gnx;
        for (let ix = x0; ix <= x1; ix++) {
          let list = tmp[row + ix];
          if (!list) tmp[row + ix] = list = [];
          list.push(i);
        }
      }
    }
    this.grid = tmp.map((list) => (list ? Int32Array.from(list) : null));
  }

  private nextStamp(): number {
    let s = ++this.stampN;
    if (s === 0) {
      this.stamp.fill(0);
      s = this.stampN = 1;
    }
    return s;
  }

  /** Boxes whose ground cells touch b (a superset of the overlapping ones). */
  near(b: Box): MapBox[] {
    const out: MapBox[] = [];
    if (!this.gnx) return out;
    const x0 = Math.max(this.gx0, Math.floor(b.min.x / CELL));
    const x1 = Math.min(this.gx1, Math.floor(b.max.x / CELL));
    const z0 = Math.max(this.gz0, Math.floor(b.min.z / CELL));
    const z1 = Math.min(this.gz1, Math.floor(b.max.z / CELL));
    if (x0 > x1 || z0 > z1) return out;
    const s = this.nextStamp();
    const { grid, stamp, boxes, gx0, gz0, gnx } = this;
    for (let iz = z0; iz <= z1; iz++) {
      const row = (iz - gz0) * gnx;
      for (let ix = x0; ix <= x1; ix++) {
        const list = grid[row + (ix - gx0)];
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const i = list[k];
          if (stamp[i] === s) continue;
          stamp[i] = s;
          out.push(boxes[i]);
        }
      }
    }
    return out;
  }

  private overlapsAABB(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): MapBox | null {
    if (this.gnx) {
      const x0 = Math.max(this.gx0, Math.floor(minX / CELL));
      const x1 = Math.min(this.gx1, Math.floor(maxX / CELL));
      const z0 = Math.max(this.gz0, Math.floor(minZ / CELL));
      const z1 = Math.min(this.gz1, Math.floor(maxZ / CELL));
      if (x0 <= x1 && z0 <= z1) {
        const s = this.nextStamp();
        const { grid, stamp, boxes, gx0, gz0, gnx } = this;
        for (let iz = z0; iz <= z1; iz++) {
          const row = (iz - gz0) * gnx;
          for (let ix = x0; ix <= x1; ix++) {
            const list = grid[row + (ix - gx0)];
            if (!list) continue;
            for (let k = 0; k < list.length; k++) {
              const i = list[k];
              if (stamp[i] === s) continue;
              stamp[i] = s;
              const m = boxes[i];
              if (minX < m.max.x && maxX > m.min.x && minY < m.max.y && maxY > m.min.y && minZ < m.max.z && maxZ > m.min.z) return m;
            }
          }
        }
      }
    }
    const gates = this.gates;
    const mover = this.mover;
    for (let i = 0; i < gates.length; i++) {
      const g = gates[i];
      if (g.closed && g.pass !== mover && minX < g.max.x && maxX > g.min.x && minY < g.max.y && maxY > g.min.y && minZ < g.max.z && maxZ > g.min.z) return g;
    }
    return null;
  }

  overlaps(b: Box): MapBox | null {
    return this.overlapsAABB(b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z);
  }

  /** Nearest box (or closed gate) hit along a ray (unit dir) within maxT. */
  ray(o: V3, d: V3, maxT: number): RayHit | null {
    const ox = o.x;
    const oy = o.y;
    const oz = o.z;
    const dx = d.x;
    const dy = d.y;
    const dz = d.z;
    const invX = Math.abs(dx) < 1e-12 ? 0 : 1 / dx;
    const invY = Math.abs(dy) < 1e-12 ? 0 : 1 / dy;
    const invZ = Math.abs(dz) < 1e-12 ? 0 : 1 / dz;
    let bestT = maxT;
    let bestBox: Box | null = null;

    // Closed gates first (few): tightens bestT early.
    const gates = this.gates;
    for (let i = 0; i < gates.length; i++) {
      const g = gates[i];
      if (!g.closed) continue;
      const t = rayBoxT(ox, oy, oz, invX, invY, invZ, g.min.x, g.min.y, g.min.z, g.max.x, g.max.y, g.max.z, bestT);
      if (t >= 0 && (bestBox === null || t < bestT)) {
        bestT = t;
        bestBox = g;
      }
    }

    // 2D Amanatides-Woo DDA across the ground cell grid.
    if (this.gnx) {
      const wMinX = this.gx0 * CELL;
      const wMaxX = (this.gx1 + 1) * CELL;
      const wMinZ = this.gz0 * CELL;
      const wMaxZ = (this.gz1 + 1) * CELL;
      let tEnter = 0;
      let tExit = bestT;
      let inside = true;
      if (invX === 0) {
        if (ox < wMinX || ox > wMaxX) inside = false;
      } else {
        let t1 = (wMinX - ox) * invX;
        let t2 = (wMaxX - ox) * invX;
        if (t1 > t2) {
          const tmp = t1;
          t1 = t2;
          t2 = tmp;
        }
        if (t1 > tEnter) tEnter = t1;
        if (t2 < tExit) tExit = t2;
        if (tEnter > tExit) inside = false;
      }
      if (inside) {
        if (invZ === 0) {
          if (oz < wMinZ || oz > wMaxZ) inside = false;
        } else {
          let t1 = (wMinZ - oz) * invZ;
          let t2 = (wMaxZ - oz) * invZ;
          if (t1 > t2) {
            const tmp = t1;
            t1 = t2;
            t2 = tmp;
          }
          if (t1 > tEnter) tEnter = t1;
          if (t2 < tExit) tExit = t2;
          if (tEnter > tExit) inside = false;
        }
      }
      if (inside) {
        const { grid, stamp, boxes, gx0, gz0, gx1, gz1, gnx } = this;
        const s = this.nextStamp();
        let ix = Math.floor((ox + dx * tEnter) / CELL);
        let iz = Math.floor((oz + dz * tEnter) / CELL);
        if (ix < gx0) ix = gx0;
        else if (ix > gx1) ix = gx1;
        if (iz < gz0) iz = gz0;
        else if (iz > gz1) iz = gz1;

        if (invX === 0 && invZ === 0) {
          const list = grid[(iz - gz0) * gnx + (ix - gx0)];
          if (list) {
            for (let k = 0; k < list.length; k++) {
              const i = list[k];
              if (stamp[i] === s) continue;
              stamp[i] = s;
              const m = boxes[i];
              const t = rayBoxT(ox, oy, oz, invX, invY, invZ, m.min.x, m.min.y, m.min.z, m.max.x, m.max.y, m.max.z, bestT);
              if (t >= 0 && (bestBox === null || t < bestT)) {
                bestT = t;
                bestBox = m;
              }
            }
          }
        } else {
          const stepX = dx > 0 ? 1 : -1;
          const stepZ = dz > 0 ? 1 : -1;
          let tMaxX = invX === 0 ? Infinity : ((dx > 0 ? (ix + 1) * CELL : ix * CELL) - ox) * invX;
          let tMaxZ = invZ === 0 ? Infinity : ((dz > 0 ? (iz + 1) * CELL : iz * CELL) - oz) * invZ;
          const tDeltaX = invX === 0 ? Infinity : Math.abs(CELL * invX);
          const tDeltaZ = invZ === 0 ? Infinity : Math.abs(CELL * invZ);
          for (;;) {
            const list = grid[(iz - gz0) * gnx + (ix - gx0)];
            if (list) {
              for (let k = 0; k < list.length; k++) {
                const i = list[k];
                if (stamp[i] === s) continue;
                stamp[i] = s;
                const m = boxes[i];
                const t = rayBoxT(ox, oy, oz, invX, invY, invZ, m.min.x, m.min.y, m.min.z, m.max.x, m.max.y, m.max.z, bestT);
                if (t >= 0 && (bestBox === null || t < bestT)) {
                  bestT = t;
                  bestBox = m;
                }
              }
            }
            const tNext = tMaxX < tMaxZ ? tMaxX : tMaxZ;
            if (tNext > bestT || tNext > tExit) break;
            if (tMaxX < tMaxZ) {
              ix += stepX;
              tMaxX += tDeltaX;
              if (ix < gx0 || ix > gx1) break;
            } else {
              iz += stepZ;
              tMaxZ += tDeltaZ;
              if (iz < gz0 || iz > gz1) break;
            }
          }
        }
      }
    }

    let best: RayHit | null = bestBox ? rayBox(o, d, bestBox, maxT) : null;
    if (this.terrain) {
      const h = rayTerrain(this.terrain, o, d, best ? best.t : maxT, this.terrainTop);
      if (h && (!best || h.t < best.t)) best = h;
    }
    return best;
  }

  /** True if nothing blocks the segment a→b (early-exits on the first hit). */
  clear(a: V3, b: V3): boolean {
    const ox = a.x;
    const oy = a.y;
    const oz = a.z;
    const vx = b.x - ox;
    const vy = b.y - oy;
    const vz = b.z - oz;
    const l = Math.hypot(vx, vy, vz);
    if (l < 1e-6) return true;
    const dx = vx / l;
    const dy = vy / l;
    const dz = vz / l;
    const invX = Math.abs(dx) < 1e-12 ? 0 : 1 / dx;
    const invY = Math.abs(dy) < 1e-12 ? 0 : 1 / dy;
    const invZ = Math.abs(dz) < 1e-12 ? 0 : 1 / dz;

    const gates = this.gates;
    for (let i = 0; i < gates.length; i++) {
      const g = gates[i];
      if (!g.closed) continue;
      if (rayBoxT(ox, oy, oz, invX, invY, invZ, g.min.x, g.min.y, g.min.z, g.max.x, g.max.y, g.max.z, l) >= 0) return false;
    }

    if (this.gnx) {
      const wMinX = this.gx0 * CELL;
      const wMaxX = (this.gx1 + 1) * CELL;
      const wMinZ = this.gz0 * CELL;
      const wMaxZ = (this.gz1 + 1) * CELL;
      let tEnter = 0;
      let tExit = l;
      let inside = true;
      if (invX === 0) {
        if (ox < wMinX || ox > wMaxX) inside = false;
      } else {
        let t1 = (wMinX - ox) * invX;
        let t2 = (wMaxX - ox) * invX;
        if (t1 > t2) {
          const tmp = t1;
          t1 = t2;
          t2 = tmp;
        }
        if (t1 > tEnter) tEnter = t1;
        if (t2 < tExit) tExit = t2;
        if (tEnter > tExit) inside = false;
      }
      if (inside) {
        if (invZ === 0) {
          if (oz < wMinZ || oz > wMaxZ) inside = false;
        } else {
          let t1 = (wMinZ - oz) * invZ;
          let t2 = (wMaxZ - oz) * invZ;
          if (t1 > t2) {
            const tmp = t1;
            t1 = t2;
            t2 = tmp;
          }
          if (t1 > tEnter) tEnter = t1;
          if (t2 < tExit) tExit = t2;
          if (tEnter > tExit) inside = false;
        }
      }
      if (inside) {
        const { grid, stamp, boxes, gx0, gz0, gx1, gz1, gnx } = this;
        const s = this.nextStamp();
        let ix = Math.floor((ox + dx * tEnter) / CELL);
        let iz = Math.floor((oz + dz * tEnter) / CELL);
        if (ix < gx0) ix = gx0;
        else if (ix > gx1) ix = gx1;
        if (iz < gz0) iz = gz0;
        else if (iz > gz1) iz = gz1;

        if (invX === 0 && invZ === 0) {
          const list = grid[(iz - gz0) * gnx + (ix - gx0)];
          if (list) {
            for (let k = 0; k < list.length; k++) {
              const i = list[k];
              if (stamp[i] === s) continue;
              stamp[i] = s;
              const m = boxes[i];
              if (rayBoxT(ox, oy, oz, invX, invY, invZ, m.min.x, m.min.y, m.min.z, m.max.x, m.max.y, m.max.z, l) >= 0) return false;
            }
          }
        } else {
          const stepX = dx > 0 ? 1 : -1;
          const stepZ = dz > 0 ? 1 : -1;
          let tMaxX = invX === 0 ? Infinity : ((dx > 0 ? (ix + 1) * CELL : ix * CELL) - ox) * invX;
          let tMaxZ = invZ === 0 ? Infinity : ((dz > 0 ? (iz + 1) * CELL : iz * CELL) - oz) * invZ;
          const tDeltaX = invX === 0 ? Infinity : Math.abs(CELL * invX);
          const tDeltaZ = invZ === 0 ? Infinity : Math.abs(CELL * invZ);
          for (;;) {
            const list = grid[(iz - gz0) * gnx + (ix - gx0)];
            if (list) {
              for (let k = 0; k < list.length; k++) {
                const i = list[k];
                if (stamp[i] === s) continue;
                stamp[i] = s;
                const m = boxes[i];
                if (rayBoxT(ox, oy, oz, invX, invY, invZ, m.min.x, m.min.y, m.min.z, m.max.x, m.max.y, m.max.z, l) >= 0) return false;
              }
            }
            const tNext = tMaxX < tMaxZ ? tMaxX : tMaxZ;
            if (tNext > tExit) break;
            if (tMaxX < tMaxZ) {
              ix += stepX;
              tMaxX += tDeltaX;
              if (ix < gx0 || ix > gx1) break;
            } else {
              iz += stepZ;
              tMaxZ += tDeltaZ;
              if (iz < gz0 || iz > gz1) break;
            }
          }
        }
      }
    }

    if (this.terrain && terrainBlocks(this.terrain, ox, oy, oz, dx, dy, dz, l, this.terrainTop)) return false;
    return true;
  }

  private groundBelowXYZ(px: number, py: number, pz: number, down: number): number | null {
    const minX = px - RADIUS;
    const maxX = px + RADIUS;
    const minY = py - down;
    const maxY = py + 0.01;
    const minZ = pz - RADIUS;
    const maxZ = pz + RADIUS;
    let top: number | null = null;
    if (this.gnx) {
      const x0 = Math.max(this.gx0, Math.floor(minX / CELL));
      const x1 = Math.min(this.gx1, Math.floor(maxX / CELL));
      const z0 = Math.max(this.gz0, Math.floor(minZ / CELL));
      const z1 = Math.min(this.gz1, Math.floor(maxZ / CELL));
      if (x0 <= x1 && z0 <= z1) {
        const s = this.nextStamp();
        const { grid, stamp, boxes, gx0, gz0, gnx } = this;
        for (let iz = z0; iz <= z1; iz++) {
          const row = (iz - gz0) * gnx;
          for (let ix = x0; ix <= x1; ix++) {
            const list = grid[row + (ix - gx0)];
            if (!list) continue;
            for (let k = 0; k < list.length; k++) {
              const i = list[k];
              if (stamp[i] === s) continue;
              stamp[i] = s;
              const m = boxes[i];
              if (minX < m.max.x && maxX > m.min.x && minY < m.max.y && maxY > m.min.y && minZ < m.max.z && maxZ > m.min.z && m.max.y <= maxY && (top === null || m.max.y > top)) {
                top = m.max.y;
              }
            }
          }
        }
      }
    }
    if (this.terrain) {
      const g = heightAt(this.terrain, px, pz);
      if (g <= maxY && g >= minY - 0.01 && (top === null || g > top)) top = g;
    }
    return top;
  }

  /** Highest box top under the footprint, between y-down and y (or null). */
  groundBelow(pos: V3, down: number): number | null {
    return this.groundBelowXYZ(pos.x, pos.y, pos.z, down);
  }

  private landingTop(px: number, py: number, pz: number, bh: number, r: number, top: number): number {
    if (!this.gnx) return top;
    const minX = px - r;
    const maxX = px + r;
    const maxY = py + bh;
    const minZ = pz - r;
    const maxZ = pz + r;
    const x0 = Math.max(this.gx0, Math.floor(minX / CELL));
    const x1 = Math.min(this.gx1, Math.floor(maxX / CELL));
    const z0 = Math.max(this.gz0, Math.floor(minZ / CELL));
    const z1 = Math.min(this.gz1, Math.floor(maxZ / CELL));
    if (x0 > x1 || z0 > z1) return top;
    const s = this.nextStamp();
    const { grid, stamp, boxes, gx0, gz0, gnx } = this;
    for (let iz = z0; iz <= z1; iz++) {
      const row = (iz - gz0) * gnx;
      for (let ix = x0; ix <= x1; ix++) {
        const list = grid[row + (ix - gx0)];
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const i = list[k];
          if (stamp[i] === s) continue;
          stamp[i] = s;
          const m = boxes[i];
          if (minX < m.max.x && maxX > m.min.x && py < m.max.y && maxY > m.min.y && minZ < m.max.z && maxZ > m.min.z && m.max.y > top) {
            top = m.max.y;
          }
        }
      }
    }
    return top;
  }

  /**
   * Move a body by its velocity for dt with collision, step-up and ground snap.
   * Returns whether a wall was hit horizontally.
   */
  move(body: Body, dt: number): boolean {
    const pos = body.pos;
    const vel = body.vel;
    const bh = body.height;
    const speed = Math.hypot(vel.x, vel.y, vel.z);
    const n = Math.max(1, Math.ceil((speed * dt) / 0.15));
    const h = dt / n;
    let hitWall = false;
    const r = body.radius ?? RADIUS;
    const wasGround = body.onGround;
    const terrain = this.terrain;
    body.onGround = false;
    for (let i = 0; i < n; i++) {
      // Unrolled horizontal axes: x then z.
      for (let a = 0; a < 2; a++) {
        const dv = (a === 0 ? vel.x : vel.z) * h;
        if (dv === 0) continue;
        if (a === 0) pos.x += dv;
        else pos.z += dv;
        if (this.overlapsAABB(pos.x - r, pos.y, pos.z - r, pos.x + r, pos.y + bh, pos.z + r)) {
          // Try stepping up onto it. In the air this is a ledge catch: clipping the
          // lip of a step or crate with your feet lifts you onto it instead of
          // killing your speed against its edge.
          let stepped = false;
          const grounded = wasGround || body.onGround;
          const upY = pos.y + STEP;
          if (!this.overlapsAABB(pos.x - r, upY, pos.z - r, pos.x + r, upY + bh, pos.z + r)) {
            const g = this.groundBelowXYZ(pos.x, upY, pos.z, STEP);
            if (g !== null && g > pos.y) {
              pos.y = g;
              stepped = true;
              if (grounded || vel.y <= 0) {
                body.onGround = true;
                if (vel.y < 0) vel.y = 0;
              }
            }
          }
          if (!stepped) {
            if (a === 0) {
              pos.x -= dv;
              vel.x = 0;
            } else {
              pos.z -= dv;
              vel.z = 0;
            }
            hitWall = true;
            continue;
          }
        }
        // Terrain: walk up a slope that isn't too steep; a steeper one stops you like a wall.
        if (terrain) {
          const g = heightAt(terrain, pos.x, pos.z);
          if (g > pos.y) {
            const rise = g - pos.y;
            if (rise <= Math.abs(dv) * TERRAIN.maxSlope + 0.03 && !this.overlapsAABB(pos.x - r, g, pos.z - r, pos.x + r, g + bh, pos.z + r)) {
              pos.y = g;
              if (wasGround || body.onGround || vel.y <= 0) {
                body.onGround = true;
                if (vel.y < 0) vel.y = 0;
              }
            } else {
              if (a === 0) {
                pos.x -= dv;
                vel.x = 0;
              } else {
                pos.z -= dv;
                vel.z = 0;
              }
              hitWall = true;
            }
          }
        }
      }
      const dy = vel.y * h;
      pos.y += dy;
      const hit = this.overlapsAABB(pos.x - r, pos.y, pos.z - r, pos.x + r, pos.y + bh, pos.z + r);
      if (hit) {
        if (dy <= 0) {
          // Land on the highest top we're overlapping.
          pos.y = this.landingTop(pos.x, pos.y, pos.z, bh, r, hit.max.y);
          vel.y = 0;
          body.onGround = true;
        } else {
          pos.y -= dy;
          vel.y = 0;
        }
      }
      if (terrain) {
        const g = heightAt(terrain, pos.x, pos.z);
        if (pos.y < g) {
          pos.y = g;
          if (vel.y < 0) vel.y = 0;
          body.onGround = true;
        }
      }
    }
    // Stay glued to the ground walking down steps/slight drops.
    if (!body.onGround && wasGround && vel.y <= 0) {
      const g = this.groundBelowXYZ(pos.x, pos.y, pos.z, STEP);
      if (g !== null) {
        pos.y = g;
        vel.y = 0;
        body.onGround = true;
      }
    }
    if (!body.onGround) {
      const g = this.groundBelowXYZ(pos.x, pos.y, pos.z, 0.02);
      if (g !== null && vel.y <= 0) body.onGround = true;
    }
    return hitWall;
  }

  /** Is there a wall within `reach` of the body in direction (dx,dz)? */
  wallNear(pos: V3, height: number, dx: number, dz: number, reach = MOVE.wallDodgeReach): boolean {
    const px = pos.x + dx * reach;
    const py = pos.y + 0.2;
    const pz = pos.z + dz * reach;
    return this.overlapsAABB(px - RADIUS, py, pz - RADIUS, px + RADIUS, py + height - 0.4, pz + RADIUS) !== null;
  }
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
