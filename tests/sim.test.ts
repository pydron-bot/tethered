import { describe, expect, it } from 'vitest';
import { refineryYard } from '../src/sim/map.ts';
import { buildNav, findPath, nearestNode } from '../src/sim/nav.ts';
import { HEIGHT, MOVE } from '../src/sim/physics.ts';
import * as t from '../src/sim/tuning.ts';
import { CARBINE, HYDRA, RULES, W } from '../src/sim/weapons.ts';
import { Match } from '../src/sim/match.ts';
import { Dodge, idleInput, World, type Input } from '../src/sim/world.ts';

const map = refineryYard();

function solo(): { w: World; run: (inp: Partial<Input>, ticks: number) => void } {
  const w = new World(map, { seed: 1 });
  const p = w.addPlayer('Test', 0, false);
  const run = (inp: Partial<Input>, ticks: number) => {
    for (let i = 0; i < ticks; i++) w.step([{ ...idleInput(p.yaw, p.pitch), ...inp }]);
  };
  return { w, run };
}

describe('movement', () => {
  it('stands on the deck it spawned on and walks', () => {
    const { w, run } = solo();
    const p = w.players[0];
    const y0 = p.pos.y;
    run({}, 30);
    expect(p.onGround).toBe(true);
    expect(p.pos.y).toBeCloseTo(y0, 3);
    const x0 = p.pos.x;
    run({ mz: 1 }, 60); // Union faces +x
    expect(p.pos.x - x0).toBeGreaterThan(6);
  });

  it('cannot walk through the perimeter wall', () => {
    const { w, run } = solo();
    const p = w.players[0];
    p.pos = { x: 0, y: 0, z: 18 };
    p.yaw = 0; // facing -z... turn to face +z
    run({ yaw: Math.PI, mz: 1 }, 120);
    expect(p.pos.z).toBeLessThanOrEqual(22 - 0.4 + 1e-6);
  });

  it('climbs stairs onto the centre tower', () => {
    const { w, run } = solo();
    const p = w.players[0];
    p.pos = { x: 0, y: 0, z: 14 };
    run({ yaw: 0, mz: 1 }, 120); // yaw 0 faces -z, up the south stairs
    expect(p.pos.y).toBeCloseTo(4, 1);
  });

  it('dodges further than it runs, then recovers before dodging again', () => {
    const { w, run } = solo();
    const p = w.players[0];
    p.pos = { x: -20, y: 0, z: 6 };
    p.yaw = -Math.PI / 2;
    run({ yaw: -Math.PI / 2, dodge: Dodge.Forward }, 1);
    expect(Math.hypot(p.vel.x, p.vel.z)).toBeGreaterThan(MOVE.run + 2);
    run({ yaw: -Math.PI / 2 }, 60);
    expect(p.onGround).toBe(true);
  });

  it('jump pads launch onto the tower', () => {
    const { w, run } = solo();
    const p = w.players[0];
    p.pos = { x: 9, y: 0, z: 0 };
    run({}, 90);
    expect(p.pos.y).toBeCloseTo(4, 1);
    expect(Math.abs(p.pos.x)).toBeLessThan(5);
  });

  it('crouching lowers the frame and standing needs headroom', () => {
    const { w, run } = solo();
    const p = w.players[0];
    p.pos = { x: 20, y: 0, z: 21 }; // under the catwalk (2.6 m clearance)
    run({ crouch: true }, 5);
    expect(p.height).toBeLessThan(HEIGHT);
    run({}, 5);
    expect(p.height).toBe(HEIGHT);
  });
});

