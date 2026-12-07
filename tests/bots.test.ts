// Bot fundamentals on a small walled test floor: weapon knowledge for the new
// loadout, leading the Hydra, breaking line of sight when losing, and what a
// bot can perceive (spotting takes time, footsteps carry, crouching is quiet).
import { describe, expect, it } from 'vitest';
import { Bot, spotRate, TeamBoard, type BotProfile, type SpotCue } from '../src/sim/bot.ts';
import { box } from '../src/sim/math.ts';
import { buildNav } from '../src/sim/nav.ts';
import { W } from '../src/sim/weapons.ts';
import { idleInput, TICK, World, type Input, type Player } from '../src/sim/world.ts';
import { walledFlat } from './flatmap.ts';

const sharp = (o: Partial<BotProfile> = {}): BotProfile => ({
  name: 'Test',
  reaction: 0.2,
  turnRate: 11,
  aimError: 0.03,
  evasion: 0,
  aggression: 0.6,
  headHunter: 0,
  tactics: 1,
  lead: 1,
  notice: 6,
  ...o,
});

/** One bot (team 0) against a scripted dummy (team 1). */
function arena(blocks: ReturnType<typeof box>[] = [], profile = sharp(), seed = 5) {
  const map = walledFlat(16, true, ...blocks);
  const nav = buildNav(map);
  const w = new World(map, { seed, scoreLimit: 999 });
  const me = w.addPlayer('Bot', 0, true);
  const dummy = w.addPlayer('Dummy', 1, false);
  const bot = new Bot(w, nav, new TeamBoard(), me.id, profile, seed);
  const run = (secs: number, dummyInput: (t: number) => Partial<Input> = () => ({}), until?: () => boolean) => {
    for (let i = 0; i < Math.round(secs / TICK); i++) {
      const di = { ...idleInput(dummy.yaw, 0), ...dummyInput(i * TICK) };
      w.step([bot.think(TICK), di]);
      if (until?.()) return;
    }
  };
  return { w, me, dummy, bot, run };
}

const place = (p: Player, x: number, z: number, yaw: number) => {
  p.pos = { x, y: 0, z };
  p.prevPos = { ...p.pos };
  p.vel = { x: 0, y: 0, z: 0 };
  p.yaw = yaw;
};

describe('bot weapon knowledge', () => {
  it('out of primary ammo: falls back to the Coil Pistol and keeps fighting', () => {
    const { w, me, dummy, run } = arena();
    place(me, -12, 0, -Math.PI / 2);
    place(dummy, 12, 0, Math.PI / 2);
    me.ammo[W.Carbine] = 0;
    me.ammo[W.Scatter] = 0;
    me.ammo[W.Smg] = 0;
    dummy.health = 100;
    dummy.armour = 0;
    run(4, () => ({ yaw: Math.PI / 2 }));
    expect(me.weapon === W.Pistol || me.weapon === W.Blade).toBe(true);
    expect(dummy.health < 100 || !dummy.alive || dummy.deaths > 0).toBe(true);
    void w;
  });

  it('pulls the Arc Blade on a back turned to it, and cuts the spine', () => {
    const { w, me, dummy, run } = arena();
    place(me, -6, 0, -Math.PI / 2);
    // Dummy stands 6 m ahead looking away (+x), never turning.
    place(dummy, 0, 0, -Math.PI / 2);
    me.ammo[W.Carbine] = 0;
    me.ammo[W.Scatter] = 0;
    me.ammo[W.Smg] = 0;
    dummy.armour = 100;
    let usedBlade = false;
    run(5, () => ({ yaw: -Math.PI / 2 }), () => {
      if (me.weapon === W.Blade) usedBlade = true;
      return dummy.deaths > 0;
    });
    expect(usedBlade).toBe(true);
    expect(dummy.deaths).toBe(1);
    void w;
  });
});

describe('bot aim', () => {
  /** Damage a Hydra bot deals in 6 s to a dummy strafing back and forth at run speed 18 m away. */
  function hydraDamage(lead: number, seed: number): number {
    const { me, dummy, run } = arena([], sharp({ lead, aimError: 0.02 }), seed);
    place(me, -9, 0, -Math.PI / 2);
    place(dummy, 9, 0, Math.PI / 2);
    me.has[W.Hydra] = true;
    me.ammo[W.Hydra] = 30;
    me.ammo[W.Carbine] = 0;
    me.ammo[W.Scatter] = 0;
    me.ammo[W.Smg] = 0;
    me.has[W.Blade] = false; // only the Hydra (a spine cut would end the test)
    dummy.health = 1e6;
    run(6, (t) => ({ yaw: Math.PI / 2, mx: Math.floor(t / 1.2) % 2 ? 1 : -1 }));
    return 1e6 - dummy.health;
  }

  it('leads Hydra rockets against a moving target', () => {
    let led = 0;
    let unled = 0;
    for (const seed of [1, 2, 3]) {
      led += hydraDamage(1, seed);
      unled += hydraDamage(0, seed);
    }
    expect(led).toBeGreaterThan(unled * 1.2);
  });
});

