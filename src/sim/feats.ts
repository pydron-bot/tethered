// Feats and match stats: streaks, multi-kills, first blood, paybacks, lead
// changes, and the per-player numbers the end-of-match debrief hands awards out
// from. Pure bookkeeping over each tick's events: it never changes the fight and
// uses no randomness, so a seed still replays the same match.

import type { GameEvent, KillWeapon, World } from './world.ts';

/**
 * Something a frame just did. `n` = multi-kill count, spree length, or the
 * victim's ended spree length; `other` = the victim for endSpree / payback.
 */
export type FeatKind = 'firstBlood' | 'headshot' | 'multi' | 'spree' | 'endSpree' | 'payback' | 'gravity' | 'spine';
/** Match-wide moments for the announcer. `team` = the team concerned (-1 none). */
export type AnnounceKind = 'lead' | 'finalMinute' | 'nearLimit' | 'matchPoint';

/** Seconds between kills that keep a multi-kill going (UT-style). */
export const MULTI_WINDOW = 4;
/** A spree is called every this many kills without dying. */
export const SPREE_STEP = 5;

export interface PlayerStats {
  /** Enemy kills (unlike Player.kills, suicides don't subtract). */
  kills: number;
  deaths: number;
  suicides: number;
  streak: number;
  bestStreak: number;
  multi: number;
  bestMulti: number;
  lastKillT: number;
  /** Damage dealt to enemies (before plating soaks it). */
  damage: number;
  damageTaken: number;
  selfDamage: number;
  /** Trigger pulls, and how many of them touched an enemy. */
  shots: number;
  landed: number;
  headHits: number;
  headKills: number;
  /** Explosive damage (Hydra, EMP) dealt to enemies. */
  blastDamage: number;
  killsBy: Record<string, number>;
  spreesEnded: number;
  paybacks: number;
  firstBlood: boolean;
  pickups: number;
  /** Longest stretch in one frame, seconds. */
  longestLife: number;
  lifeStart: number;
  /** Who severed this frame's link last (for payback), -1 none. */
  lastKilledBy: number;
  lastLandedTick: number;
}

const newStats = (now: number): PlayerStats => ({
  kills: 0,
  deaths: 0,
  suicides: 0,
  streak: 0,
  bestStreak: 0,
  multi: 0,
  bestMulti: 0,
  lastKillT: -99,
  damage: 0,
  damageTaken: 0,
  selfDamage: 0,
  shots: 0,
  landed: 0,
  headHits: 0,
  headKills: 0,
  blastDamage: 0,
  killsBy: {},
  spreesEnded: 0,
  paybacks: 0,
  firstBlood: false,
  pickups: 0,
  longestLife: 0,
  lifeStart: now,
  lastKilledBy: -1,
  lastLandedTick: -1,
});

const BLAST: readonly string[] = ['hydra', 'emp', 'mortar', 'sticky', 'shard', 'mine'];

export class MatchStats {
  readonly players: PlayerStats[] = [];
  firstBloodDone = false;
  /** Team that last held a strict lead (-1: nobody yet). */
  leader = -1;
  private finalMinute = false;
  private near = [false, false];
  private point = [false, false];

  of(id: number): PlayerStats {
    return (this.players[id] ??= newStats(0));
  }

  /** Read this tick's events and append feat / announce events to them. */
  process(w: World): void {
    const out: GameEvent[] = [];
    for (const e of w.events) {
      switch (e.type) {
        case 'spawn':
          this.of(e.p).lifeStart = w.time;
          break;
        case 'fire':
          this.of(e.p).shots++;
          break;
        case 'hit': {
          if (e.attacker < 0) break;
          if (e.attacker === e.victim) {
            this.of(e.victim).selfDamage += e.damage;
            break;
          }
          const a = this.of(e.attacker);
          a.damage += e.damage;
          if (BLAST.includes(e.kind)) a.blastDamage += e.damage;
          if (e.head) a.headHits++;
          if (a.lastLandedTick !== w.tick) {
            a.lastLandedTick = w.tick;
            a.landed = Math.min(a.shots, a.landed + 1);
          }
          this.of(e.victim).damageTaken += e.damage;
          break;
        }
        case 'pickup':
          this.of(e.p).pickups++;
          break;
        case 'kill':
          this.onKill(w, e.killer, e.victim, e.weapon, e.head, out);
          break;
        case 'matchEnd':
          // Close out the lives still running so a frame that never died counts.
          for (const p of w.players) {
            const s = this.of(p.id);
            if (p.alive) s.longestLife = Math.max(s.longestLife, w.time - s.lifeStart);
          }
          break;
        default:
          break;
      }
    }
    this.announce(w, out);
    for (const e of out) w.events.push(e);
  }

