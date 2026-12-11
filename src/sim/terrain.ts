// Heightfield terrain: open ground with real slopes, for the big outdoor maps
// (and the vehicles that come after them). A regular grid of heights, read with
// bilinear interpolation, so the ground is smooth between samples. Boxes still
// do every structure; the terrain is only the ground under and between them.
//
// The Collider (physics.ts) treats it as ground: you walk up slopes up to
// TERRAIN.maxSlope, steeper ones stop you like a wall; rays (sight, hitscan,
// projectiles) stop on it. No three.js, no DOM.

import type { RayHit, V3 } from './math.ts';

/** Plain data (JSON-able, lives on GameMap.terrain). */
export interface Terrain {
  /** World position of sample (0, 0); samples run +x then +z. */
  x0: number;
  z0: number;
  /** Metres between samples. */
  cell: number;
  nx: number;
  nz: number;
  /** nx * nz heights, row-major in z (h[iz * nx + ix]). */
  h: number[];
}

export const TERRAIN = {
  /** Steepest slope a frame can walk up (rise over run; 1 = 45°). */
  maxSlope: 1.1,
};

/** Ground height at (x, z); outside the grid the edge carries on. */
export function heightAt(t: Terrain, x: number, z: number): number {
  let fx = (x - t.x0) / t.cell;
  let fz = (z - t.z0) / t.cell;
  fx = fx < 0 ? 0 : fx > t.nx - 1 ? t.nx - 1 : fx;
  fz = fz < 0 ? 0 : fz > t.nz - 1 ? t.nz - 1 : fz;
  const ix = Math.min(t.nx - 2, Math.floor(fx));
  const iz = Math.min(t.nz - 2, Math.floor(fz));
  const ax = fx - ix;
  const az = fz - iz;
  const i = iz * t.nx + ix;
  const h = t.h;
  const a = h[i] + (h[i + 1] - h[i]) * ax;
  const b = h[i + t.nx] + (h[i + t.nx + 1] - h[i + t.nx]) * ax;
  return a + (b - a) * az;
}

/** Surface normal at (x, z) (central differences). */
export function normalAt(t: Terrain, x: number, z: number): V3 {
  const e = t.cell * 0.5;
  const dx = heightAt(t, x + e, z) - heightAt(t, x - e, z);
  const dz = heightAt(t, x, z + e) - heightAt(t, x, z - e);
  const nx = -dx;
  const ny = 2 * e;
  const nz = -dz;
  const l = Math.hypot(nx, ny, nz);
  return { x: nx / l, y: ny / l, z: nz / l };
}

/** Slope (rise over run) at (x, z). */
export function slopeAt(t: Terrain, x: number, z: number): number {
  const n = normalAt(t, x, z);
  return Math.hypot(n.x, n.z) / Math.max(1e-6, n.y);
}

/** Highest sample (cached per terrain). */
const maxCache = new WeakMap<Terrain, number>();
export function terrainMax(t: Terrain): number {
  let m = maxCache.get(t);
  if (m === undefined) {
    m = -Infinity;
    for (const v of t.h) if (v > m) m = v;
    maxCache.set(t, m);
  }
  return m;
}

/**
 * First hit of a ray (unit dir) on the ground within maxT. Marches in half-cell
 * steps, then bisects the step that crossed under the surface.
 */
