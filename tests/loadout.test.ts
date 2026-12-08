// Coil Pistol and Arc Blade: the always-carried loadout.
import { describe, expect, it } from 'vitest';
import { BLADE, CARBINE, PISTOL, RULES, W, WEAPONS } from '../src/sim/weapons.ts';
import { idleInput, World, type GameEvent, type Input, type KillWeapon } from '../src/sim/world.ts';

import { flatMap } from './flatmap.ts';

const map = flatMap();

/** a at x=-d facing +x towards b at x=0, both on open ground with no plating. */
function duel(d = 10) {
  const w = new World(map, { seed: 3 });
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
  return { w, a, b, step, events };
}

const kills = (ev: GameEvent[]) => ev.filter((e): e is Extract<GameEvent, { type: 'kill' }> => e.type === 'kill');
const chest = (d: number) => Math.atan2(1.0 - 1.6, d);

describe('loadout', () => {
  it('every frame spawns with the pistol (full magazine) and the blade', () => {
    const w = new World(map);
    const p = w.addPlayer('x', 0, false);
    expect(p.has[W.Pistol]).toBe(true);
    expect(p.has[W.Blade]).toBe(true);
    expect(p.ammo[W.Pistol]).toBe(PISTOL.mag);
    expect(WEAPONS[W.Pistol].name).toBe('Coil Pistol');
    expect(WEAPONS[W.Blade].name).toBe('Arc Blade');
  });

  it('runs dry on carbine, SMG and scatter, falls back to the pistol, never to nothing', () => {
    const { w, a, step } = duel();
    a.ammo[W.Carbine] = 0;
    a.ammo[W.Scatter] = 0;
    a.ammo[W.Smg] = 0;
    for (let i = 0; i < 30; i++) step({});
    expect(a.weapon).toBe(W.Pistol);
    void w;
  });

  it('ammo crates do not count the pistol magazine as missing ammo', () => {
    const w = new World(map);
    const p = w.addPlayer('x', 0, false);
    p.ammo[W.Carbine] = WEAPONS[W.Carbine].maxAmmo;
    p.ammo[W.Scatter] = WEAPONS[W.Scatter].maxAmmo;
    p.ammo[W.Smg] = WEAPONS[W.Smg].maxAmmo;
    p.ammo[W.Pistol] = 0;
    expect(w.wants(p, 'ammo')).toBe(false);
  });
});

describe('coil pistol', () => {
  it('is accurate at range: 22 a shot, double on the head', () => {
    const { a, b, step } = duel(30);
    step({ weapon: W.Pistol });
    for (let i = 0; i < 20; i++) step({ pitch: chest(30) });
    expect(a.weapon).toBe(W.Pistol);
    step({ pitch: chest(30), fire: true });
    expect(100 - b.health).toBeCloseTo(PISTOL.damage * RULES.damageScale, 5);
    const { b: b2, step: step2 } = duel(30);
    step2({ weapon: W.Pistol });
    for (let i = 0; i < 20; i++) step2({ pitch: Math.atan2(1.62 - 1.6, 30) });
    step2({ pitch: Math.atan2(1.62 - 1.6, 30), fire: true });
    expect(100 - b2.health).toBeCloseTo(PISTOL.damage * PISTOL.headMult * RULES.damageScale, 5);
  });

  it('semi-auto refire, then reloads itself when the magazine runs out', () => {
    const { a, step, events } = duel(30);
    step({ weapon: W.Pistol });
    for (let i = 0; i < 20; i++) step({});
    const shots = () => events.filter((e) => e.type === 'fire' && e.p === a.id).length;
    for (let i = 0; i < 60; i++) step({ fire: true, pitch: 0.3 });
    // 1 s of holding the trigger: about 1 / refire shots, not one per tick.
    expect(shots()).toBeGreaterThanOrEqual(3);
    expect(shots()).toBeLessThanOrEqual(Math.ceil(1 / PISTOL.refire) + 1);
    for (let i = 0; i < 120; i++) step({ fire: true, pitch: 0.3 });
    expect(events.some((e) => e.type === 'reload' && e.p === a.id)).toBe(true);
    expect(a.weapon).toBe(W.Pistol);
  });

  it('fan fire dumps the whole magazine in well under a second', () => {
    const { a, b, step, events } = duel(5);
    step({ weapon: W.Pistol });
    for (let i = 0; i < 20; i++) step({ pitch: chest(5) });
    step({ pitch: chest(5), alt: true });
    for (let i = 0; i < 40; i++) step({ pitch: chest(5) });
    const fan = events.filter((e) => e.type === 'fire' && e.p === a.id && e.alt);
    expect(fan.length).toBe(PISTOL.mag);
    expect(a.reloadT).toBeGreaterThan(0);
    expect(b.health).toBeLessThan(100 - PISTOL.fan.damage * 3);
  });
});

