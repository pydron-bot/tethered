// The rest of the arsenal: Flechette SMG, Rail Rifle, Arc Mortar, throwables (Shard,
// Overload, Haze, Tripmine) and their pickups.
import { describe, expect, it } from 'vitest';
import { box } from '../src/sim/math.ts';
import { MORTAR, RAIL, RULES, SMG, T, THROW, THROWABLES, W, WEAPONS } from '../src/sim/weapons.ts';
import { idleInput, World, type GameEvent, type Input } from '../src/sim/world.ts';

import { flatMap } from './flatmap.ts';

/** a at x=-d facing +x towards b at x=0, both on open ground with no plating. Extra blocks optional. */
function duel(d = 10, ...blocks: ReturnType<typeof box>[]) {
  const w = new World(flatMap(...blocks), { seed: 3 });
  const a = w.addPlayer('A', 0, false);
  const b = w.addPlayer('B', 1, false);
  a.pos = { x: -d, y: 0, z: 17 };
  b.pos = { x: 0, y: 0, z: 17 };
  a.armour = b.armour = 0;
  const events: GameEvent[] = [];
  const step = (ai: Partial<Input>, bi: Partial<Input> = {}) => {
    w.step([{ ...idleInput(-Math.PI / 2, 0), ...ai }, { ...idleInput(b.yaw, 0), ...bi }]);
    events.push(...w.events);
  };
  const run = (secs: number, ai: Partial<Input> = {}, bi: Partial<Input> = {}) => {
    for (let i = 0; i < Math.round(secs * 60); i++) step(ai, bi);
  };
  return { w, a, b, step, run, events };
}

const chest = (d: number) => Math.atan2(1.0 - 1.6, d);
const head = (d: number) => Math.atan2(1.62 - 1.6, d);
const give = (p: { has: boolean[]; ammo: number[] }, w: number) => {
  p.has[w] = true;
  p.ammo[w] = WEAPONS[w].maxAmmo;
};

describe('loadout', () => {
  it('spawns with the SMG and two Shard grenades; Rail and Mortar are pickups', () => {
    const { a } = duel();
    expect(a.has[W.Smg]).toBe(true);
    expect(a.ammo[W.Smg]).toBe(WEAPONS[W.Smg].spawnAmmo);
    expect(a.has[W.Rail]).toBe(false);
    expect(a.has[W.Mortar]).toBe(false);
    expect(a.nade).toBe(T.Shard);
    expect(a.nades).toBe(THROW.spawnShards);
  });

  it('a throwable pickup of another kind replaces what you carry; the same kind tops it up', () => {
    const { w, a } = duel();
    expect(w.wants(a, 'mine')).toBe(true);
    (w as unknown as { applyPickup(p: unknown, k: string): boolean }).applyPickup(a, 'mine');
    expect(a.nade).toBe(T.Mine);
    expect(a.nades).toBe(THROWABLES[T.Mine].pickup);
    expect(w.wants(a, 'mine')).toBe(false);
    (w as unknown as { applyPickup(p: unknown, k: string): boolean }).applyPickup(a, 'rail');
    expect(a.has[W.Rail]).toBe(true);
    expect(a.ammo[W.Rail]).toBe(WEAPONS[W.Rail].pickupAmmo);
  });
});

describe('flechette smg', () => {
  it('hoses darts; damage falls off past its range', () => {
    const near = duel(8);
    near.step({ weapon: W.Smg });
    near.run(0.4, { pitch: chest(8) });
    near.step({ pitch: chest(8), fire: true });
    expect(100 - near.b.health).toBeGreaterThan(0);
    const far = duel(45);
    far.step({ weapon: W.Smg });
    far.run(0.4, { pitch: chest(45) });
    // Several shots so spread doesn't decide it.
    far.run(1, { pitch: chest(45), fire: true });
    const hits = far.events.filter((e) => e.type === 'hit');
    for (const h of hits) if (h.type === 'hit') expect(h.damage).toBeLessThan(SMG.damage * 0.75);
  });

  it('ricochet darts bounce off a wall once and can hit round it', () => {
    // A wall square across the line of fire: darts at it come back.
    const { a, step, events } = duel(10, box(-3, 0, 10, -2, 4, 24));
    a.pos = { x: -8, y: 0, z: 17 };
    step({ weapon: W.Smg });
    for (let i = 0; i < 20; i++) step({});
    step({ alt: true });
    expect(a.ricochetT).toBeGreaterThan(0);
    step({ fire: true });
    const tracers = events.filter((e) => e.type === 'tracer' && e.weapon === W.Smg);
    expect(tracers.length).toBe(2);
  });
});