describe('bot tactics', () => {
  it('losing a fight in the open, it breaks line of sight behind cover', () => {
    // A wall to hide behind, 4 m to the bot's side.
    const { w, me, dummy, run } = arena([box(-10, 0, 3, -6, 3, 4)]);
    place(me, -8, 0, -Math.PI / 2);
    place(dummy, 10, 0, Math.PI / 2);
    me.health = 30;
    me.armour = 0;
    dummy.health = 100;
    dummy.armour = 100;
    let hidden = 0;
    run(4, () => ({ yaw: Math.PI / 2 }), () => {
      if (!w.col.clear(w.eye(dummy), w.center(me))) hidden++;
      return false;
    });
    expect(hidden * TICK).toBeGreaterThan(0.8);
  });
});

describe('bot perception', () => {
  const cue = (o: Partial<SpotCue> = {}): SpotCue => ({ angle: 0, dist: 10, speed: 6, crouched: false, firing: false, expected: false, scoped: false, ...o });

  it('spots faster dead ahead, close, moving or shooting; slower off to the side, far off, still or crouched', () => {
    const base = spotRate(4, cue());
    expect(spotRate(4, cue({ angle: 1.5 }))).toBeLessThan(base * 0.4);
    expect(spotRate(4, cue({ dist: 60 }))).toBeLessThan(base * 0.6);
    expect(spotRate(4, cue({ firing: true }))).toBeGreaterThan(base);
    expect(spotRate(4, cue({ expected: true }))).toBeGreaterThan(base);
    const stillFar = spotRate(4, cue({ dist: 30, speed: 0 }));
    expect(stillFar).toBeLessThan(spotRate(4, cue({ dist: 30 })) * 0.7);
    expect(spotRate(4, cue({ dist: 30, speed: 0, crouched: true }))).toBeLessThan(stillFar);
    // Standing still right in front of someone doesn't hide you.
    expect(spotRate(4, cue({ dist: 4, speed: 0 }))).toBeCloseTo(spotRate(4, cue({ dist: 4 })));
    // A better bot spots sooner; a normal one takes a beat on someone running 10 m ahead.
    expect(spotRate(6, cue())).toBeGreaterThan(base);
    expect(1 / base).toBeGreaterThan(0.15);
    expect(1 / base).toBeLessThan(0.4);
  });

  it('has no eyes in the back of its head: a crouched enemy close behind goes unnoticed', () => {
    for (const seed of [1, 2, 3, 4]) {
      const { me, dummy, bot, run } = arena([], sharp(), seed);
      place(me, 0, 0, 0); // looking -z
      place(dummy, 0, 3.5, 0); // 3.5 m behind
      let seen = false;
      run(0.3, () => ({ crouch: true }), () => (seen ||= bot.debugView().visible.has(dummy.id)));
      expect(seen).toBe(false);
      expect(bot.debugView().target).toBe(-1);
    }
  });

  it('hears running footsteps behind it, turns round and finds the runner', () => {
    for (const seed of [1, 2, 3, 4]) {
      const { me, dummy, bot, run } = arena([], sharp(), seed);
      place(me, 0, 0, 0);
      place(dummy, -4, 6, 0);
      let heardAt = -1;
      let seenAt = -1;
      let t = 0;
      run(2, (tt) => ({ mx: Math.floor(tt / 0.8) % 2 ? -1 : 1 }), () => {
        t += TICK;
        const d = bot.debugView();
        if (heardAt < 0 && d.lastKnown) heardAt = t;
        if (seenAt < 0 && d.visible.has(dummy.id)) seenAt = t;
        return seenAt > 0;
      });
      expect(heardAt).toBeGreaterThan(0);
      expect(heardAt).toBeLessThan(0.3);
      expect(seenAt).toBeGreaterThan(0);
      expect(seenAt).toBeLessThan(1.5);
    }
  });
});