  private onKill(w: World, killer: number, victim: number, weapon: KillWeapon, head: boolean, out: GameEvent[]): void {
    const v = this.of(victim);
    v.deaths++;
    v.longestLife = Math.max(v.longestLife, w.time - v.lifeStart);
    if (killer >= 0 && killer !== victim) {
      const k = this.of(killer);
      k.kills++;
      k.killsBy[weapon] = (k.killsBy[weapon] ?? 0) + 1;
      const feat = (feat: FeatKind, n = 0, other = -1) => out.push({ type: 'feat', p: killer, feat, n, other });
      if (!this.firstBloodDone) {
        this.firstBloodDone = true;
        k.firstBlood = true;
        feat('firstBlood');
      }
      if (head) {
        k.headKills++;
        feat('headshot');
      }
      if (weapon === 'fall') feat('gravity');
      if (weapon === 'spine') feat('spine');
      k.multi = w.time - k.lastKillT <= MULTI_WINDOW ? k.multi + 1 : 1;
      k.lastKillT = w.time;
      k.bestMulti = Math.max(k.bestMulti, k.multi);
      if (k.multi >= 2) feat('multi', k.multi);
      k.streak++;
      k.bestStreak = Math.max(k.bestStreak, k.streak);
      if (k.streak % SPREE_STEP === 0) feat('spree', k.streak);
      if (v.streak >= SPREE_STEP) {
        k.spreesEnded++;
        feat('endSpree', v.streak, victim);
      }
      if (k.lastKilledBy === victim) {
        k.paybacks++;
        k.lastKilledBy = -1;
        feat('payback', 0, victim);
      }
      v.lastKilledBy = killer;
    } else {
      v.suicides++;
    }
    v.streak = 0;
    v.multi = 0;
    v.lastKillT = -99;
  }

  private announce(w: World, out: GameEvent[]): void {
    // Attack / defend: the objectives drive the announcer (assault events), not the score.
    if (w.assault) return;
    const s = w.score;
    const lead = s[0] > s[1] ? 0 : s[1] > s[0] ? 1 : -1;
    if (lead >= 0 && lead !== this.leader) {
      // The first lead of the match is just first blood; only call real swings.
      if (this.leader >= 0) out.push({ type: 'announce', what: 'lead', team: lead, n: s[lead] });
      this.leader = lead;
    }
    const limit = w.settings.scoreLimit;
    for (const t of [0, 1]) {
      if (!this.near[t] && limit >= 15 && s[t] >= limit - 5 && s[t] < limit) {
        this.near[t] = true;
        out.push({ type: 'announce', what: 'nearLimit', team: t, n: limit - s[t] });
      }
      if (!this.point[t] && limit >= 5 && s[t] === limit - 1) {
        this.point[t] = true;
        out.push({ type: 'announce', what: 'matchPoint', team: t, n: 1 });
      }
    }
    if (!this.finalMinute && !w.over && w.settings.timeLimit >= 120 && w.timeLeft() <= 60) {
      this.finalMinute = true;
      out.push({ type: 'announce', what: 'finalMinute', team: lead, n: 60 });
    }
  }
}

// ------------------------------------------------------------------ debrief

export interface Award {
  id: string;
  title: string;
  blurb: string;
  player: number;
}

/** Shots that touched an enemy, 0..1 (0 with too few shots to say). */
export function accuracy(s: PlayerStats): number {
  return s.shots > 0 ? Math.min(1, s.landed / s.shots) : 0;
}