describe('rail rifle', () => {
  it('charges while fire is held and shoots on release: tap = min damage', () => {
    const { a, b, step } = duel(30);
    give(a, W.Rail);
    step({ weapon: W.Rail });
    for (let i = 0; i < 30; i++) step({ pitch: chest(30), ads: true });
    step({ pitch: chest(30), ads: true, fire: true });
    expect(a.railCharge).toBeGreaterThan(0);
    step({ pitch: chest(30), ads: true });
    expect(100 - b.health).toBeCloseTo((RAIL.minDamage + (RAIL.maxDamage - RAIL.minDamage) * (1 / 60 / RAIL.chargeTime) * 1) * RULES.damageScale, 0);
  });

  it('a full-charge headshot severs a fresh frame', () => {
    const { a, b, run, step, events } = duel(40);
    give(a, W.Rail);
    b.armour = 50;
    step({ weapon: W.Rail });
    run(0.5, { pitch: head(40), ads: true });
    run(RAIL.chargeTime + 0.1, { pitch: head(40), ads: true, fire: true });
    expect(a.railCharge).toBe(1);
    step({ pitch: head(40), ads: true });
    expect(b.alive).toBe(false);
    expect(events.some((e) => e.type === 'kill' && e.weapon === 'rail' && e.head)).toBe(true);
  });
});

describe('arc mortar', () => {
  it('lobbed charges bounce and burst on their timer', () => {
    const { w, a, step, run, events } = duel(20);
    give(a, W.Mortar);
    step({ weapon: W.Mortar });
    run(0.4);
    step({ fire: true, pitch: -0.3 });
    expect(w.projectiles.filter((p) => p.kind === 'mortar').length).toBe(1);
    run(MORTAR.fuse + 0.1);
    expect(events.some((e) => e.type === 'explode' && e.kind === 'mortar')).toBe(true);
    expect(w.projectiles.length).toBe(0);
  });

  it('a sticky charge clings to a frame and alt detonates it by hand', () => {
    const { w, a, b, step, run, events } = duel(6);
    give(a, W.Mortar);
    step({ weapon: W.Mortar });
    run(0.4);
    // Flat and low at the target's middle: the sticky's upward kick puts it about chest high.
    step({ alt: true, pitch: -0.25 });
    run(0.5);
    const s = w.projectiles.find((p) => p.kind === 'sticky');
    expect(s?.stuckTo).toBe(b.id);
    step({ alt: true });
    expect(events.some((e) => e.type === 'explode' && e.kind === 'sticky')).toBe(true);
    expect(b.health).toBeLessThan(100);
  });

  it('stickies fizzle when their owner goes down', () => {
    const { w, a, step, run } = duel(6);
    give(a, W.Mortar);
    step({ weapon: W.Mortar });
    run(0.4);
    step({ alt: true, pitch: -1.2 });
    run(0.5);
    expect(w.projectiles.some((p) => p.kind === 'sticky')).toBe(true);
    w.devKill(a);
    step({});
    expect(w.projectiles.some((p) => p.kind === 'sticky')).toBe(false);
  });
});

