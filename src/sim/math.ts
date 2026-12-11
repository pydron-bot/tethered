// Small vector + geometry helpers for the simulation. Plain objects, no three.js,
// so the sim runs anywhere (browser, worker, Node server, tests).

export interface V3 {
  x: number;
  y: number;
  z: number;
}

export interface Box {
  min: V3;
  max: V3;
}

export const v3 = (x = 0, y = 0, z = 0): V3 => ({ x, y, z });
export const copy = (a: V3): V3 => ({ x: a.x, y: a.y, z: a.z });
export const add = (a: V3, b: V3): V3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
export const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
export const scale = (a: V3, s: number): V3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
export const dot = (a: V3, b: V3): number => a.x * b.x + a.y * b.y + a.z * b.z;
export const len = (a: V3): number => Math.hypot(a.x, a.y, a.z);
export const dist = (a: V3, b: V3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export const distXZ = (a: V3, b: V3): number => Math.hypot(a.x - b.x, a.z - b.z);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

export function norm(a: V3): V3 {
  const l = len(a);
  return l > 1e-9 ? scale(a, 1 / l) : v3();
}

export function cross(a: V3, b: V3): V3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}

/** Look direction for a yaw/pitch (yaw 0 looks down -z, like a three.js camera with order 'YXZ'). */
export function dirFromAngles(yaw: number, pitch: number): V3 {
  const cp = Math.cos(pitch);
  return { x: -Math.sin(yaw) * cp, y: Math.sin(pitch), z: -Math.cos(yaw) * cp };
}

export function anglesFromDir(d: V3): { yaw: number; pitch: number } {
  const h = Math.hypot(d.x, d.z);
  return { yaw: Math.atan2(-d.x, -d.z), pitch: Math.atan2(d.y, h) };
}

/** Wrap an angle to (-PI, PI]. */
export function wrapAngle(a: number): number {
  a = (a + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
}

export function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Box {
  return {
    min: { x: Math.min(x0, x1), y: Math.min(y0, y1), z: Math.min(z0, z1) },
    max: { x: Math.max(x0, x1), y: Math.max(y0, y1), z: Math.max(z0, z1) },
  };
}

export function boxesOverlap(a: Box, b: Box): boolean {
  return (
    a.min.x < b.max.x && a.max.x > b.min.x && a.min.y < b.max.y && a.max.y > b.min.y && a.min.z < b.max.z && a.max.z > b.min.z
  );
}

export interface RayHit {
  t: number;
  normal: V3;
}

/** Slab test returning entry distance along a unit dir (or -1 on miss). Zero allocations. */
export function rayBoxT(
  ox: number,
  oy: number,
  oz: number,
  invX: number,
  invY: number,
  invZ: number,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
  maxT: number,
): number {
  let tmin = 0;
  let tmax = maxT;
  if (invX === 0) {
    if (ox < minX || ox > maxX) return -1;
  } else {
    let t1 = (minX - ox) * invX;
    let t2 = (maxX - ox) * invX;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return -1;
  }
  if (invY === 0) {
    if (oy < minY || oy > maxY) return -1;
  } else {
    let t1 = (minY - oy) * invY;
    let t2 = (maxY - oy) * invY;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return -1;
  }
  if (invZ === 0) {
    if (oz < minZ || oz > maxZ) return -1;
  } else {
    let t1 = (minZ - oz) * invZ;
    let t2 = (maxZ - oz) * invZ;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return -1;
  }
  return tmin;
}

/** Slab test. Returns entry distance along a unit dir (and the face normal), or null. */
export function rayBox(o: V3, d: V3, b: Box, maxT: number): RayHit | null {
  let tmin = 0;
  let tmax = maxT;
  let nAxis = -1;
  let nSign = 0;

  if (Math.abs(d.x) < 1e-12) {
    if (o.x < b.min.x || o.x > b.max.x) return null;
  } else {
    const inv = 1 / d.x;
    let t1 = (b.min.x - o.x) * inv;
    let t2 = (b.max.x - o.x) * inv;
    let sign = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      sign = 1;
    }
    if (t1 > tmin) {
      tmin = t1;
      nAxis = 0;
      nSign = sign;
    }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }

  if (Math.abs(d.y) < 1e-12) {
    if (o.y < b.min.y || o.y > b.max.y) return null;
  } else {
    const inv = 1 / d.y;
    let t1 = (b.min.y - o.y) * inv;
    let t2 = (b.max.y - o.y) * inv;
    let sign = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      sign = 1;
    }
    if (t1 > tmin) {
      tmin = t1;
      nAxis = 1;
      nSign = sign;
    }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }

  if (Math.abs(d.z) < 1e-12) {
    if (o.z < b.min.z || o.z > b.max.z) return null;
  } else {
    const inv = 1 / d.z;
    let t1 = (b.min.z - o.z) * inv;
    let t2 = (b.max.z - o.z) * inv;
    let sign = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      sign = 1;
    }
    if (t1 > tmin) {
      tmin = t1;
      nAxis = 2;
      nSign = sign;
    }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }

  // Ray starting inside the box: report a hit at 0 with the reversed direction as normal.
  if (nAxis < 0) return { t: 0, normal: scale(d, -1) };
  if (nAxis === 0) return { t: tmin, normal: { x: nSign, y: 0, z: 0 } };
  if (nAxis === 1) return { t: tmin, normal: { x: 0, y: nSign, z: 0 } };
  return { t: tmin, normal: { x: 0, y: 0, z: nSign } };
}
