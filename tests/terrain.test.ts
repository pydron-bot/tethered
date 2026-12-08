// Heightfield terrain: walking on slopes, steep ground blocking, rays stopping on
// it, and the open map built from it (Tailings Basin).
import { describe, expect, it } from 'vitest';
import { Collider, MOVE, type Body } from '../src/sim/physics.ts';
import { heightAt, rayTerrain, sampleTerrain, TERRAIN, type Terrain } from '../src/sim/terrain.ts';
import { MAPS } from '../src/sim/map.ts';
import { mapToJSON, parseMap } from '../src/sim/mapio.ts';
import { buildNav, findPath, nearestNode } from '../src/sim/nav.ts';
import { flatMap } from './flatmap.ts';

const G = 20;

/** Flat until x = 2, then rising at `slope` (rise over run). */
const ramp = (slope: number): Terrain => sampleTerrain(-30, -30, 30, 30, 1, (x) => Math.max(0, (x - 2) * slope));

function onRamp(slope: number) {
  const map = { ...flatMap(), terrain: ramp(slope) };
  const col = new Collider(map);
  const body: Body = { pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, onGround: true, height: 1.8 };
  const walk = (secs: number) => {
    for (let i = 0; i < secs * 60; i++) {
      body.vel.x = MOVE.run;
      if (!body.onGround) body.vel.y -= G / 60;
      col.move(body, 1 / 60);
    }
  };
  return { map, col, body, walk };
}

describe('terrain', () => {
  it('reads heights bilinearly between samples', () => {
    const t = sampleTerrain(0, 0, 4, 4, 2, (x, z) => x + 2 * z);
    expect(heightAt(t, 1, 1)).toBeCloseTo(3, 6);
    expect(heightAt(t, 3, 0.5)).toBeCloseTo(4, 6);
    // Outside the grid the edge carries on.
    expect(heightAt(t, 10, 0)).toBeCloseTo(4, 6);
  });

  it('walks up a gentle slope and stays on the ground', () => {
    const { body, map, walk } = onRamp(0.5);
    walk(1.5);
    expect(body.pos.x).toBeGreaterThan(8);
    expect(body.pos.y).toBeCloseTo(heightAt(map.terrain, body.pos.x, body.pos.z), 1);
    expect(body.onGround).toBe(true);
  });

  it('a slope steeper than maxSlope stops you like a wall', () => {
    const { body, walk } = onRamp(TERRAIN.maxSlope * 2);
    walk(1.5);
    expect(body.pos.x).toBeLessThan(2.6);
    expect(body.pos.y).toBeLessThan(1);
  });

  it('a falling body lands on the ground, not through it', () => {
    const { body, map, col } = onRamp(0.5);
    body.pos = { x: 10, y: 12, z: 3 };
    body.onGround = false;
    for (let i = 0; i < 120; i++) {
      if (!body.onGround) body.vel.y -= G / 60;
      col.move(body, 1 / 60);
    }
    expect(body.onGround).toBe(true);
    expect(body.pos.y).toBeCloseTo(heightAt(map.terrain, 10, 3), 2);
  });

  it('rays stop on the ground (sight lines, shots)', () => {
    const { col, map } = onRamp(0.5);
    // Level ray at 2 m towards the slope: the ground reaches 2 m at x = 6.
    const hit = col.ray({ x: 0, y: 2, z: 0 }, { x: 1, y: 0, z: 0 }, 50);
    expect(hit).not.toBeNull();
    expect(hit!.t).toBeCloseTo(6, 1);
    // Straight down onto the slope.
    const down = rayTerrain(map.terrain, { x: 12, y: 30, z: 0 }, { x: 0, y: -1, z: 0 }, 100);
    expect(30 - down!.t).toBeCloseTo(5, 2);
    // A ray that clears the ground misses.
    expect(rayTerrain(map.terrain, { x: -20, y: 40, z: 0 }, { x: 1, y: 0, z: 0 }, 20)).toBeNull();
  });
});

describe('Tailings Basin', () => {
  const basin = MAPS.basin();

  it('round-trips its terrain through the map JSON', () => {
    const back = parseMap(JSON.parse(mapToJSON(basin)));
    expect(back.terrain).toBeDefined();
    expect(back.terrain!.nx).toBe(basin.terrain!.nx);
    expect(back.terrain!.h.length).toBe(basin.terrain!.h.length);
    for (const [x, z] of [[0, 0], [-77, 31], [40, -60]]) expect(heightAt(back.terrain!, x, z)).toBeCloseTo(heightAt(basin.terrain!, x, z), 2);
  });

  it('bots can walk from base to base over open ground', { timeout: 30000 }, () => {
    const g = buildNav(basin);
    const a = nearestNode(g, basin.spawns[0][0].pos);
    const b = nearestNode(g, basin.spawns[1][0].pos);
    const path = findPath(g, a, b);
    expect(path).not.toBeNull();
    // Long and open: most of the route is terrain, not boxes.
    expect(path!.length).toBeGreaterThan(60);
  });
});