export function rayTerrain(t: Terrain, o: V3, d: V3, maxT: number, top = terrainMax(t)): RayHit | null {
  // Entirely above the highest ground: no hit.
  if (o.y > top && o.y + d.y * maxT > top) return null;
  const step = t.cell * 0.5;
  let prevT = 0;
  if (o.y < heightAt(t, o.x, o.z) - 1e-4) return { t: 0, normal: normalAt(t, o.x, o.z) };
  const ox = o.x;
  const oy = o.y;
  const oz = o.z;
  const dx = d.x;
  const dy = d.y;
  const dz = d.z;
  for (let s = step; ; s += step) {
    const tt = s < maxT ? s : maxT;
    const y = oy + dy * tt;
    if (y <= top) {
      const x = ox + dx * tt;
      const z = oz + dz * tt;
      if (y < heightAt(t, x, z)) {
        let lo = prevT;
        let hi = tt;
        for (let k = 0; k < 10; k++) {
          const mid = (lo + hi) * 0.5;
          if (oy + dy * mid < heightAt(t, ox + dx * mid, oz + dz * mid)) hi = mid;
          else lo = mid;
        }
        return { t: lo, normal: normalAt(t, ox + dx * lo, oz + dz * lo) };
      }
    }
    prevT = tt;
    if (tt >= maxT) return null;
  }
}

/** Fast boolean version of rayTerrain for line-of-sight checks (no bisection or normal). */
export function terrainBlocks(t: Terrain, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT: number, top = terrainMax(t)): boolean {
  if (oy > top && oy + dy * maxT > top) return false;
  if (oy < heightAt(t, ox, oz) - 1e-4) return true;
  const step = t.cell * 0.5;
  for (let s = step; ; s += step) {
    const tt = s < maxT ? s : maxT;
    const y = oy + dy * tt;
    if (y <= top && y < heightAt(t, ox + dx * tt, oz + dz * tt)) return true;
    if (tt >= maxT) return false;
  }
}

// ---------------------------------------------------------------- building

/** Smooth value noise in [-1, 1] (deterministic, seeded). */
export function valueNoise(seed: number): (x: number, z: number) => number {
  const hash = (ix: number, iz: number): number => {
    let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263) ^ Math.imul(seed, 2246822519);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const s = (u: number) => u * u * (3 - 2 * u);
  return (x, z) => {
    const ix = Math.floor(x);
    const iz = Math.floor(z);
    const fx = s(x - ix);
    const fz = s(z - iz);
    const a = hash(ix, iz) + (hash(ix + 1, iz) - hash(ix, iz)) * fx;
    const b = hash(ix, iz + 1) + (hash(ix + 1, iz + 1) - hash(ix, iz + 1)) * fx;
    return (a + (b - a) * fz) * 2 - 1;
  };
}

/** Fractal noise: `octaves` of value noise, first at `scale` metres per feature. */
export function fbm(seed: number, scale: number, octaves = 4): (x: number, z: number) => number {
  const ns = Array.from({ length: octaves }, (_, i) => valueNoise(seed + i * 101));
  return (x, z) => {
    let v = 0;
    let amp = 1;
    let f = 1 / scale;
    let norm = 0;
    for (const n of ns) {
      v += n(x * f, z * f) * amp;
      norm += amp;
      amp *= 0.5;
      f *= 2;
    }
    return v / norm;
  };
}

/** Make a terrain by sampling `fn(x, z)` over [x0, x1] × [z0, z1] every `cell` metres. */
export function sampleTerrain(x0: number, z0: number, x1: number, z1: number, cell: number, fn: (x: number, z: number) => number): Terrain {
  const nx = Math.round((x1 - x0) / cell) + 1;
  const nz = Math.round((z1 - z0) / cell) + 1;
  const h: number[] = new Array(nx * nz);
  for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) h[iz * nx + ix] = Math.round(fn(x0 + ix * cell, z0 + iz * cell) * 1000) / 1000;
  return { x0, z0, cell, nx, nz, h };
}

/** 0 inside a rounded rectangle (half sizes hx, hz around cx, cz), rising to 1 over `blend` metres outside it. */
export function rectFalloff(x: number, z: number, cx: number, cz: number, hx: number, hz: number, blend: number): number {
  const dx = Math.max(0, Math.abs(x - cx) - hx);
  const dz = Math.max(0, Math.abs(z - cz) - hz);
  const d = Math.hypot(dx, dz);
  if (d >= blend) return 1;
  const u = d / blend;
  return u * u * (3 - 2 * u);
}
