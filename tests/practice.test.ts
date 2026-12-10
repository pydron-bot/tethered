// Practice mode: the Firing Range map and its drills (src/sim/practice.ts).
import { describe, expect, it } from 'vitest';
import { firingRange, MAPS, PRACTICE_MAPS } from '../src/sim/map.ts';
import { anglesFromDir, distXZ, sub, type V3 } from '../src/sim/math.ts';
import { buildNav, findPath, nearestNode, type NavGraph } from '../src/sim/nav.ts';
import { ATTACK_ROW, DEFAULT_PRACTICE, MAX_DUMMIES, Practice, stickFor, THROW_ROW } from '../src/sim/practice.ts';
import { T, W } from '../src/sim/weapons.ts';
import { idleInput, type Input, type Player } from '../src/sim/world.ts';

/** Nodes that can get back to `to`. */
function canReach(nav: NavGraph, to: number): Uint8Array {
  const rev: number[][] = nav.nodes.map(() => []);
  nav.nodes.forEach((n, i) => n.links.forEach((l) => rev[l.to].push(i)));
  const ok = new Uint8Array(nav.nodes.length);
  ok[to] = 1;
  const stack = [to];
  while (stack.length) {
    const c = stack.pop()!;
    for (const p of rev[c]) if (!ok[p]) stack.push(p), (ok[p] = 1);
  }
  return ok;
}

/** Input aiming from p's eye at q's chest (or head). */
function aimAt(pr: Practice, q: Player, head = false, extra: Partial<Input> = {}): Input {
  const w = pr.world;
  const p = pr.me;
  const at: V3 = head ? { x: q.pos.x, y: q.pos.y + q.height - 0.2, z: q.pos.z } : w.center(q);
  const a = anglesFromDir(sub(at, w.eye(p)));
  return { ...idleInput(a.yaw, a.pitch), ...extra };
}

const run = (pr: Practice, secs: number, inp: () => Input | undefined = () => undefined) => {
  for (let i = 0; i < Math.round(secs * 60); i++) pr.step(inp());
};

describe('Firing Range map', () => {
  const map = firingRange();
  const nav = buildNav(map);
  const def = map.practice!;

  it('is a practice map, not a match map', () => {
    expect(PRACTICE_MAPS.range).toBe(firingRange);
    expect(MAPS.range).toBeUndefined();
    expect(def.lanes.posts.length).toBeLessThanOrEqual(MAX_DUMMIES);
    expect(def.cqb.posts.length).toBeLessThanOrEqual(MAX_DUMMIES);
  });

  it('nav: no traps, and every post, start, pickup and bot spawn is reachable from the firing line and back', () => {
    const home = nearestNode(nav, map.spawns[0][0].pos);
    const back = canReach(nav, home);
    const traps = nav.nodes.filter((n, i) => !n.dead && !back[i]).map((n) => `${n.pos.x},${n.pos.y},${n.pos.z}`);
    expect(traps).toEqual([]);
    const spots = [
      ...def.lanes.posts.map((p) => ({ what: p.label, pos: p.pos })),
      ...def.cqb.posts.map((p) => ({ what: p.label, pos: p.pos })),
      ...(['lanes', 'cqb', 'duel', 'course', 'free'] as const).map((d) => ({ what: `${d} start`, pos: def[d].start.pos })),
      ...map.pickups.map((p) => ({ what: p.kind, pos: p.pos })),
      ...map.spawns[1].map((s) => ({ what: 'bot spawn', pos: s.pos })),
    ];
    for (const s of spots) {
      const n = nearestNode(nav, s.pos);
      expect(distXZ(nav.nodes[n].pos, s.pos), s.what).toBeLessThan(2.1);
      expect(findPath(nav, home, n), s.what).not.toBeNull();
      expect(findPath(nav, n, home), s.what).not.toBeNull();
    }
  });

  it('the course starts in its start zone, and the jump pad lands on the tower checkpoint', () => {
    const pr = new Practice({ settings: { drill: 'course' } });
    const me = pr.me;
    const c = def.course;
    expect(me.pos).toEqual(c.start.pos);
    const tower = c.checkpoints[c.checkpoints.length - 1].zone;
    const pad = map.pads[0].zone;
    for (const x of [pad.min.x + 0.2, pad.max.x - 0.2])
      for (const z of [pad.min.z + 0.2, pad.max.z - 0.2]) {
        me.pos = { x, y: 0.2, z };
        me.vel = { x: 0, y: 0, z: 0 };
        run(pr, 2.5);
        expect(me.pos.y, `from ${x},${z}`).toBeCloseTo(tower.min.y + 0.5, 0);
        expect(me.pos.z).toBeGreaterThan(tower.min.z);
        expect(me.pos.z).toBeLessThan(tower.max.z);
      }
  });
});

