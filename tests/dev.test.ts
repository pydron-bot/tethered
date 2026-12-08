// Dev panel internals that don't need a browser: sim-side cheat flags, tuning
// presets (de)serialisation, "copy as code" and the time-scale stepper.
import { afterEach, describe, expect, it } from 'vitest';
import { giveAll, killEnemies, setCheat, syncCheats } from '../src/dev/cheats.ts';
import {
  applyStoredTuning,
  copyAsCode,
  fmtNum,
  loadOverrides,
  loadPresets,
  needsRestart,
  parseTuning,
  PRESETS_KEY,
  saveOverrides,
  savePresets,
  serialise,
  sourceOf,
  TUNING_KEY,
} from '../src/dev/presets.ts';
import { maxSteps, newClock, stepsFor } from '../src/dev/timestep.ts';
import { Match } from '../src/sim/match.ts';
import { MOVE } from '../src/sim/physics.ts';
import { diffTuning, getValue, resetTuning } from '../src/sim/tuning.ts';
import { CARBINE, W, WEAPONS } from '../src/sim/weapons.ts';
import { idleInput, TICK, World, type Input } from '../src/sim/world.ts';
import { flatMap } from './flatmap.ts';

afterEach(() => resetTuning());

/** Two frames facing each other on a flat floor, 10 m apart. */
function duel() {
  const w = new World(flatMap(), { seed: 3, scoreLimit: 999 });
  const a = w.addPlayer('A', 0, false);
  const b = w.addPlayer('B', 1, false);
  a.pos = { x: -5, y: 0, z: 0 };
  b.pos = { x: 5, y: 0, z: 0 };
  a.yaw = -Math.PI / 2; // facing +x
  b.yaw = Math.PI / 2;
  const step = (ia: Partial<Input> = {}, ib: Partial<Input> = {}) =>
    w.step([{ ...idleInput(a.yaw, a.pitch), ...ia }, { ...idleInput(b.yaw, b.pitch), ...ib }]);
  return { w, a, b, step };
}

class MemStorage {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}
const mem = () => new MemStorage() as unknown as Storage;

