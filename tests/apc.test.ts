// The Bastion APC (vehicles.ts): two seats, an enclosed crew, the roof gun and
// its heat, deploying as a forward spawn, the long hull against walls, and bots
// driving it out and deploying it on the Basin.
import { describe, expect, it } from 'vitest';
import type { GameMap } from '../src/sim/map.ts';
import { box } from '../src/sim/math.ts';
import { Match } from '../src/sim/match.ts';
import { muzzleOf, VEHICLES } from '../src/sim/vehicles.ts';
import { idleInput, World, type GameEvent, type Input } from '../src/sim/world.ts';
import { flatMap } from './flatmap.ts';
import { RULES } from '../src/sim/weapons.ts';

const RESPAWN = RULES.respawnTime;

const A = VEHICLES.apc;

/** A flat floor with a team 0 Bastion at the origin, nose along +x. */
function yard(...blocks: ReturnType<typeof box>[]): GameMap {
  return { ...flatMap(...blocks), vehicles: [{ kind: 'apc', team: 0, pos: { x: 0, y: 0, z: 0 }, yaw: -Math.PI / 2 }] };
}

function setup(map = yard()) {
  const w = new World(map, { seed: 1 });
  const events: GameEvent[] = [];
  const inputs: Partial<Input>[] = [];
  const add = (name: string, team: number, x: number, z: number) => {
    const p = w.addPlayer(name, team, false);
    p.pos = { x, y: 0, z };
    p.yaw = -Math.PI / 2;
    inputs.push({});
    return p;
  };
  const step = () => {
    w.step(w.players.map((p, i) => ({ ...idleInput(p.yaw, 0), ...inputs[i] })));
    events.push(...w.events);
  };
  const run = (secs: number) => {
    for (let i = 0; i < Math.round(secs * 60); i++) step();
  };
  const apc = () => w.vehicles[0];
  return { w, events, inputs, add, step, run, apc };
}