describe('arc blade', () => {
  it('slashes for ~40 at arm\'s length, but not across the room', () => {
    const { b, step } = duel(1.6);
    step({ weapon: W.Blade });
    for (let i = 0; i < 12; i++) step({});
    step({ fire: true });
    expect(100 - b.health).toBeCloseTo(BLADE.damage * RULES.damageScale, 5);
    const far = duel(6);
    far.step({ weapon: W.Blade });
    for (let i = 0; i < 12; i++) far.step({});
    far.step({ fire: true });
    expect(far.b.health).toBe(100);
  });

  it('lunge dashes in and stabs for ~65 from the front', () => {
    const { a, b, step, events } = duel(4);
    b.yaw = Math.PI / 2; // facing a
    step({ weapon: W.Blade });
    for (let i = 0; i < 12; i++) step({}, { yaw: Math.PI / 2 });
    const x0 = a.pos.x;
    step({ alt: true }, { yaw: Math.PI / 2 });
    for (let i = 0; i < 20; i++) step({}, { yaw: Math.PI / 2 });
    expect(a.pos.x - x0).toBeGreaterThan(1.5);
    expect(100 - b.health).toBeCloseTo(BLADE.lunge.damage * RULES.damageScale, 5);
    expect(kills(events).length).toBe(0);
  });

  it('a lunge from behind severs the uplink spine: instant kill through plating and overshield', () => {
    const { a, b, step, events } = duel(4);
    b.yaw = -Math.PI / 2; // facing away from a
    b.armour = 100;
    b.shield = 100;
    step({ weapon: W.Blade });
    for (let i = 0; i < 12; i++) step({}, { yaw: -Math.PI / 2 });
    step({ alt: true }, { yaw: -Math.PI / 2 });
    for (let i = 0; i < 20; i++) step({}, { yaw: -Math.PI / 2 });
    expect(b.alive).toBe(false);
    const k = kills(events);
    expect(k.length).toBe(1);
    expect(k[0].weapon).toBe('spine' satisfies KillWeapon);
    expect(k[0].killer).toBe(a.id);
  });

  it('a whiffed lunge (even jumped) ends at run speed: no long-jump trick', () => {
    const { a, step } = duel(30);
    step({ weapon: W.Blade });
    for (let i = 0; i < 12; i++) step({});
    step({ alt: true });
    step({ jump: true, mz: 1 });
    for (let i = 0; i < 20; i++) step({ mz: 1 });
    expect(Math.hypot(a.vel.x, a.vel.z)).toBeLessThanOrEqual(9 + 1e-6);
  });

  it('lunge has a cooldown', () => {
    const { a, step, events } = duel(20);
    step({ weapon: W.Blade });
    for (let i = 0; i < 12; i++) step({});
    step({ alt: true });
    step({});
    step({ alt: true });
    for (let i = 0; i < 30; i++) step({});
    step({ alt: true });
    const lunges = events.filter((e) => e.type === 'fire' && e.p === a.id && e.alt);
    expect(lunges.length).toBe(1);
  });
});

describe('pulse carbine', () => {
  const bodyHits = (d: number) => {
    const { b, step, events } = duel(d);
    for (let i = 0; i < 60 * 6; i++) {
      b.health = 100; // keep the target standing
      // Single taps (no bloom), so the hit rate far out stays testable.
      step({ fire: i % 12 === 0, weapon: W.Carbine, pitch: chest(d) });
    }
    return events.filter((e): e is Extract<GameEvent, { type: 'hit' }> => e.type === 'hit' && !e.head && e.kind === 'carbine');
  };

  it('loses damage with range (CARBINE.falloff)', () => {
    const near = bodyHits(10);
    const far = bodyHits(CARBINE.falloff.end + 5);
    expect(near.length).toBeGreaterThan(5);
    expect(far.length).toBeGreaterThan(2);
    for (const h of near) expect(h.damage).toBeCloseTo(CARBINE.damage * RULES.damageScale);
    for (const h of far) expect(h.damage).toBeCloseTo(CARBINE.damage * CARBINE.falloff.min * RULES.damageScale);
  });

  it('blooms under sustained fire and settles when you let go', () => {
    const { a, step } = duel(10);
    for (let i = 0; i < 60; i++) step({ fire: true, weapon: W.Carbine });
    expect(a.bloom).toBeGreaterThan(0.8);
    for (let i = 0; i < 60; i++) step({ weapon: W.Carbine });
    expect(a.bloom).toBe(0);
  });
});