describe('combat', () => {
  function duel() {
    const w = new World(map, { seed: 2 });
    const a = w.addPlayer('A', 0, false);
    const b = w.addPlayer('B', 1, false);
    a.pos = { x: -10, y: 0, z: 17 };
    b.pos = { x: 0, y: 0, z: 17 };
    a.armour = b.armour = 0;
    // a looks straight at b's chest
    const aim = (pitch: number): Input => ({ ...idleInput(-Math.PI / 2, pitch) });
    return { w, a, b, aim };
  }

  it('spawns with plating on', () => {
    const w = new World(map);
    expect(w.addPlayer('x', 0, false).armour).toBe(RULES.spawnArmour);
  });

  it('headshots do double carbine damage', () => {
    const { w, b, aim } = duel();
    // Eye at 1.6, head 1.38-1.8, body below. At 10 m: chest pitch ~ -0.05, head ~ +0.0
    const chest = Math.atan2(1.0 - 1.6, 10);
    w.step([{ ...aim(chest), fire: true, weapon: W.Carbine }, idleInput()]);
    // Weapon switch is instant (already carbine). Fire a few ticks for spread luck.
    for (let i = 0; i < 6; i++) w.step([{ ...aim(chest), fire: true }, idleInput(Math.PI / 2)]);
    const hits = b.health;
    expect(hits).toBeLessThan(100);
    const { w: w2, b: b2, aim: aim2 } = duel();
    const head = Math.atan2(1.62 - 1.6, 10);
    for (let i = 0; i < 7; i++) w2.step([{ ...aim2(head), fire: true }, idleInput(Math.PI / 2)]);
    expect(100 - b2.health).toBeGreaterThan((100 - hits) * 1.5);
  });

  it('own rockets hurt (half) but never push: no rocket jumping', () => {
    const { w, a } = duel();
    a.has[W.Hydra] = true;
    a.ammo[W.Hydra] = 5;
    a.weapon = W.Hydra;
    a.health = 100;
    // Fire straight down at your own feet.
    for (let i = 0; i < 30; i++) w.step([{ ...idleInput(0, -1.5), fire: i === 0 }, idleInput()]);
    expect(a.health).toBeLessThan(100);
    expect(100 - a.health).toBeLessThanOrEqual(HYDRA.damage * RULES.selfDamage + 1);
    expect(a.pos.y).toBeLessThan(0.05);
  });

  it('rockets knock enemies back', () => {
    const { w, a, b, aim } = duel();
    a.has[W.Hydra] = true;
    a.ammo[W.Hydra] = 5;
    a.weapon = W.Hydra;
    w.step([{ ...aim(Math.atan2(0.2 - 1.6, 10)), fire: true }, idleInput()]);
    let moved = false;
    for (let i = 0; i < 40; i++) {
      w.step([idleInput(-Math.PI / 2), idleInput()]);
      if (b.vel.x > 2 || b.vel.y > 1) moved = true;
    }
    expect(moved).toBe(true);
    expect(b.health).toBeLessThan(100);
  });

  it('kills score for the team and the victim re-tethers', () => {
    const { w, a, b, aim } = duel();
    b.health = 5;
    const chest = Math.atan2(1.0 - 1.6, 10);
    for (let i = 0; i < 10 && b.alive; i++) w.step([{ ...aim(chest), fire: true }, idleInput()]);
    expect(b.alive).toBe(false);
    expect(w.score[0]).toBe(1);
    expect(a.kills).toBe(1);
    for (let i = 0; i < 200; i++) w.step([idleInput(), idleInput()]);
    expect(b.alive).toBe(true);
  });
});

describe('navigation', () => {
  const nav = buildNav(map);
  it('reaches every pickup and both bases from either spawn', () => {
    for (const team of [0, 1]) {
      const from = nearestNode(nav, map.spawns[team][0].pos);
      for (const pk of map.pickups) expect(findPath(nav, from, nearestNode(nav, pk.pos)), `${pk.kind} at ${JSON.stringify(pk.pos)}`).not.toBeNull();
      for (const s of map.spawns[1 - team]) expect(findPath(nav, from, nearestNode(nav, s.pos))).not.toBeNull();
    }
  });
});

describe('bots', () => {
  it('a 4v4 bot match plays out: kills on both sides, every bot moves, nothing breaks', () => {
    const m = new Match({ difficulty: 'normal', humanTeam: -1, seed: 4, scoreLimit: 999, map: 'yard', teamSize: 4 });
    const w = m.world;
    const travelled = new Array(w.players.length).fill(0);
    for (let i = 0; i < 60 * 60; i++) {
      const before = w.players.map((p) => ({ ...p.pos }));
      m.step();
      w.players.forEach((p, j) => {
        expect(Number.isFinite(p.pos.x + p.pos.y + p.pos.z)).toBe(true);
        if (p.alive) travelled[j] += Math.hypot(p.pos.x - before[j].x, p.pos.z - before[j].z);
      });
    }
    expect(w.score[0]).toBeGreaterThan(3);
    expect(w.score[1]).toBeGreaterThan(3);
    for (const t of travelled) expect(t).toBeGreaterThan(50);
  });

  it('a human slot gets no bot', () => {
    const m = new Match({ difficulty: 'easy', humanTeam: 1, seed: 1 });
    expect(m.world.players.length).toBe(16);
    expect(m.bots.length).toBe(15);
    expect(m.world.players[m.human].bot).toBe(false);
    expect(m.world.players[m.human].team).toBe(1);
  });
});

describe('tuning', () => {
  it('lists, applies, diffs and resets live values', () => {
    expect(t.TUNABLES.length).toBeGreaterThan(60);
    expect(t.TUNABLES.find((x) => x.path === 'carbine.emp.radius')).toBeTruthy();
    expect(t.TUNABLES.find((x) => x.path === 'bots.hard.aimError')).toBeTruthy();
    t.applyTuning({ 'move.run': 12, 'carbine.damage': 14, 'nope.gone': 3 });
    expect(MOVE.run).toBe(12);
    expect(CARBINE.damage).toBe(14);
    expect(t.diffTuning()).toEqual({ 'move.run': 12, 'carbine.damage': 14 });
    t.resetTuning();
    expect(MOVE.run).toBe(7.8);
    expect(t.diffTuning()).toEqual({});
  });
});
