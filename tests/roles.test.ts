// Roles (roles.ts): loadouts, the four abilities, Sentries, cloak vs bots, objective bonuses.
import { describe, expect, it } from 'vitest';
import { Match } from '../src/sim/match.ts';
import { Role, ROLE_TUNING, ROLES, teamRoles } from '../src/sim/roles.ts';
import { RULES, T, W, WEAPONS } from '../src/sim/weapons.ts';
import { idleInput, World, type GameEvent, type Input } from '../src/sim/world.ts';

import { flatMap } from './flatmap.ts';

/** a (role ra, team 0) at x=-d facing +x towards b (role rb, team 1) at x=0. Roles on. */
function duel(ra: number, rb: number, d = 10) {
  const w = new World(flatMap(), { seed: 3, roles: true });
  const a = w.addPlayer('A', 0, false, ra);
  const b = w.addPlayer('B', 1, false, rb);
  a.pos = { x: -d, y: 0, z: 17 };
  b.pos = { x: 0, y: 0, z: 17 };
  a.yaw = -Math.PI / 2;
  b.yaw = Math.PI / 2;
  const events: GameEvent[] = [];
  const step = (ai: Partial<Input> = {}, bi: Partial<Input> = {}) => {
    w.step([{ ...idleInput(a.yaw, 0), ...ai }, { ...idleInput(b.yaw, 0), ...bi }]);
    events.push(...w.events);
  };
  const run = (secs: number, ai: Partial<Input> = {}, bi: Partial<Input> = {}) => {
    for (let i = 0; i < Math.round(secs * 60); i++) step(ai, bi);
  };
  return { w, a, b, step, run, events };
}

describe('loadouts', () => {
  it('the Infiltrator Marksman spawns with a Rail Rifle instead of the SMG', () => {
    const w = new World(flatMap(), { seed: 3, roles: true });
    const m = w.addPlayer('M', 0, false, Role.Infiltrator, 1);
    expect(m.has[W.Rail]).toBe(true);
    expect(m.has[W.Smg]).toBe(false);
    expect(m.ammo[W.Rail]).toBe(ROLES[Role.Infiltrator].alt!.ammo);
    expect(m.weapon).toBe(W.Rail);
    expect(m.nade).toBe(T.Overload);
    // Roles without an alternative ignore the loadout.
    const e = w.addPlayer('E', 1, false, Role.Engineer, 1);
    expect(e.loadout).toBe(0);
    expect(e.weapon).toBe(W.Carbine);
  });

  it('some bot Infiltrators go Marksman, more on open ground', () => {
    let arena = 0;
    let open = 0;
    for (let seed = 1; seed <= 12; seed++) {
      for (const p of new Match({ map: 'railhead', seed, difficulty: 'normal', humanTeam: -1 }).world.players) if (p.loadout === 1) arena++;
      for (const p of new Match({ map: 'basin', seed, difficulty: 'normal', humanTeam: -1 }).world.players) if (p.loadout === 1) open++;
    }
    expect(arena).toBeGreaterThan(0);
    expect(open).toBeGreaterThan(arena);
  });

  it('each role spawns with blade, pistol, its primaries and its throwable', () => {
    for (const r of ROLES) {
      const { a } = duel(r.id, 0);
      const primaries = [W.Carbine, W.Scatter, W.Smg].filter((i) => a.has[i]);
      expect(primaries.sort()).toEqual([r.primary, ...r.also].sort());
      expect(a.has[W.Blade] && a.has[W.Pistol]).toBe(true);
      expect(a.has[W.Hydra] || a.has[W.Rail] || a.has[W.Mortar]).toBe(false);
      expect(a.weapon).toBe(r.primary);
      expect(a.nade).toBe(r.throwable);
      expect(a.nades).toBe(ROLE_TUNING.nades[r.key]);
      expect(a.armour).toBe(RULES.spawnArmour + ROLE_TUNING.plating[r.key]);
    }
  });

  it('a new role applies at the next re-tether', () => {
    const { w, a, run } = duel(Role.Assault, Role.Assault);
    a.nextRole = Role.Support;
    expect(a.role).toBe(Role.Assault);
    w.devKill(a);
    run(RULES.respawnTime + 0.2);
    expect(a.alive).toBe(true);
    expect(a.role).toBe(Role.Support);
    expect(a.nade).toBe(T.Haze);
  });

  it('roles off: everyone carries every primary and abilities do nothing', () => {
    const w = new World(flatMap(), { seed: 1 });
    const a = w.addPlayer('A', 0, false, Role.Assault);
    expect(a.has[W.Carbine] && a.has[W.Scatter] && a.has[W.Smg]).toBe(true);
    w.step([{ ...idleInput(), ability: true }]);
    expect(a.shield).toBe(0);
    expect(a.abilityCd).toBe(0);
  });

  it('matches have roles on with a spread of every role per team; the Firing Range has them off', () => {
    const m = new Match({ difficulty: 'normal', humanTeam: 0, humanRole: Role.Engineer, seed: 2, map: 'terminal' });
    expect(m.world.settings.roles).toBe(true);
    expect(m.world.players[m.human].role).toBe(Role.Engineer);
    for (const t of [0, 1]) {
      const roles = new Set(m.world.players.filter((p) => p.team === t).map((p) => p.role));
      expect(roles.size).toBe(4);
    }
    expect(new Match({ difficulty: 'normal', humanTeam: 0, map: 'range', seed: 1 }).world.settings.roles).toBe(false);
    expect(teamRoles(8, () => 0.5).filter((r) => r === Role.Assault).length).toBe(3);
  });
});

