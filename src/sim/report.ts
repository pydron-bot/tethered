// One headless all-bot match → a plain-JSON report of balance numbers. Shared by
// tools/botmatch.ts (--json) and the balance lab's workers (src/lab/), so the
// CLI and the lab always agree. Pure bookkeeping over the World's events: it
// never touches the fight, so a seed (and tuning) still replays the same match.

import { OBJECTIVES, type RoundResult } from './assault.ts';
import type { Difficulty } from './bot.ts';
import { forgetMap, Match } from './match.ts';
import { DEFAULT_MAP, MAPS, type PickupKind } from './map.ts';
import { MOVE } from './physics.ts';
import { applyTuning, diffTuning, type Overrides } from './tuning.ts';
import { WEAPONS } from './weapons.ts';
import { TICK, type KillWeapon } from './world.ts';

export const REPORT_VERSION = 1;

/** Every way a link gets severed, in a fixed order (heat points store the index). */
export const KILL_WEAPONS: readonly KillWeapon[] = [
  'carbine',
  'emp',
  'scatter',
  'slug',
  'smg',
  'ricochet',
  'hydra',
  'rail',
  'mortar',
  'sticky',
  'pistol',
  'fan',
  'blade',
  'lunge',
  'spine',
  'shard',
  'mine',
  'fall',
  'sentry',
  'turret',
  'roadkill',
  'wreck',
];

/** Time-to-kill histogram: bins of TTK_BIN seconds, the last one open-ended. */
export const TTK_BIN = 0.25;
export const TTK_BINS = 32;
/** Lifetime histogram: bins of LIFE_BIN seconds, the last one open-ended. */
export const LIFE_BIN = 5;
export const LIFE_BINS = 24;
/** A victim nobody has hit for this long starts a fresh engagement (for time-to-kill). */
export const TTK_RESET = 4;

export interface ReportOptions {
  /** Match length (the time limit), seconds. */
  seconds: number;
  seed: number;
  /** Map id (MAPS); default DEFAULT_MAP. */
  map?: string;
  /** Frames per team; default: the map's. */
  teamSize?: number;
  /** One skill for both teams, or [Local 9, Cassius Ore]. Default 'normal'. */
  difficulty?: Difficulty | [Difficulty, Difficulty];
  /** Default: none (play the full time). */
  scoreLimit?: number;
  /** Tuning overrides applied for this match only (the previous tuning is restored after). Without it the live tuning is used. */
  tuning?: Overrides;
}

export interface PlayerReport {
  name: string;
  team: number;
  difficulty: Difficulty;
  kills: number;
  deaths: number;
  suicides: number;
  damage: number;
  damageTaken: number;
  shots: number;
  landed: number;
  headHits: number;
  headKills: number;
  bestStreak: number;
  bestMulti: number;
  pickups: number;
  /** Completed lives and their total length (s). */
  lives: number;
  lifeTime: number;
  longestLife: number;
}

export interface WeaponReport {
  kills: number;
  headKills: number;
  /** Damage dealt to enemies (before plating soaks it) and hits that did it. */
  damage: number;
  hits: number;
  headHits: number;
  /** Time-to-kill for kills finished with this weapon: count and total seconds. */
  ttkN: number;
  ttkSum: number;
}

export interface PickupReport {
  kind: PickupKind;
  pos: [number, number, number];
  respawn: number;
  taken: number;
  takenBy: [number, number];
  /** Seconds it sat available before being taken: total over `idleN` waits. */
  idleSum: number;
  idleN: number;
  /** Seconds it had been sitting there when the match ended (0 if it was respawning). */
  idleOpen: number;
}

export interface Histogram {
  n: number;
  sum: number;
  bins: number[];
}

/** Attack / defend: how each round went. */
export interface AssaultReport {
  stages: number;
  rounds: RoundResult[];
  /** Per round: seconds into the round each completed stage fell. */
  stageTimes: number[][];
  /** Base systems and the console hold, counted over the match (absent in old reports). */
  base?: BaseCounts;
}