describe('cheats (sim side)', () => {
  it('god mode stops all damage; off again, damage lands', () => {
    const { b, step } = duel();
    setCheat(b, 'god', true);
    for (let i = 0; i < 120; i++) step({ fire: true });
    expect(b.health).toBe(100);
    expect(b.armour).toBeGreaterThan(0);
    expect(b.alive).toBe(true);
    setCheat(b, 'god', false);
    expect(b.cheat).toBeUndefined(); // all off: back to a normal frame
    for (let i = 0; i < 60; i++) step({ fire: true });
    expect(b.health + b.armour).toBeLessThan(150);
  });

  it('infinite ammo never runs dry (and keeps the pistol magazine full)', () => {
    const { a, step } = duel();
    setCheat(a, 'infiniteAmmo', true);
    for (let i = 0; i < 600; i++) step({ fire: true }); // 10 s of carbine fire: 100 rounds
    expect(a.ammo[W.Carbine]).toBeGreaterThanOrEqual(WEAPONS[W.Carbine].maxAmmo - 1);
    step({ weapon: W.Pistol });
    for (let i = 0; i < 120; i++) step({ fire: i % 2 === 0 });
    expect(a.ammo[W.Pistol]).toBeGreaterThanOrEqual(7);
    expect(a.reloadT).toBe(0);
  });

  it('without the cheat ammo is spent as normal', () => {
    const { a, step } = duel();
    const n0 = a.ammo[W.Carbine];
    for (let i = 0; i < 60; i++) step({ fire: true });
    expect(a.ammo[W.Carbine]).toBeLessThan(n0 - 5);
  });

  it('noclip flies through walls and ignores gravity', () => {
    const w = new World(flatMap({ min: { x: 2, y: 0, z: -5 }, max: { x: 3, y: 6, z: 5 } }), { seed: 1 });
    const p = w.addPlayer('A', 0, false);
    p.pos = { x: 0, y: 0, z: 0 };
    setCheat(p, 'noclip', true);
    for (let i = 0; i < 60; i++) w.step([{ ...idleInput(-Math.PI / 2, 0), mz: 1 }]); // through the block at x 2..3
    expect(p.pos.x).toBeGreaterThan(6);
    const y = p.pos.y;
    for (let i = 0; i < 30; i++) w.step([idleInput(-Math.PI / 2, 0)]);
    expect(p.pos.y).toBeCloseTo(y, 5); // hovering
    for (let i = 0; i < 30; i++) w.step([{ ...idleInput(-Math.PI / 2, 0), jump: true }]);
    expect(p.pos.y).toBeGreaterThan(y + 5);
  });

  it('freeze bots: bots stop thinking, frames stand still; unfrozen they move again', () => {
    const m = new Match({ difficulty: 'normal', humanTeam: -1, seed: 4, map: 'yard' });
    for (let i = 0; i < 120; i++) m.step();
    m.world.dev.freezeBots = true;
    for (let i = 0; i < 180; i++) m.step(); // let jumps, dodges and pad launches already under way land
    const pos = m.world.players.map((p) => ({ ...p.pos }));
    const spawned = m.world.players.map((p) => (p.alive ? p.spawnT : -1));
    const shots = () => m.world.events.filter((e) => e.type === 'fire').length;
    let fired = 0;
    for (let i = 0; i < 60; i++) {
      m.step();
      fired += shots();
    }
    expect(fired).toBe(0);
    // (frames that respawned meanwhile don't count)
    const moved = m.world.players.filter((p, i) => p.alive && p.spawnT === spawned[i] && Math.hypot(p.pos.x - pos[i].x, p.pos.z - pos[i].z) > 0.5);
    expect(moved.length).toBe(0);
    m.world.dev.freezeBots = false;
    for (let i = 0; i < 60; i++) m.step();
    const movedAfter = m.world.players.filter((p, i) => Math.hypot(p.pos.x - pos[i].x, p.pos.z - pos[i].z) > 0.5);
    expect(movedAfter.length).toBeGreaterThan(2);
  });

  it('bots ignore a frame with the ignored cheat', () => {
    const run = (ignored: boolean) => {
      const m = new Match({ difficulty: 'hard', humanTeam: 0, seed: 9, map: 'yard' });
      const me = m.world.players[m.human];
      if (ignored) setCheat(me, 'ignored', true);
      let hitsOnMe = 0;
      for (let i = 0; i < 60 * 60; i++) {
        m.step(idleInput(me.yaw, me.pitch));
        for (const e of m.world.events) if (e.type === 'hit' && e.victim === me.id && e.attacker !== me.id) hitsOnMe++;
      }
      return hitsOnMe;
    };
    const seen = run(false);
    const ignored = run(true);
    expect(seen).toBeGreaterThan(10);
    expect(ignored).toBeLessThan(seen * 0.2); // only stray fire
  });

  it('dev kills change no score; syncCheats and giveAll', () => {
    const { w, a, b } = duel();
    expect(killEnemies(w, a.team)).toBe(1);
    expect(b.alive).toBe(false);
    expect(w.score).toEqual([0, 0]);
    syncCheats(a, { god: true, infiniteAmmo: false, noclip: false, ignored: true });
    expect(a.cheat).toEqual({ god: true, infiniteAmmo: false, noclip: false, ignored: true });
    syncCheats(a, { god: false, infiniteAmmo: false, noclip: false, ignored: false });
    expect(a.cheat).toBeUndefined();
    giveAll(a);
    expect(a.has.every(Boolean)).toBe(true);
    expect(a.ammo[W.Hydra]).toBe(WEAPONS[W.Hydra].maxAmmo);
  });
});