describe('Practice', () => {
  it('target lanes: one dummy per post, named by distance, the rest off the range; you carry everything', () => {
    const pr = new Practice({ seed: 2 });
    run(pr, 0.1);
    const posts = pr.def.lanes.posts;
    const live = pr.activeDummies();
    expect(live.map((p) => p.name)).toEqual(posts.map((p) => p.label));
    for (const [i, p] of live.entries()) {
      expect(p.alive).toBe(true);
      expect(distXZ(p.pos, posts[i].pos)).toBeLessThan(0.5);
      expect(p.armour).toBe(0);
    }
    const parked = pr.world.players.filter((p) => p.team === 1 && !live.includes(p));
    expect(parked.length).toBe(MAX_DUMMIES - posts.length);
    for (const p of parked) expect(p.alive).toBe(false);
    expect(pr.me.has.every(Boolean)).toBe(true);
    expect(pr.me.nade).toBe(T.Shard);
    expect(distXZ(pr.me.pos, pr.def.lanes.start.pos)).toBeLessThan(0.1);
  });

  it('shooting a still dummy: hits, headshots, damage, a kill with its time-to-kill; it stands back up on its post', () => {
    const pr = new Practice({ seed: 3, settings: { respawn: 1 } });
    run(pr, 0.2);
    const ten = pr.activeDummies()[0];
    expect(ten.name).toBe('10 m');
    let t = 0;
    while (ten.alive && t++ < 600) pr.step(aimAt(pr, ten, true, { fire: true, weapon: W.Carbine }));
    expect(ten.alive).toBe(false);
    const row = pr.stats.rows[W.Carbine];
    expect(row.kills).toBe(1);
    expect(row.shots).toBeGreaterThanOrEqual(row.hits);
    expect(row.hits).toBeGreaterThan(1);
    expect(row.head).toBeGreaterThan(0);
    expect(row.damage).toBeGreaterThanOrEqual(100);
    expect(row.ttkN).toBe(1);
    const k = pr.stats.lastKill!;
    expect(k.kind).toBe('carbine');
    expect(k.ttk).toBeGreaterThan(0);
    expect(k.dist).toBeGreaterThan(8);
    expect(k.dist).toBeLessThan(13);
    expect(pr.stats.attacks.carbine?.kills).toBe(1);
    // You kept full ammo, and the dummy is back on its post a second later.
    expect(pr.me.ammo[W.Carbine]).toBe(200);
    run(pr, 1.2);
    expect(ten.alive).toBe(true);
    expect(distXZ(ten.pos, pr.def.lanes.posts[0].pos)).toBeLessThan(0.5);
    pr.resetStats();
    expect(pr.stats.rows[W.Carbine].kills).toBe(0);
  });

  it('a Scatter blast counts as one hit, however many pellets land', () => {
    const pr = new Practice({ seed: 4 });
    run(pr, 0.2);
    const ten = pr.activeDummies()[0];
    // Walk up close first.
    pr.me.pos = { x: ten.pos.x, y: 0, z: ten.pos.z + 4 };
    run(pr, 0.6, () => aimAt(pr, ten, false, { weapon: W.Scatter }));
    pr.step(aimAt(pr, ten, false, { fire: true }));
    run(pr, 0.1, () => aimAt(pr, ten));
    const row = pr.stats.rows[W.Scatter];
    expect(row.shots).toBe(1);
    expect(row.hits).toBe(1);
    expect(row.damage).toBeGreaterThan(30);
  });

  it('dummies strafe across your line of fire and stay near their post; face away for spine cuts', () => {
    const pr = new Practice({ seed: 5, settings: { move: 'strafe' } });
    run(pr, 0.2);
    const d = pr.activeDummies()[2];
    const post = pr.def.lanes.posts[2];
    let minX = Infinity;
    let maxX = -Infinity;
    for (let i = 0; i < 60 * 6; i++) {
      pr.step();
      minX = Math.min(minX, d.pos.x);
      maxX = Math.max(maxX, d.pos.x);
      expect(distXZ(d.pos, post.pos)).toBeLessThan(post.sway + 1);
    }
    expect(maxX - minX).toBeGreaterThan(post.sway);
    // Facing you, then facing away.
    const toYou = anglesFromDir(sub(pr.me.pos, d.pos)).yaw;
    expect(Math.abs(Math.sin((d.yaw - toYou) / 2))).toBeLessThan(0.1);
    pr.apply({ face: 'away', move: 'still' });
    run(pr, 0.2);
    const toYou2 = anglesFromDir(sub(pr.me.pos, d.pos)).yaw;
    expect(Math.abs(Math.cos((d.yaw - toYou2) / 2))).toBeLessThan(0.1);
  });

  it('every dummy move pattern keeps it on its feet near its post', () => {
    for (const move of ['crouch', 'jump', 'dodge'] as const) {
      const pr = new Practice({ seed: 6, settings: { move } });
      const d = () => pr.activeDummies()[1];
      let crouched = false;
      let airborne = false;
      for (let i = 0; i < 60 * 5; i++) {
        pr.step();
        crouched ||= d().height < 1.5;
        airborne ||= !d().onGround;
      }
      expect(d().alive).toBe(true);
      expect(distXZ(d().pos, pr.def.lanes.posts[1].pos), move).toBeLessThan(pr.def.lanes.posts[1].sway + 2);
      if (move === 'crouch') expect(crouched).toBe(true);
      else expect(airborne, move).toBe(true);
    }
  });

  it('kits: plating and overshield, healed back when left alone', () => {
    const pr = new Practice({ seed: 7, settings: { kit: 'shielded', regen: 1 } });
    run(pr, 0.2);
    const d = pr.activeDummies()[0];
    expect(d.armour).toBe(100);
    expect(d.shield).toBeGreaterThan(95);
    pr.world.damage(d, 60, pr.me, 'carbine', false);
    expect(d.shield).toBeLessThan(50);
    run(pr, 1.2);
    expect(d.shield).toBeGreaterThan(95);
    pr.apply({ kit: 'bare' });
    expect(d.armour).toBe(0);
    expect(d.shield).toBe(0);
  });

  it('switching drills moves you and swaps the dummies; close quarters uses the kill house', () => {
    const pr = new Practice({ seed: 8 });
    run(pr, 0.2);
    pr.apply({ drill: 'cqb' });
    run(pr, 0.2);
    expect(distXZ(pr.me.pos, pr.def.cqb.start.pos)).toBeLessThan(0.5);
    const live = pr.activeDummies();
    expect(live.map((p) => p.name)).toEqual(pr.def.cqb.posts.map((p) => p.label));
    for (const p of live) expect(p.alive && p.pos.x < -28).toBe(true);
    pr.apply({ drill: 'free' });
    run(pr, 0.2);
    expect(pr.activeDummies()).toEqual([]);
    expect(pr.world.players.filter((p) => p.team === 1 && p.alive)).toEqual([]);
  });

  it('invulnerable: nothing hurts you; off, your own blast does', () => {
    const pr = new Practice({ seed: 9, settings: { invulnerable: true } });
    run(pr, 0.2);
    const at = () => ({ ...pr.me.pos, y: 0.5 });
    pr.world.blast(at(), 'shard', pr.me);
    expect(pr.me.health).toBe(100);
    pr.apply({ invulnerable: false });
    pr.world.blast(at(), 'shard', pr.me);
    expect(pr.me.health).toBeLessThan(100);
  });

  it('throwables: the one you pick, topped up; throws count as shots', () => {
    const pr = new Practice({ seed: 10, settings: { nade: T.Haze } });
    run(pr, 0.2);
    expect(pr.me.nade).toBe(T.Haze);
    run(pr, 0.1, () => ({ ...idleInput(0, 0), throw: true }));
    run(pr, 0.5);
    expect(pr.stats.rows[THROW_ROW].shots).toBe(1);
    expect(pr.me.nades).toBe(2);
    pr.apply({ nade: T.Mine });
    expect(pr.me.nade).toBe(T.Mine);
  });

  it('duel: live bots in the arena that find you and fight back', () => {
    const pr = new Practice({ seed: 11, settings: { drill: 'duel', duelBots: 2, duelSkill: 'hard' } });
    const bots = pr.activeDummies();
    expect(bots.length).toBe(2);
    let hurt = 0;
    for (let i = 0; i < 60 * 40 && !hurt; i++) {
      pr.step();
      for (const e of pr.world.events) if (e.type === 'hit' && e.victim === pr.human) hurt++;
    }
    expect(hurt).toBeGreaterThan(0);
    // The tally: you stood there, so it's all theirs.
    for (let i = 0; i < 60 * 30 && pr.me.deaths < 1; i++) pr.step();
    expect(pr.me.deaths).toBeGreaterThan(0);
    expect(pr.duel).toEqual([0, pr.me.deaths]);
    pr.apply({ duelBots: 1 });
    expect(pr.duel).toEqual([0, 0]);
    for (const b of bots) expect(b.pos.z).toBeLessThan(-72); // still in the arena
  }, 20000);

  it('movement course: the clock starts leaving the start zone, splits at each checkpoint, best time kept', () => {
    const pr = new Practice({ seed: 12, settings: { drill: 'course' } });
    const c = pr.def.course;
    const me = pr.me;
    const go = (z: { min: V3; max: V3 }) => {
      me.pos = { x: (z.min.x + z.max.x) / 2, y: Math.max(0, z.min.y + 0.6), z: (z.min.z + z.max.z) / 2 };
      me.vel = { x: 0, y: 0, z: 0 };
      pr.step();
      return pr.pevents.map((e) => e.what);
    };
    run(pr, 0.1);
    expect(pr.course.phase).toBe('armed');
    expect(go({ min: { x: 39, y: 0, z: 20 }, max: { x: 39, y: 0, z: 20 } })).toEqual(['start']);
    run(pr, 1);
    // The finish doesn't count before every checkpoint.
    expect(go(c.finish)).toEqual([]);
    for (const cp of c.checkpoints) expect(go(cp.zone)).toEqual(['checkpoint']);
    expect(go(c.finish)).toEqual(['finish']);
    expect(pr.course.phase).toBe('done');
    expect(pr.course.best).toBeGreaterThan(1);
    expect(pr.course.splits.length).toBe(c.checkpoints.length);
    // Back to the start re-arms it.
    expect(go(c.startZone)).toEqual(['armed']);
  });

  it('stickFor inverts the movement code', () => {
    for (const yaw of [0, 1, -2.5]) {
      const { mx, mz } = stickFor(0.6, -0.8, yaw);
      const sy = Math.sin(yaw);
      const cy = Math.cos(yaw);
      expect(-sy * mz + cy * mx).toBeCloseTo(0.6);
      expect(-cy * mz - sy * mx).toBeCloseTo(-0.8);
    }
  });

  it('every attack maps to a stats row', () => {
    for (const [k, row] of Object.entries(ATTACK_ROW)) if (k !== 'fall' && k !== 'sentry' && k !== 'turret' && k !== 'roadkill' && k !== 'wreck' && k !== 'apcgun') expect(row).toBeGreaterThanOrEqual(0);
    expect(DEFAULT_PRACTICE.infiniteAmmo).toBe(true);
  });
});