describe('Bastion APC', () => {
  it('takes a driver, then a gunner; full, it takes nobody, and the other side cannot board a crewed one', () => {
    const { w, inputs, add, step, apc } = setup();
    const d = add('Driver', 0, 0, 2.6);
    const g = add('Gunner', 0, 0, -2.6);
    const x = add('Third', 0, 1, 2.6);
    const e = add('Foe', 1, -1, 2.6);
    inputs[0] = { use: true };
    step();
    expect(apc().driver).toBe(d.id);
    expect(d.seat).toBe(0);
    inputs[0] = {};
    expect(w.vehicleInReach(e)).toBeNull(); // crewed by the other side
    inputs[1] = { use: true };
    step();
    expect(apc().gunner).toBe(g.id);
    expect(g.seat).toBe(1);
    expect(w.vehicleInReach(x)).toBeNull(); // full
    // The gunner sits up top, behind the middle.
    expect(g.pos.y).toBeCloseTo(apc().pos.y + A.gun!.seatUp, 3);
  });

  it('keeps its crew out of the fire: shots on them land on the hull (armoured)', () => {
    const { inputs, add, step, run, apc } = setup();
    const d = add('Driver', 0, 0, 2.6);
    inputs[0] = { use: true };
    step();
    inputs[0] = {};
    const foe = add('Foe', 1, 14, 0);
    foe.yaw = Math.PI / 2;
    inputs[1] = { fire: true, yaw: Math.PI / 2, pitch: Math.atan2(-(1.6 - 1.2), 14) };
    const h0 = d.health + d.armour;
    run(1.5);
    expect(d.health + d.armour).toBe(h0);
    expect(apc().health).toBeLessThan(A.health);
    // Small arms barely scratch it.
    expect(A.health - apc().health).toBeLessThan(A.health * 0.2);
  });

  it('the gunner turns the turret, fires, hurts frames, and overheats if fire is held', () => {
    const { events, inputs, add, step, run, apc } = setup();
    add('Driver', 0, 0, 2.6);
    const g = add('Gunner', 0, 0, -2.6);
    inputs[0] = { use: true };
    step();
    inputs[0] = {};
    inputs[1] = { use: true };
    step();
    expect(g.seat).toBe(1);
    // A target off to the side (+z): the turret swings round to it, not instantly.
    const foe = add('Foe', 1, 0, 30);
    const mz = muzzleOf(apc());
    const want = Math.atan2(-(foe.pos.x - mz.x), -(foe.pos.z - mz.z)); // yaw towards +z
    const pitch = Math.atan2(foe.pos.y + 1.2 - mz.y, Math.hypot(foe.pos.x - mz.x, foe.pos.z - mz.z));
    inputs[1] = { yaw: want, pitch };
    step();
    expect(Math.abs(apc().gunYaw - want)).toBeGreaterThan(0.05);
    run(1);
    expect(apc().gunYaw).toBeCloseTo(want, 2);
    // Fire: shots (not tracers from a hand weapon) and the frame gets hurt.
    inputs[1] = { yaw: want, pitch, fire: true };
    const before = foe.health + foe.armour;
    run(0.5);
    expect(events.some((e) => e.type === 'vehicleShot' && e.p === g.id)).toBe(true);
    expect(events.some((e) => e.type === 'tracer' && e.p === g.id)).toBe(false);
    expect(foe.health + foe.armour < before || !foe.alive).toBe(true);
    // Held: it overheats and stops firing until it cools.
    foe.pos = { x: 0, y: 0, z: 200 };
    run(5);
    expect(apc().overheated).toBe(true);
    const n = events.filter((e) => e.type === 'vehicleShot').length;
    run(0.5);
    expect(events.filter((e) => e.type === 'vehicleShot').length).toBe(n);
    inputs[1] = { yaw: want, pitch };
    run(4);
    expect(apc().overheated).toBe(false);
  });

  it('the gun hits vehicles hard', () => {
    const map = { ...yard(), vehicles: [...yard().vehicles!, { kind: 'bike' as const, team: 1, pos: { x: 0, y: 0, z: 25 }, yaw: 0 }] };
    const { w, inputs, add, step, run } = setup(map);
    add('Driver', 0, 0, 2.6);
    add('Gunner', 0, 0, -2.6);
    inputs[0] = { use: true };
    step();
    inputs[0] = {};
    inputs[1] = { use: true };
    step();
    const bike = w.vehicles.find((v) => v.kind === 'bike')!;
    const apc = w.vehicles.find((v) => v.kind === 'apc')!;
    const mz = muzzleOf(apc);
    inputs[1] = { yaw: Math.atan2(-(bike.pos.x - mz.x), -(bike.pos.z - mz.z)), pitch: Math.atan2(0.6 - mz.y, Math.hypot(bike.pos.x - mz.x, bike.pos.z - mz.z)) };
    run(1.2);
    inputs[1] = { ...inputs[1], fire: true };
    run(2);
    expect(bike.dead || bike.health < VEHICLES.bike.health * 0.3).toBe(true);
  });

  it('F deploys it when stopped; deployed, it will not drive, and the side respawns beside it', () => {
    const { w, events, inputs, add, step, run, apc } = setup();
    const d = add('Driver', 0, 0, 2.6);
    const mate = add('Mate', 0, -20, 0);
    inputs[0] = { use: true };
    step();
    // Moving: F does nothing.
    inputs[0] = { mz: 1, yaw: -Math.PI / 2 };
    run(1.5);
    inputs[0] = { mz: 1, yaw: -Math.PI / 2, ability: true };
    step();
    expect(apc().deployed).toBe(false);
    inputs[0] = { yaw: -Math.PI / 2 };
    run(5);
    inputs[0] = { yaw: -Math.PI / 2, ability: true };
    step();
    expect(apc().deployed).toBe(true);
    expect(events.some((e) => e.type === 'deploy' && e.on)).toBe(true);
    const at = { ...apc().pos };
    inputs[0] = { mz: 1, yaw: -Math.PI / 2 };
    run(1);
    expect(Math.hypot(apc().pos.x - at.x, apc().pos.z - at.z)).toBeLessThan(0.05);
    // The driver gets out; it stays put (no recall while deployed).
    inputs[0] = { use: true };
    step();
    expect(d.vehicle).toBe(-1);
    inputs[0] = {};
    // A human teammate dies: back beside the carrier, not at the base spawn.
    w.devKill(mate);
    run(RESPAWN + 0.5);
    expect(mate.alive).toBe(true);
    expect(Math.hypot(mate.pos.x - apc().pos.x, mate.pos.z - apc().pos.z)).toBeLessThan(A.length / 2 + 2);
    run(A.abandon + 2);
    expect(apc().dead).toBe(false);
    expect(w.vehicles.length).toBe(1);
  });

  it('no forward spawn while an enemy is right at the carrier', () => {
    const { w, inputs, add, step, run, apc } = setup();
    add('Driver', 0, 0, 2.6);
    const mate = add('Mate', 0, -20, 0);
    inputs[0] = { use: true };
    step();
    inputs[0] = { ability: true };
    step();
    expect(apc().deployed).toBe(true);
    inputs[0] = {};
    const foe = add('Foe', 1, 6, 6);
    foe.yaw = 0;
    w.devKill(mate);
    run(RESPAWN + 0.5);
    expect(mate.alive).toBe(true);
    expect(Math.hypot(mate.pos.x - apc().pos.x, mate.pos.z - apc().pos.z)).toBeGreaterThan(10);
  });

  it('its long nose stops at a wall instead of sliding into it', () => {
    // A wall across +x, 8 m out.
    const { inputs, add, step, run, apc, w } = setup(yard(box(8, 0, -10, 9, 3, 10)));
    add('Driver', 0, 0, 2.6);
    inputs[0] = { use: true };
    step();
    inputs[0] = { mz: 1, yaw: -Math.PI / 2 };
    run(3);
    expect(apc().pos.x + A.length / 2).toBeLessThanOrEqual(8.05);
    expect(apc().pos.x).toBeGreaterThan(2);
    expect(w.col.overlaps({ min: { x: apc().pos.x + A.length / 2 - 0.2, y: 0.5, z: -0.5 }, max: { x: apc().pos.x + A.length / 2, y: 1, z: 0.5 } })).toBeNull();
  });

  it('wrecked, it throws both crew out', () => {
    const { w, inputs, add, step, apc } = setup();
    const d = add('Driver', 0, 0, 2.6);
    const g = add('Gunner', 0, 0, -2.6);
    const foe = add('Foe', 1, 40, 0);
    inputs[0] = { use: true };
    step();
    inputs[0] = {};
    inputs[1] = { use: true };
    step();
    inputs[1] = {};
    w.damageVehicle(apc(), A.health * 10, foe);
    expect(w.events.some((e) => e.type === 'vehicleDown')).toBe(true);
    expect(d.vehicle).toBe(-1);
    expect(g.vehicle).toBe(-1);
    for (const c of [d, g]) expect(!c.alive || c.health < 100).toBe(true);
  });

  it('bots drive a Bastion out of the Basin base and deploy it', { timeout: 90000 }, () => {
    const m = new Match({ map: 'basin', seed: 5, difficulty: 'normal', humanTeam: -1 });
    const deployed = new Set<number>();
    let gunners = 0;
    for (let i = 0; i < 120 * 60 && deployed.size < 2; i++) {
      m.step();
      for (const e of m.world.events) {
        if (e.type === 'deploy' && e.on) {
          const v = m.world.vehicleById(e.id)!;
          // Out of the yard, on the way to the middle.
          expect(Math.abs(v.pos.x)).toBeLessThan(115);
          deployed.add(v.team);
        }
        if (e.type === 'enter' && m.world.players[e.p].seat === 1) gunners++;
      }
    }
    expect(deployed.size).toBe(2);
    expect(gunners).toBeGreaterThan(0);
  });
});
