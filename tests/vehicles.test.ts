// Vehicles (vehicles.ts): getting on and off, driving, steering, running frames
// down, taking fire, wrecks, pads rebuilding, abandoned vehicles recalled.
import { describe, expect, it } from 'vitest';
import { MAPS, type GameMap } from '../src/sim/map.ts';
import { mapToJSON, parseMap } from '../src/sim/mapio.ts';
import { box } from '../src/sim/math.ts';
import { vehicleBox, VEHICLES } from '../src/sim/vehicles.ts';
import { W } from '../src/sim/weapons.ts';
import { idleInput, World, type GameEvent, type Input } from '../src/sim/world.ts';
import { Match } from '../src/sim/match.ts';
import { flatMap } from './flatmap.ts';

const B = VEHICLES.bike;

/** A flat floor with one bike for team 0 at the origin, nose along +x. */
function garage(...blocks: ReturnType<typeof box>[]): GameMap {
  return { ...flatMap(...blocks), vehicles: [{ kind: 'bike', team: 0, pos: { x: 0, y: 0, z: 0 }, yaw: -Math.PI / 2 }] };
}

function setup(map = garage()) {
  const w = new World(map, { seed: 1 });
  const a = w.addPlayer('Rider', 0, false);
  a.pos = { x: 0, y: 0, z: 1.6 };
  a.yaw = -Math.PI / 2;
  const events: GameEvent[] = [];
  let ai: Partial<Input> = {};
  const others: Partial<Input>[] = [];
  const step = (inp: Partial<Input> = ai) => {
    w.step([{ ...idleInput(a.yaw, 0), ...inp }, ...others.map((o, i) => ({ ...idleInput(w.players[i + 1].yaw, 0), ...o }))]);
    events.push(...w.events);
  };
  const run = (secs: number, inp: Partial<Input> = ai) => {
    for (let i = 0; i < Math.round(secs * 60); i++) step(inp);
  };
  const bike = () => w.vehicles[0];
  return { w, a, events, step, run, bike, others, set: (i: Partial<Input>) => (ai = i) };
}