/** Attack / defend moments per match: tubes / turrets shot out and repaired, power cut and rebuilt, hacks and resecures. */
export interface BaseCounts {
  tubesDown: number;
  turretsDown: number;
  repaired: number;
  powerDown: number;
  powerUp: number;
  hacked: number;
  resecured: number;
}

export interface MatchReport {
  version: number;
  map: string;
  mapName: string;
  teamSize: number;
  seed: number;
  /** Seconds actually played (less than timeLimit if the score limit ended it). */
  seconds: number;
  timeLimit: number;
  scoreLimit: number;
  difficulty: [Difficulty, Difficulty];
  tuning: Overrides;
  score: [number, number];
  /** -1 draw. */
  winner: number;
  /** Enemy kills (suicides not counted) per team. */
  teamKills: [number, number];
  teamDamage: [number, number];
  suicides: number;
  players: PlayerReport[];
  /** Keyed by KillWeapon. */
  weapons: Record<string, WeaponReport>;
  /** Trigger pulls by weapon id ("carbine", "carbine-alt"...). */
  fired: Record<string, number>;
  /** Time-to-kill: from the victim's first hit in an engagement to its death. */
  ttk: Histogram;
  /** Lengths of completed lives. */
  life: Histogram;
  pickups: PickupReport[];
  /** Feat and announcer counts ("headshot", "multi2", "spree5", "lead"...). */
  feats: Record<string, number>;
  dodges: number;
  pads: number;
  /** Where frames died / where their killers stood: [x, y, z, team of that frame, KILL_WEAPONS index]. */
  deathPts: number[][];
  killPts: number[][];
  /** Longest time any frame stood still while alive (bot stuck check), s. */
  maxIdle: number;
  ticks: number;
  /** Wall-clock sim time, ms (the only non-deterministic field). */
  simMs: number;
  /** Attack / defend maps only. */
  assault?: AssaultReport;
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;

// Nav graphs bake in movement tuning: rebuild a map's graph when MOVE changes.
const navKeys = new Map<string, string>();

function hist(bins: number): Histogram {
  return { n: 0, sum: 0, bins: new Array<number>(bins).fill(0) };
}

function addHist(h: Histogram, v: number, binSize: number): void {
  h.n++;
  h.sum += v;
  h.bins[Math.min(h.bins.length - 1, Math.floor(v / binSize))]++;
}

/** Run one all-bot match and report on it. */
export function runReport(opts: ReportOptions): MatchReport {
  const prev = opts.tuning ? diffTuning() : null;
  if (opts.tuning) applyTuning(opts.tuning);
  try {
    return run(opts);
  } finally {
    if (prev) applyTuning(prev);
  }
}

function run(opts: ReportOptions): MatchReport {
  const mapId = opts.map && MAPS[opts.map] ? opts.map : DEFAULT_MAP;
  const key = JSON.stringify(MOVE);
  if (navKeys.get(mapId) !== key) {
    forgetMap(mapId);
    navKeys.set(mapId, key);
  }
  const diff: [Difficulty, Difficulty] = Array.isArray(opts.difficulty)
    ? [opts.difficulty[0], opts.difficulty[1]]
    : [opts.difficulty ?? 'normal', opts.difficulty ?? 'normal'];
  const scoreLimit = opts.scoreLimit ?? 9999;
  // Whatever tuning is live (opts.tuning, or set by the caller, e.g. botmatch --tuning).
  const tuning = diffTuning();
  const t0 = performance.now();
  const m = new Match({
    difficulty: diff[0],
    teamDifficulty: diff,
    humanTeam: -1,
    seed: opts.seed,
    timeLimit: opts.seconds,
    scoreLimit,
    map: mapId,
    ...(opts.teamSize ? { teamSize: opts.teamSize } : {}),
  });
  const w = m.world;
  const n = w.players.length;

  const weapons: Record<string, WeaponReport> = {};
  const wep = (k: string) => (weapons[k] ??= { kills: 0, headKills: 0, damage: 0, hits: 0, headHits: 0, ttkN: 0, ttkSum: 0 });
  const fired: Record<string, number> = {};
  const feats: Record<string, number> = {};
  const ttk = hist(TTK_BINS);
  const life = hist(LIFE_BINS);
  const lifeStart = new Array<number>(n).fill(0);
  const lives = new Array<number>(n).fill(0);
  const lifeTime = new Array<number>(n).fill(0);
  const engageT = new Array<number>(n).fill(-1);
  const lastHitT = new Array<number>(n).fill(-99);
  const idle = new Array<number>(n).fill(0);
  let maxIdle = 0;
  let dodges = 0;
  let pads = 0;
  const deathPts: number[][] = [];
  const killPts: number[][] = [];
  const pickIndex = new Map(w.pickups.map((pk, i) => [pk.def.pos, i]));
  const pickups: PickupReport[] = w.pickups.map((pk) => ({
    kind: pk.def.kind,
    pos: [r1(pk.def.pos.x), r1(pk.def.pos.y), r1(pk.def.pos.z)],
    respawn: pk.def.respawn,
    taken: 0,
    takenBy: [0, 0],
    idleSum: 0,
    idleN: 0,
    idleOpen: 0,
  }));
  const idleSince = w.pickups.map(() => 0);

  // Attack / defend: the rounds end the match, not `seconds` (unless that's shorter... it never should be).
  const as = w.assault;
  const asMax = as ? as.def.stages.reduce((t, st) => t + st.time, 0) * 2 + OBJECTIVES.intermission + 30 : 0;
  const maxTicks = Math.ceil(Math.max(opts.seconds, asMax) / TICK) + 2;
  const stageTimes: number[][] = [];
  const base: BaseCounts = { tubesDown: 0, turretsDown: 0, repaired: 0, powerDown: 0, powerUp: 0, hacked: 0, resecured: 0 };
  while (!w.over && w.tick < maxTicks) {
    m.step();
    const now = w.time;
    for (const e of w.events) {
      switch (e.type) {
        case 'assault':
          if (e.what === 'roundStart') stageTimes.push([]);
          else if (e.what === 'objectiveDown' && as) stageTimes[stageTimes.length - 1]?.push(r1(as.elapsed));
          else if (e.what === 'sysDown' && as) {
            if (as.systems[e.sys]?.kind === 'tube') base.tubesDown++;
            else base.turretsDown++;
          } else if (e.what === 'sysUp') base.repaired++;
          else if (e.what === 'powerDown') base.powerDown++;
          else if (e.what === 'powerUp') base.powerUp++;
          else if (e.what === 'hacked') base.hacked++;
          else if (e.what === 'resecured') base.resecured++;
          break;
        case 'spawn':
          lifeStart[e.p] = now;
          engageT[e.p] = -1;
          break;
        case 'fire': {
          const k = WEAPONS[e.weapon].id + (e.alt ? '-alt' : '');
          fired[k] = (fired[k] ?? 0) + 1;
          break;
        }
        case 'hit': {
          if (e.attacker < 0 || e.attacker === e.victim) break;
          const s = wep(e.kind);
          s.damage += e.damage;
          s.hits++;
          if (e.head) s.headHits++;
          if (engageT[e.victim] < 0 || now - lastHitT[e.victim] > TTK_RESET) engageT[e.victim] = now;
          lastHitT[e.victim] = now;
          break;
        }
        case 'kill': {
          const v = w.players[e.victim];
          const wi = KILL_WEAPONS.indexOf(e.weapon);
          deathPts.push([r1(v.pos.x), r1(v.pos.y), r1(v.pos.z), v.team, wi]);
          const l = now - lifeStart[e.victim];
          addHist(life, l, LIFE_BIN);
          lives[e.victim]++;
          lifeTime[e.victim] += l;
          if (e.killer >= 0 && e.killer !== e.victim) {
            const k = w.players[e.killer];
            killPts.push([r1(k.pos.x), r1(k.pos.y), r1(k.pos.z), k.team, wi]);
            const s = wep(e.weapon);
            s.kills++;
            if (e.head) s.headKills++;
            if (engageT[e.victim] >= 0) {
              const t = now - engageT[e.victim];
              addHist(ttk, t, TTK_BIN);
              s.ttkN++;
              s.ttkSum += t;
            }
          }
          engageT[e.victim] = -1;
          break;
        }
        case 'pickup': {
          const i = pickIndex.get(e.pos);
          if (i === undefined) break;
          const r = pickups[i];
          r.taken++;
          r.takenBy[w.players[e.p].team]++;
          r.idleSum += now - idleSince[i];
          r.idleN++;
          break;
        }
        case 'respawnPickup': {
          const i = pickIndex.get(e.pos);
          if (i !== undefined) idleSince[i] = now;
          break;
        }
        case 'dodge':
          dodges++;
          break;
        case 'pad':
          pads++;
          break;
        case 'feat': {
          const k = e.feat + (e.feat === 'multi' || e.feat === 'spree' ? e.n : '');
          feats[k] = (feats[k] ?? 0) + 1;
          break;
        }
        case 'announce':
          feats[e.what] = (feats[e.what] ?? 0) + 1;
          break;
        default:
          break;
      }
    }
    for (let i = 0; i < n; i++) {
      const p = w.players[i];
      const moving = !p.alive || Math.hypot(p.vel.x, p.vel.z) > 0.5;
      idle[i] = moving ? 0 : idle[i] + TICK;
      if (idle[i] > maxIdle) maxIdle = idle[i];
    }
  }
  const simMs = performance.now() - t0;
  w.pickups.forEach((pk, i) => {
    if (pk.available) pickups[i].idleOpen = r1(w.time - idleSince[i]);
    pickups[i].idleSum = r1(pickups[i].idleSum);
  });

  const players: PlayerReport[] = w.players.map((p) => {
    const s = w.stats.of(p.id);
    return {
      name: p.name,
      team: p.team,
      difficulty: diff[p.team],
      kills: s.kills,
      deaths: s.deaths,
      suicides: s.suicides,
      damage: Math.round(s.damage),
      damageTaken: Math.round(s.damageTaken),
      shots: s.shots,
      landed: s.landed,
      headHits: s.headHits,
      headKills: s.headKills,
      bestStreak: s.bestStreak,
      bestMulti: s.bestMulti,
      pickups: s.pickups,
      lives: lives[p.id],
      lifeTime: r1(lifeTime[p.id]),
      longestLife: r1(Math.max(s.longestLife, p.alive ? w.time - lifeStart[p.id] : 0)),
    };
  });
  const teamKills: [number, number] = [0, 0];
  const teamDamage: [number, number] = [0, 0];
  for (const p of players) {
    teamKills[p.team] += p.kills;
    teamDamage[p.team] += p.damage;
  }
  for (const s of Object.values(weapons)) {
    s.damage = Math.round(s.damage);
    s.ttkSum = r2(s.ttkSum);
  }
  ttk.sum = r2(ttk.sum);
  life.sum = r1(life.sum);

  return {
    version: REPORT_VERSION,
    map: w.map.id,
    mapName: w.map.name,
    teamSize: w.settings.teamSize,
    seed: opts.seed,
    seconds: r2(w.time),
    timeLimit: opts.seconds,
    scoreLimit,
    difficulty: diff,
    tuning,
    score: [w.score[0], w.score[1]],
    winner: w.over ? w.winner : w.score[0] === w.score[1] ? -1 : w.score[0] > w.score[1] ? 0 : 1,
    teamKills,
    teamDamage,
    suicides: players.reduce((a, p) => a + p.suicides, 0),
    players,
    weapons,
    fired,
    ttk,
    life,
    pickups,
    feats,
    dodges,
    pads,
    deathPts,
    killPts,
    maxIdle: r1(maxIdle),
    ticks: w.tick,
    simMs: Math.round(simMs),
    ...(as
      ? { assault: { stages: as.def.stages.length, rounds: as.results.map((r) => ({ ...r, time: r1(r.time), progress: r2(r.progress) })), stageTimes, base } }
      : {}),
  };
}