describe('tuning presets', () => {
  it('auto-saved overrides round-trip and apply at boot', () => {
    const s = mem();
    saveOverrides({ 'move.run': 11, 'carbine.damage': 14 }, s);
    expect(JSON.parse(s.getItem(TUNING_KEY)!)).toEqual({ 'move.run': 11, 'carbine.damage': 14 });
    expect(applyStoredTuning(s)).toEqual({ 'move.run': 11, 'carbine.damage': 14 });
    expect(MOVE.run).toBe(11);
    expect(CARBINE.damage).toBe(14);
    expect(diffTuning()).toEqual({ 'move.run': 11, 'carbine.damage': 14 });
    saveOverrides({}, s);
    expect(s.getItem(TUNING_KEY)).toBeNull();
  });

  it('ignores junk in storage', () => {
    const s = mem();
    s.setItem(TUNING_KEY, '{ not json');
    expect(loadOverrides(s)).toEqual({});
    s.setItem(TUNING_KEY, JSON.stringify({ 'move.run': 'fast', 'move.jump': 8, x: null }));
    expect(loadOverrides(s)).toEqual({ 'move.jump': 8 });
    s.setItem(PRESETS_KEY, JSON.stringify({ a: { 'move.run': 10 }, b: 5 }));
    expect(loadPresets(s)).toEqual({ a: { 'move.run': 10 } });
  });

  it('named presets save and load', () => {
    const s = mem();
    savePresets({ fast: { 'move.run': 12 }, slow: { 'move.run': 6 } }, s);
    expect(loadPresets(s)).toEqual({ fast: { 'move.run': 12 }, slow: { 'move.run': 6 } });
  });

  it('serialises sorted and parses back: a tune, a preset set, unknown paths', () => {
    const text = serialise({ 'move.run': 10, 'carbine.damage': 12 });
    expect(text.indexOf('carbine.damage')).toBeLessThan(text.indexOf('move.run'));
    expect(parseTuning(text)).toEqual({ overrides: { 'carbine.damage': 12, 'move.run': 10 }, presets: null, unknown: [] });
    const set = parseTuning(serialise({ b: { 'move.run': 10 }, a: { 'old.thing': 1 } }));
    expect(set.overrides).toBeNull();
    expect(set.presets).toEqual({ a: { 'old.thing': 1 }, b: { 'move.run': 10 } });
    expect(set.unknown).toEqual(['old.thing']);
    expect(() => parseTuning('[1,2]')).toThrow();
    expect(() => parseTuning('nope')).toThrow();
  });

  it('copy as code names the source and the change', () => {
    expect(sourceOf('carbine.emp.radius')).toBe('weapons.ts CARBINE.emp.radius');
    expect(sourceOf('move.run')).toBe('physics.ts MOVE.run');
    expect(sourceOf('bots.hard.aimError')).toBe("bot.ts BOT_DIFF.hard.aimError");
    expect(sourceOf('weapons.carbine.maxAmmo')).toBe("weapons.ts WEAPONS[id 'carbine'].maxAmmo");
    const code = copyAsCode({ 'carbine.damage': 14, 'move.run': 9.5, 'weapons.scatter.maxAmmo': 50, 'move.jump': getValue('move.jump')! });
    expect(code.split('\n')).toEqual([
      '// TETHER tuning: 3 changes to make in src/sim/',
      'physics.ts MOVE.run: 7.8 → 9.5',
      'weapons.ts CARBINE.damage: 10 → 14',
      "weapons.ts WEAPONS[id 'scatter'].maxAmmo: 40 → 50",
    ]);
    expect(copyAsCode({})).toMatch(/no changes/);
    expect(fmtNum(0.1 + 0.2)).toBe('0.3');
  });

  it('knows which tunables need a new match', () => {
    expect(needsRestart('bots.hard.aimError')).toBe(true);
    expect(needsRestart('move.gravity')).toBe(true);
    expect(needsRestart('move.airControl')).toBe(false);
    expect(needsRestart('carbine.damage')).toBe(false);
  });
});

describe('time-scale stepper', () => {
  const frames = (scale: number, n: number, dt = 1 / 60) => {
    const c = newClock();
    c.scale = scale;
    let ticks = 0;
    for (let i = 0; i < n; i++) ticks += stepsFor(c, dt);
    return ticks;
  };

  it('runs 60 ticks per real second at 1×, scaled at other speeds', () => {
    expect(Math.abs(frames(1, 60) - 60)).toBeLessThanOrEqual(1);
    expect(Math.abs(frames(0.25, 120) - 30)).toBeLessThanOrEqual(1);
    expect(Math.abs(frames(0.1, 600) - 60)).toBeLessThanOrEqual(1);
    expect(Math.abs(frames(4, 60) - 240)).toBeLessThanOrEqual(1);
    expect(Math.abs(frames(2, 30, 1 / 30) - 120)).toBeLessThanOrEqual(1);
  });

  it('caps steps per frame and drops the debt', () => {
    const c = newClock();
    expect(stepsFor(c, 1)).toBe(maxSteps(1));
    expect(c.acc).toBe(0);
    c.scale = 4;
    expect(stepsFor(c, 1)).toBe(maxSteps(4));
    expect(maxSteps(4)).toBe(24);
  });

  it('paused: no ticks except queued single steps', () => {
    const c = newClock();
    c.paused = true;
    expect(stepsFor(c, 0.5)).toBe(0);
    c.pending = 2;
    expect(stepsFor(c, 1 / 60)).toBe(2);
    expect(stepsFor(c, 1 / 60)).toBe(0);
    expect(c.acc).toBe(0);
    c.paused = false;
    c.pending = 3; // stale steps don't carry into running time
    expect(stepsFor(c, TICK * 0.5)).toBe(0);
  });

  it('a match is tick-for-tick the same at any time scale', () => {
    const run = (scale: number) => {
      const m = new Match({ difficulty: 'normal', humanTeam: -1, seed: 2, map: 'yard' });
      const c = newClock();
      c.scale = scale;
      while (m.world.tick < 300) {
        const n = Math.min(stepsFor(c, 1 / 60), 300 - m.world.tick);
        for (let i = 0; i < n; i++) m.step();
      }
      return m.world.players.map((p) => [p.pos.x, p.pos.z, p.health, p.kills]);
    };
    expect(run(0.25)).toEqual(run(4));
  });
});