describe('vehicles', () => {
  it('Tailings Basin builds four Runner bikes and a Bastion per side', () => {
    const w = new World(MAPS.basin(), { seed: 1 });
    expect(w.vehicles.filter((v) => v.kind === 'bike').length).toBe(8);
    expect(w.vehicles.filter((v) => v.kind === 'bike' && v.team === 0).length).toBe(4);
    expect(w.vehicles.filter((v) => v.kind === 'apc').map((v) => v.team).sort()).toEqual([0, 1]);
    for (const v of w.vehicles) expect(v.health).toBe(VEHICLES[v.kind].health);
  });

  it('Basin bike pads sit clear of the spawn points and of every box', () => {
    const map = MAPS.basin();
    const w = new World(map, { seed: 1 });
    for (const pad of map.vehicles!) {
      for (const team of map.spawns) for (const sp of team) expect(Math.hypot(sp.pos.x - pad.pos.x, sp.pos.z - pad.pos.z)).toBeGreaterThan(3);
    }
    for (const v of w.vehicles) {
      const b = vehicleBox(v);
      expect(w.col.overlaps({ min: { ...b.min, y: v.pos.y + 0.35 }, max: { ...b.max, y: v.pos.y + 1 } })).toBeNull();
    }
  });

  it('E gets on a bike in reach, and the rider cannot shoot', () => {
    const { a, w, step, run, bike, events } = setup();
    step({ use: true });
    expect(a.vehicle).toBe(bike().id);
    expect(bike().driver).toBe(a.id);
    expect(events.some((e) => e.type === 'enter')).toBe(true);
    const ammo = a.ammo[W.Carbine];
    run(0.5, { fire: true, yaw: a.yaw });
    expect(a.ammo[W.Carbine]).toBe(ammo);
    expect(w.events.some((e) => e.type === 'fire')).toBe(false);
  });

  it('out of reach, E does nothing', () => {
    const { a, step } = setup();
    a.pos = { x: 0, y: 0, z: 6 };
    step({ use: true });
    expect(a.vehicle).toBe(-1);
  });

  it('drives fast in a straight line with the throttle held, and the rider rides along', () => {
    const { a, step, run, bike } = setup();
    const yaw = -Math.PI / 2; // +x
    step({ use: true, yaw });
    run(3, { mz: 1, yaw });
    expect(bike().pos.x).toBeGreaterThan(30);
    expect(Math.hypot(bike().vel.x, bike().vel.z)).toBeGreaterThan(B.maxSpeed * 0.9);
    expect(Math.abs(bike().pos.z)).toBeLessThan(0.5);
    expect(a.pos.x).toBeCloseTo(bike().pos.x, 3);
    expect(a.pos.y).toBeCloseTo(bike().pos.y + B.seat, 3);
    // Brake: S stops it in about a second (held longer, it reverses).
    run(B.maxSpeed / B.brake, { mz: -1, yaw });
    expect(Math.abs(bike().vel.x)).toBeLessThan(1);
    run(2, { mz: -1, yaw });
    expect(bike().vel.x).toBeLessThan(-B.reverse * 0.9);
  });

  it('steers towards where the rider looks', () => {
    const { step, run, bike } = setup();
    step({ use: true, yaw: -Math.PI / 2 });
    run(1, { mz: 1, yaw: -Math.PI / 2 });
    // Look along -z (yaw 0) and keep the throttle on: it comes round.
    run(2, { mz: 1, yaw: 0 });
    expect(Math.abs(bike().yaw)).toBeLessThan(0.05);
    expect(bike().vel.z).toBeLessThan(-10);
  });

  it('E again gets off beside it, on the ground', () => {
    const { a, step, run, bike, events } = setup();
    step({ use: true });
    run(0.3);
    step({ use: true });
    expect(a.vehicle).toBe(-1);
    expect(bike().driver).toBe(-1);
    expect(events.some((e) => e.type === 'exit')).toBe(true);
    run(0.5);
    expect(a.onGround).toBe(true);
    expect(Math.hypot(a.pos.x - bike().pos.x, a.pos.z - bike().pos.z)).toBeGreaterThan(B.width / 2);
  });

  it('runs an enemy frame down at speed (credited to the rider)', () => {
    const { w, a, step, run, bike, events } = setup();
    const e = w.addPlayer('Victim', 1, false);
    e.pos = { x: 40, y: 0, z: 0 };
    step({ use: true, yaw: -Math.PI / 2 });
    run(3, { mz: 1, yaw: -Math.PI / 2 });
    const k = events.find((x) => x.type === 'kill' && x.victim === e.id);
    expect(k).toBeDefined();
    expect(k && k.type === 'kill' && k.weapon).toBe('roadkill');
    expect(k && k.type === 'kill' && k.killer).toBe(a.id);
    expect(bike().dead).toBe(false);
  });

  it('takes hitscan fire from the other side (at a discount), not from its own', () => {
    const { w, others, run, bike } = setup();
    const foe = w.addPlayer('Foe', 1, false);
    foe.pos = { x: 12, y: 0, z: 0 };
    foe.yaw = Math.PI / 2; // looking along -x, at the bike
    const pitch = Math.atan2(-(1.6 - 0.6), 12); // eye down to the hull
    others.push({ fire: true, yaw: foe.yaw, pitch });
    run(2);
    const lost = B.health - bike().health;
    expect(lost).toBeGreaterThan(0);
    // A team-mate's fire does nothing.
    const mate = w.addPlayer('Mate', 0, false);
    mate.pos = { x: -12, y: 0, z: 0 };
    mate.yaw = -Math.PI / 2;
    others.length = 0;
    others.push({}, { fire: true, yaw: mate.yaw, pitch });
    const before = bike().health;
    run(1);
    expect(bike().health).toBe(before);
  });

  it('wrecks at 0 health: the rider is thrown off and hurt, the pad builds a new one later', () => {
    const { w, a, step, run, events } = setup();
    const foe = w.addPlayer('Foe', 1, false);
    foe.pos = { x: 30, y: 0, z: 30 };
    step({ use: true });
    const v = w.vehicles[0];
    const hp = a.health + a.armour;
    w.damageVehicle(v, 10_000, foe);
    expect(v.dead).toBe(true);
    expect(a.vehicle).toBe(-1);
    expect(a.health + a.armour).toBeLessThan(hp);
    expect(w.events.some((e) => e.type === 'vehicleDown')).toBe(true);
    void events;
    step({});
    expect(w.vehicles.length).toBe(0);
    // Stand clear of the pad; it rebuilds after the respawn time.
    a.pos = { x: 20, y: 0, z: 20 };
    run(B.respawn + 1, {});
    expect(w.vehicles.length).toBe(1);
    expect(w.vehicles[0].health).toBe(B.health);
  });

  it('crashing into a wall at speed hurts the bike', () => {
    const { step, run, bike } = setup(garage(box(30, 0, -10, 32, 5, 10)));
    step({ use: true, yaw: -Math.PI / 2 });
    run(3, { mz: 1, yaw: -Math.PI / 2 });
    expect(bike().health).toBeLessThan(B.health);
    expect(bike().pos.x).toBeLessThan(30);
  });

  it('a bike left away from its pad is recalled, and the pad builds a fresh one', () => {
    const { w, step, run, events } = setup();
    step({ use: true, yaw: -Math.PI / 2 });
    run(1.5, { mz: 1, yaw: -Math.PI / 2 });
    run(1.5, { mz: -1, yaw: -Math.PI / 2 });
    step({ use: true });
    const id = w.vehicles[0].id;
    run(B.abandon + 5, {});
    expect(events.some((e) => e.type === 'vehicleGone' && e.id === id)).toBe(true);
    expect(w.vehicles.length).toBe(1);
    expect(w.vehicles[0].id).not.toBe(id);
    expect(Math.hypot(w.vehicles[0].pos.x, w.vehicles[0].pos.z)).toBeLessThan(0.01);
  });

  it('a speck of backwards drift does not pin it at a standstill', () => {
    const { step, run, bike } = setup();
    step({ use: true, yaw: -Math.PI / 2 });
    bike().vel = { x: -1e-7, y: 0, z: 0 };
    run(1, { mz: 1, yaw: -Math.PI / 2 });
    expect(bike().vel.x).toBeGreaterThan(5);
  });

  it('bots ride the bikes out of base and across the Basin', { timeout: 60000 }, () => {
    let enters = 0;
    let far = 0;
    // Check across two seeds so equal-cost A* path tie-breaking on a single seed doesn't make this flaky.
    for (const seed of [2, 3]) {
      const m = new Match({ map: 'basin', seed, difficulty: 'normal', humanTeam: -1 });
      const from = new Map<number, { x: number; z: number }>();
      for (let i = 0; i < 90 * 60; i++) {
        m.step();
        for (const e of m.world.events) {
          const p = m.world.players[(e as { p: number }).p];
          if (e.type === 'enter') {
            enters++;
            from.set(e.p, { x: p.pos.x, z: p.pos.z });
          }
          if (e.type === 'exit') {
            const f = from.get(e.p);
            if (f && Math.hypot(p.pos.x - f.x, p.pos.z - f.z) > 50) far++;
          }
        }
      }
    }
    expect(enters).toBeGreaterThanOrEqual(12);
    expect(far).toBeGreaterThanOrEqual(6);
  });

  it('round-trips vehicle pads through the map JSON', () => {
    const m = MAPS.basin();
    const back = parseMap(JSON.parse(mapToJSON(m)));
    expect(back.vehicles!.length).toBe(m.vehicles!.length);
    back.vehicles!.forEach((v, i) => {
      expect(v.kind).toBe(m.vehicles![i].kind);
      expect(v.team).toBe(m.vehicles![i].team);
      expect(v.pos).toEqual(m.vehicles![i].pos);
      expect(v.yaw).toBeCloseTo(m.vehicles![i].yaw, 5);
    });
  });

  it('drives up a terrain slope on the Basin', () => {
    const map = MAPS.basin();
    const w = new World(map, { seed: 1 });
    const a = w.addPlayer('R', 0, false);
    const v = w.vehicles.find((x) => x.team === 0)!;
    a.pos = { x: v.pos.x, y: v.pos.y, z: v.pos.z + 1.6 };
    w.step([{ ...idleInput(-Math.PI / 2, 0), use: true }]);
    expect(a.vehicle).toBe(v.id);
    // From the gate (+x), down off the plateau and on across the valley floor.
    v.pos = { x: -131, y: v.pos.y, z: 0 };
    v.yaw = -Math.PI / 2;
    const y0 = v.pos.y;
    let lo = y0;
    for (let i = 0; i < 60 * 4; i++) {
      w.step([{ ...idleInput(-Math.PI / 2 + Math.max(-0.4, Math.min(0.4, v.pos.z * 0.1)), 0), mz: 1 }]);
      lo = Math.min(lo, v.pos.y);
    }
    expect(lo).toBeLessThan(y0 - 3);
    expect(v.dead).toBe(false);
    expect(v.pos.x).toBeGreaterThan(-90);
  });
});