describe('throwables', () => {
  it('G throws on release; cooking shortens the fuse', () => {
    const { w, a, step } = duel(20);
    for (let i = 0; i < 30; i++) step({ throw: true });
    step({});
    const g = w.projectiles.find((p) => p.kind === 'shard')!;
    expect(g).toBeDefined();
    expect(g.fuse).toBeCloseTo(THROW.shard.fuse - 31 / 60, 1);
    expect(a.nades).toBe(THROW.spawnShards - 1);
  });

  it('a Shard held past its fuse goes off in your hand', () => {
    const { a, run, events } = duel(20);
    run(THROW.shard.fuse + 0.1, { throw: true });
    expect(events.some((e) => e.type === 'explode' && e.kind === 'shard')).toBe(true);
    expect(a.health).toBeLessThan(100);
  });

  it('an Overload whites out an enemy looking at it, worse than one looking away', () => {
    const { w, a, b } = duel(10);
    const c = w.addPlayer('C', 1, false);
    c.pos = { x: 0, y: 0, z: 22 };
    b.yaw = Math.PI / 2; // facing -x, towards the blast
    c.yaw = -Math.PI / 2; // facing away
    w.blast({ x: -4, y: 1.5, z: 19 }, 'overload', a);
    expect(b.blindT).toBeGreaterThan(1.5);
    expect(c.blindT).toBeGreaterThan(0);
    expect(c.blindT).toBeLessThan(b.blindT);
    expect(a.blindT).toBeLessThan(b.blindT);
  });

  it('Haze blocks sight lines through the cloud, not around it', () => {
    const { w, a } = duel(10);
    w.blast({ x: -5, y: 0.3, z: 17 }, 'haze', a);
    for (let i = 0; i < 60; i++) w.step([]);
    expect(w.hazeBlocks({ x: -10, y: 1.5, z: 17 }, { x: 0, y: 1.5, z: 17 })).toBe(true);
    expect(w.hazeBlocks({ x: -10, y: 1.5, z: 30 }, { x: 0, y: 1.5, z: 30 })).toBe(false);
    for (let i = 0; i < 60 * (THROW.haze.life + 1); i++) w.step([]);
    expect(w.clouds.length).toBe(0);
  });

  it('a Tripmine arms, then goes off when an enemy walks into it', () => {
    const { w, a, b, step, run, events } = duel(10);
    a.nade = T.Mine;
    a.nades = 2;
    step({ throw: true, pitch: -1.4 });
    step({ pitch: -1.4 });
    expect(w.mines.length).toBe(1);
    b.pos = { x: w.mines[0].pos.x + 1, y: 0, z: 17 };
    step({});
    expect(events.some((e) => e.type === 'explode' && e.kind === 'mine')).toBe(false); // not armed yet
    b.pos = { x: 20, y: 0, z: 17 };
    run(THROW.mine.arm);
    b.pos = { x: w.mines[0].pos.x + 1.5, y: 0, z: 17 };
    step({});
    expect(events.some((e) => e.type === 'explode' && e.kind === 'mine')).toBe(true);
    expect(b.health).toBeLessThan(100);
  });

  it('a wire-mode Tripmine trips on its laser, and shooting a mine sets it off', () => {
    // A wall in front to plant on: the laser runs back out along -x.
    const { w, a, b, step, run, events } = duel(10, box(-5, 0, 10, -4, 4, 24));
    a.pos = { x: -7, y: 0, z: 17 };
    a.nade = T.Mine;
    a.nades = 2;
    step({ throwAlt: true });
    step({});
    const m = w.mines[0];
    expect(m.wire).toBe(true);
    expect(m.end.x).toBeLessThan(m.pos.x - 5);
    run(THROW.mine.arm + 0.1);
    b.pos = { x: m.pos.x - 8, y: 0, z: m.pos.z - 3 };
    step({});
    expect(w.mines.length).toBe(1);
    b.pos = { x: m.pos.x - 8, y: 0, z: m.pos.z };
    step({});
    expect(w.mines.length).toBe(0);
    expect(events.some((e) => e.type === 'explode' && e.kind === 'mine')).toBe(true);
  });

  it('enemy fire detonates a planted mine', () => {
    const { w, a, b, step, run } = duel(10);
    b.nade = T.Mine;
    b.nades = 1;
    b.pos = { x: 0, y: 0, z: 17 };
    // B plants at its feet, then walks off.
    step({}, { throw: true, pitch: -1.5 });
    step({}, { pitch: -1.5 });
    expect(w.mines.length).toBe(1);
    b.pos = { x: 30, y: 0, z: 30 };
    const m = w.mines[0];
    const dx = m.pos.x - a.pos.x;
    const pitch = Math.atan2(m.pos.y - 1.6, dx);
    step({ weapon: W.Pistol });
    run(0.3, { pitch });
    step({ pitch, fire: true });
    expect(w.mines.length).toBe(0);
  });
});
