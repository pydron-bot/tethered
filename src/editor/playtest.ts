// Quick headless bot match on a map being designed (pure sim; runs in a Worker
// or Node): kills per team, where frames died, which pickups got used.

import type { Difficulty } from '../sim/bot.ts';
import { registerMap, type GameMap } from '../sim/map.ts';
import { forgetMap, Match } from '../sim/match.ts';
import type { V3 } from '../sim/math.ts';
import { TICK } from '../sim/world.ts';

export interface PlaytestOptions {
  seconds: number;
  seed: number;
  difficulty: Difficulty;
  /** Frames per team (default: the map's teamSize). */
  teamSize?: number;
}

export interface PlaytestResult {
  seconds: number;
  score: [number, number];
  /** Deaths: where the victim was, their team, and where the killer stood (if any). */
  deaths: { x: number; y: number; z: number; team: number; kx?: number; kz?: number; weapon: string }[];
  /** Times each pickup (index into map.pickups) was taken. */
  pickups: number[];
  byWeapon: Record<string, number>;
  padUses: number;
  /** Longest a living bot stood still (stuck bots show up here). */
  maxIdle: number;
  maxIdleAt: V3 | null;
  ms: number;
}

const ID = 'custom:__playtest';

export function runPlaytest(map: GameMap, opts: PlaytestOptions, onProgress?: (t: number) => void): PlaytestResult {
  const t0 = performance.now();
  registerMap(ID, () => ({ ...map, id: ID }));
  forgetMap(ID);
  const m = new Match({
    map: ID,
    difficulty: opts.difficulty,
    humanTeam: -1,
    seed: opts.seed,
    scoreLimit: 9999,
    timeLimit: opts.seconds + 30,
    teamSize: opts.teamSize ?? map.teamSize,
  });
  const w = m.world;
  const key = (p: V3) => `${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)}`;
  const pickIndex = new Map<string, number>();
  map.pickups.forEach((p, i) => pickIndex.set(`${p.kind}|${key(p.pos)}`, i));
  const res: PlaytestResult = {
    seconds: opts.seconds,
    score: [0, 0],
    deaths: [],
    pickups: map.pickups.map(() => 0),
    byWeapon: {},
    padUses: 0,
    maxIdle: 0,
    maxIdleAt: null,
    ms: 0,
  };
  const idle = new Map<number, number>();
  const ticks = Math.round(opts.seconds / TICK);
  for (let i = 0; i < ticks; i++) {
    m.step();
    for (const e of w.events) {
      if (e.type === 'kill') {
        const v = w.players[e.victim];
        const k = e.killer >= 0 && e.killer !== e.victim ? w.players[e.killer] : null;
        res.deaths.push({ x: v.pos.x, y: v.pos.y, z: v.pos.z, team: v.team, kx: k?.pos.x, kz: k?.pos.z, weapon: e.weapon });
        res.byWeapon[e.weapon] = (res.byWeapon[e.weapon] ?? 0) + 1;
      } else if (e.type === 'pickup') {
        const j = pickIndex.get(`${e.kind}|${key(e.pos)}`);
        if (j !== undefined) res.pickups[j]++;
      } else if (e.type === 'pad') res.padUses++;
    }
    for (const p of w.players) {
      const moving = Math.hypot(p.vel.x, p.vel.z) > 0.5 || !p.alive;
      const t = moving ? 0 : (idle.get(p.id) ?? 0) + TICK;
      idle.set(p.id, t);
      if (t > res.maxIdle) {
        res.maxIdle = t;
        res.maxIdleAt = { ...p.pos };
      }
    }
    if (onProgress && i % 600 === 0) onProgress(i * TICK);
  }
  res.score = [w.score[0], w.score[1]];
  res.ms = performance.now() - t0;
  forgetMap(ID);
  return res;
}