/** The weapon a frame severed the most links with ('' if none). */
export function favouriteWeapon(s: PlayerStats): string {
  let best = '';
  let n = 0;
  for (const [k, v] of Object.entries(s.killsBy)) {
    if (v > n || (v === n && k < best)) {
      best = k;
      n = v;
    }
  }
  return best;
}

/** MVP ranking: kills count most, damage and staying alive help. */
export function mvpScore(s: PlayerStats): number {
  return s.kills * 2 + s.damage / 100 - s.deaths * 0.5 + s.bestStreak * 0.25;
}

const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

/**
 * The debrief's awards, most important first. Each goes to the single best
 * frame on its measure (ties: more kills, then fewer deaths, then lower id) and
 * only when the number is worth bragging about.
 */
export function computeAwards(w: World, stats: MatchStats): Award[] {
  const ids = w.players.map((p) => p.id);
  const st = (id: number) => stats.of(id);
  const best = (metric: (s: PlayerStats) => number, min: number): number => {
    let who = -1;
    let bv = -Infinity;
    for (const id of ids) {
      const s = st(id);
      const v = metric(s);
      if (v < min) continue;
      const b = who >= 0 ? st(who) : null;
      if (v > bv || (b && v === bv && (s.kills > b.kills || (s.kills === b.kills && s.deaths < b.deaths)))) {
        who = id;
        bv = v;
      }
    }
    return who;
  };
  const out: Award[] = [];
  const give = (id: string, title: string, who: number, blurb: (s: PlayerStats) => string) => {
    if (who >= 0) out.push({ id, title, player: who, blurb: blurb(st(who)) });
  };
  const mvp = best(mvpScore, 1);
  if (mvp >= 0) {
    const team = w.players[mvp].team;
    give('mvp', 'MVP', mvp, (s) => `${team === 0 ? "Shop steward's pick" : 'Employee of the month'} · ${s.kills} severed`);
  }
  give('optics', 'OPTICIAN', best((s) => s.headKills, 2), (s) => `${s.headKills} optics popped`);
  give('spree', 'DOUBLE SHIFT', best((s) => s.bestStreak, 5), (s) => `${s.bestStreak} in a row without a scratch`);
  give('damage', 'HEAVY MACHINERY', best((s) => s.damage, 300), (s) => `${Math.round(s.damage)} damage dealt`);
  give('multi', 'CHAIN REACTION', best((s) => s.bestMulti, 3), (s) => `${s.bestMulti} links in ${MULTI_WINDOW} seconds`);
  give('lockout', 'LOCKOUT / TAGOUT', best((s) => s.spreesEnded, 1), (s) => `ended ${s.spreesEnded} spree${s.spreesEnded > 1 ? 's' : ''}`);
  give('accuracy', 'QUALITY CONTROL', best((s) => (s.shots >= 40 ? accuracy(s) : -1), 0.2), (s) => `${Math.round(accuracy(s) * 100)}% of shots landed`);
  give('blast', 'DEMOLITION CREW', best((s) => s.blastDamage, 150), (s) => `${Math.round(s.blastDamage)} explosive damage`);
  give('payback', 'GRIEVANCE SETTLED', best((s) => s.paybacks, 2), (s) => `${s.paybacks} paybacks`);
  give('life', 'NO LOST-TIME INJURIES', best((s) => s.longestLife, 45), (s) => `${mmss(s.longestLife)} in one frame`);
  give('incidents', 'MOST INCIDENTS LOGGED', best((s) => s.deaths, 3), (s) => `${s.deaths} incident reports filed`);
  give('hazard', 'WORKPLACE HAZARD', best((s) => s.suicides * 100 + s.selfDamage, 40), (s) =>
    s.suicides > 0 ? `${s.suicides} self-inflicted` : `${Math.round(s.selfDamage)} damage to self`,
  );
  const fb = ids.find((id) => st(id).firstBlood);
  if (fb !== undefined) give('firstBlood', 'FIRST OIL', fb, () => 'first link severed');
  return out;
}