describe('abilities', () => {
  it('Bulwark adds overshield, then cools down', () => {
    const { a, step } = duel(Role.Assault, Role.Assault);
    step({ ability: true });
    expect(a.shield).toBeGreaterThan(ROLE_TUNING.bulwark.shield - 1);
    const s = a.shield;
    step({ ability: true });
    expect(a.shield).toBeLessThanOrEqual(s);
    expect(a.abilityCd).toBeGreaterThan(ROLE_TUNING.bulwark.cooldown - 1);
  });

  it('Nanite pulse heals and resupplies a teammate in reach, itself at half', () => {
    const w = new World(flatMap(), { seed: 3, roles: true });
    const s = w.addPlayer('S', 0, false, Role.Support);
    const t = w.addPlayer('T', 0, false, Role.Assault);
    const far = w.addPlayer('F', 0, false, Role.Assault);
    s.pos = { x: 0, y: 0, z: 17 };
    t.pos = { x: 4, y: 0, z: 17 };
    far.pos = { x: 30, y: 0, z: 17 };
    for (const p of [s, t, far]) {
      p.health = 30;
      p.ammo[W.Carbine] = 0;
    }
    w.step([{ ...idleInput(), ability: true }]);
    expect(t.health).toBeCloseTo(30 + ROLE_TUNING.pulse.health, 5);
    expect(t.ammo[W.Carbine]).toBeGreaterThan(0);
    expect(s.health).toBeCloseTo(30 + ROLE_TUNING.pulse.health * ROLE_TUNING.pulse.selfMult, 5);
    expect(far.health).toBe(30);
  });

  it('Cloak lasts its time, breaks when you fire, and hides you from bots', () => {
    const { a, step, run } = duel(Role.Infiltrator, Role.Assault);
    step({ ability: true });
    expect(a.cloakT).toBeGreaterThan(0);
    run(1);
    expect(a.cloakT).toBeGreaterThan(0);
    step({ fire: true });
    expect(a.cloakT).toBe(0);
    // Out of ammo-free reasons it's on cooldown now; the cloak is gone.
    expect(a.abilityCd).toBeGreaterThan(0);
  });

  it('bots barely notice a cloaked frame in front of them', () => {
    const spotted = (cloak: boolean) => {
      const m = new Match({ difficulty: 'normal', humanTeam: 0, humanRole: Role.Infiltrator, seed: 4, map: 'yard', teamSize: 1 });
      const w = m.world;
      const me = w.players[m.human];
      const bot = w.players.find((p) => p.bot)!;
      // Stand still 15 m in front of the bot, in the open.
      bot.pos = { x: 0, y: 4, z: 0 };
      bot.yaw = Math.PI / 2;
      me.pos = { x: -15, y: 0, z: 0 };
      let t = 0;
      for (; t < 4 * 60; t++) {
        if (cloak) me.cloakT = 5;
        bot.pos = { x: 0, y: 4, z: 0 };
        m.step({ ...idleInput(-Math.PI / 2, 0) });
        me.pos = { x: -15, y: 0, z: 0 };
        if (m.bots[0].debugView().target === me.id) break;
      }
      return t / 60;
    };
    const seen = spotted(false);
    const hidden = spotted(true);
    expect(seen).toBeLessThan(2);
    expect(hidden).toBeGreaterThan(seen * 2);
  });

  it('a Sentry tracks and shoots an enemy, and can be shot down', () => {
    const { w, a, b, step, run, events } = duel(Role.Engineer, Role.Assault, 12);
    step({ ability: true });
    expect(w.sentries.length).toBe(1);
    const st = w.sentries[0];
    expect(st.team).toBe(0);
    const hp = b.health + b.armour;
    run(3);
    expect(events.some((e) => e.type === 'sentryShot')).toBe(true);
    expect(b.health + b.armour).toBeLessThan(hp);
    expect(events.some((e) => e.type === 'hit' && e.kind === 'sentry' && e.attacker === a.id)).toBe(true);
    // B shoots it with the carbine: aim at the sentry's head.
    const head = { x: st.pos.x - b.pos.x, y: st.pos.y + 0.9 - (b.pos.y + 1.6), z: st.pos.z - b.pos.z };
    const yaw = Math.atan2(-head.x, -head.z);
    const pitch = Math.atan2(head.y, Math.hypot(head.x, head.z));
    b.health = 1000;
    b.ammo[W.Carbine] = WEAPONS[W.Carbine].maxAmmo;
    for (let i = 0; i < 60 * 8 && w.sentries.length; i++) step({}, { yaw, pitch, fire: true });
    expect(w.sentries.length).toBe(0);
    expect(events.some((e) => e.type === 'sentryDown' && e.by === b.id)).toBe(true);
  });

  it('one Sentry per Engineer: a new one replaces the old', () => {
    const { w, a, step, run } = duel(Role.Engineer, Role.Assault, 40);
    step({ ability: true });
    const first = w.sentries[0].id;
    a.abilityCd = 0;
    run(0.1);
    step({ ability: true });
    run(0.1);
    expect(w.sentries.length).toBe(1);
    expect(w.sentries[0].id).not.toBe(first);
  });
});

describe('bots use their roles', () => {
  it('in a bot match every ability gets used and Sentries get kills', () => {
    const m = new Match({ difficulty: 'normal', humanTeam: -1, seed: 6, map: 'terminal', scoreLimit: 999 });
    const used = new Set<string>();
    let sentryKills = 0;
    for (let i = 0; i < 60 * 120; i++) {
      m.step();
      for (const e of m.world.events) {
        if (e.type === 'ability') used.add(e.kind);
        if (e.type === 'kill' && e.weapon === 'sentry') sentryKills++;
      }
    }
    expect([...used].sort()).toEqual(['bulwark', 'cloak', 'pulse', 'sentry']);
    expect(sentryKills).toBeGreaterThan(0);
  }, 60_000);
});
