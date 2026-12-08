// Attack / defend ("assault"). A map with an `assault` definition is played as
// two rounds with a side swap (stopwatch): one team attacks a chain of stages
// (destroy the shield generator, then hack the control console), the other
// defends; then they swap and the second attackers try to beat the first.
//
// Each stage has one objective, its own spawn points for both sides and time it
// adds to the attackers' clock. Gates are faction-keyed shields: the defenders
// walk through them, the attackers can't until the stage that opens them, and
// shots stop at them both ways. Pure sim: no DOM, no three.js.

import { Role, ROLE_TUNING } from './roles.ts';
import type { SpawnPoint } from './map.ts';
import { clamp, distXZ, type Box, type V3 } from './math.ts';
import type { Gate } from './physics.ts';
import type { Player, World } from './world.ts';

export type ObjectiveKind = 'generator' | 'console';

export interface ObjectiveDef {
  kind: ObjectiveKind;
  name: string;
  /** The physical thing (also a solid box in map.boxes). The generator is shot at this box. */
  box: Box;
  /** Where frames stand to work it: the console's hack spot, the generator's repair side. */
  pos: V3;
}

export interface StageDef {
  /** Short name for the HUD ("Outer yard"). */
  name: string;
  objective: ObjectiveDef;
  attackSpawns: SpawnPoint[];
  defendSpawns: SpawnPoint[];
  /** Seconds this stage adds to the attackers' clock when it starts. */
  time: number;
}

export interface GateDef {
  box: Box;
  /** Opens (for the attackers) when this stage begins. */
  opensAt: number;
}

export interface AssaultDef {
  stages: StageDef[];
  gates: GateDef[];
}

/** Objective tuning (live: the dev panel's "assault" group). */
export const OBJECTIVES = {
  /** Shield generator integrity. */
  genHealth: 3000,
  /** Hydra splash on the generator counts this many times over. */
  blastMult: 1.5,
  /** An EMP charge overloads the generator: its damage × this. */
  empMult: 8,
  /** Defenders next to the generator repair it (per frame, per second)... */
  repairRate: 30,
  /** ...once it hasn't been hit for this long... */
  repairDelay: 4,
  /** ...from within this far (m)... */
  repairRange: 4,
  /** ...at most this many at once. */
  repairers: 2,
  /** Seconds of uncontested hacking to take the console. */
  hackTime: 12,
  /** Hack zone radius around the console's hack spot (m). */
  hackRadius: 3.2,
  /** With no attacker in the zone, hack progress drains at this fraction of the hack speed. */
  hackDecay: 0.5,
  /** Pause between the rounds (s). */
  intermission: 10,
  /** Defenders re-tether this much later than attackers (they spawn next to the objective). */
  defenderDelay: 2,
};

export interface RoundResult {
  attackers: number;
  /** Stages completed. */
  stages: number;
  /** 0..1 on the objective they were stopped at (0 if they finished). */
  progress: number;
  /** Seconds the round ran. */
  time: number;
  /** Took every objective. */
  done: boolean;
}

export type AssaultPhase = 'play' | 'intermission' | 'over';

export type AssaultEventKind =
  | 'roundStart'
  | 'objectiveDown'
  | 'stage'
  | 'gateOpen'
  | 'genAttacked'
  | 'hackStart'
  | 'hackStop'
  | 'roundEnd';

/** Horizontal distance from p to a box's footprint (0 inside). */
export function boxDistXZ(p: V3, b: Box): number {
  const dx = Math.max(b.min.x - p.x, 0, p.x - b.max.x);
  const dz = Math.max(b.min.z - p.z, 0, p.z - b.max.z);
  return Math.hypot(dx, dz);
}

/** Distance from p to the nearest point of a box. */
export function boxDist(p: V3, b: Box): number {
  const dx = Math.max(b.min.x - p.x, 0, p.x - b.max.x);
  const dy = Math.max(b.min.y - p.y, 0, p.y - b.max.y);
  const dz = Math.max(b.min.z - p.z, 0, p.z - b.max.z);
  return Math.hypot(dx, dy, dz);
}

/**
 * Stopwatch result: more stages wins; both finished → faster wins; stopped at the
 * same objective → further along it wins. -1 draw.
 */
export function stopwatchWinner(a: RoundResult, b: RoundResult): number {
  if (a.stages !== b.stages) return a.stages > b.stages ? a.attackers : b.attackers;
  if (a.done && b.done) return Math.abs(a.time - b.time) < 0.05 ? -1 : a.time < b.time ? a.attackers : b.attackers;
  if (Math.abs(a.progress - b.progress) < 0.005) return -1;
  return a.progress > b.progress ? a.attackers : b.attackers;
}

export class Assault {
  readonly def: AssaultDef;
  /** 0 or 1. */
  round = 0;
  /** Team attacking this round (Local 9 takes sectors back first). */
  attackers = 0;
  /** Current stage (= stages completed this round). */
  stage = 0;
  /** Seconds the attackers have left. */
  clock = 0;
  /** Seconds this round has run. */
  elapsed = 0;
  phase: AssaultPhase = 'play';
  /** World time the intermission ends. */
  phaseEnd = 0;
  genHealth = 0;
  genMax = 0;
  /** Last time the generator was hit (repair waits for a lull). */
  genHitT = -99;
  private genCalloutT = -99;
  /** Console hack progress 0..1, and who is in the zone right now. */
  hack = 0;
  hackers = 0;
  contesters = 0;
  private hacking = false;
  private announced = false;
  readonly gates: Gate[];
  readonly results: RoundResult[] = [];

  constructor(def: AssaultDef) {
    this.def = def;
    this.gates = def.gates.map((g) => ({ min: { ...g.box.min }, max: { ...g.box.max }, kind: 'door', team: -1, closed: true, pass: 1 }));
    this.resetRound(0);
  }

  get defenders(): number {
    return 1 - this.attackers;
  }

  get stageDef(): StageDef {
    return this.def.stages[Math.min(this.stage, this.def.stages.length - 1)];
  }

  get objective(): ObjectiveDef {
    return this.stageDef.objective;
  }

  isAttacker(team: number): boolean {
    return team === this.attackers;
  }

  /** 0..1 on the current objective. */
  progress(): number {
    if (this.stage >= this.def.stages.length) return 1;
    return this.objective.kind === 'generator' ? clamp(1 - this.genHealth / Math.max(1, this.genMax), 0, 1) : this.hack;
  }

  /** The best result the second attackers must beat (null in round 1). */
  get toBeat(): RoundResult | null {
    return this.round === 1 ? this.results[0] : null;
  }

  spawnPoints(team: number): SpawnPoint[] {
    const s = this.stageDef;
    return team === this.attackers ? s.attackSpawns : s.defendSpawns;
  }

  /** Is gate i closed to this team? */
  gateBlocks(i: number, team: number): boolean {
    const g = this.gates[i];
    return !!g && g.closed && g.pass !== team;
  }

  /** The generator box while it can be shot (attackers only damage it). */
  shootable(team: number): Box | null {
    if (this.phase !== 'play' || team !== this.attackers || this.stage >= this.def.stages.length) return null;
    const o = this.objective;
    return o.kind === 'generator' && this.genHealth > 0 ? o.box : null;
  }

  /** Damage to the generator from an attacker. `how` scales it (explosives hit it harder). */
  damageGen(w: World, by: Player, amount: number, how: 'shot' | 'blast' | 'emp', at: V3): void {
    if (!this.shootable(by.team) || amount <= 0) return;
    const mult = how === 'blast' ? OBJECTIVES.blastMult : how === 'emp' ? OBJECTIVES.empMult : 1;
    const dmg = amount * mult;
    this.genHealth -= dmg;
    this.genHitT = w.time;
    w.events.push({ type: 'objHit', p: by.id, damage: dmg, pos: { ...at } });
    if (w.time - this.genCalloutT > 8) {
      this.genCalloutT = w.time;
      this.emit(w, 'genAttacked');
    }
    if (this.genHealth <= 0) {
      this.genHealth = 0;
      this.completeStage(w);
    }
  }

  step(w: World, dt: number): void {
    if (this.phase === 'over') return;
    if (!this.announced) {
      this.announced = true;
      this.emit(w, 'roundStart');
    }
    if (this.phase === 'intermission') {
      if (w.time >= this.phaseEnd) this.startRound(w, this.round + 1);
      return;
    }
    this.elapsed += dt;
    this.clock -= dt;
    const o = this.objective;
    if (o.kind === 'generator') this.stepGenerator(w, dt, o);
    else this.stepConsole(w, dt, o);
    if (this.phase !== 'play') return;
    // Round 2 ends as soon as it's decided.
    const prev = this.toBeat;
    if (prev) {
      if (prev.done && this.elapsed >= prev.time) return this.endRound(w);
      if (!prev.done && this.stage > prev.stages) return this.endRound(w);
    }
    if (this.clock <= 0) this.endRound(w);
  }

  private stepGenerator(w: World, dt: number, o: ObjectiveDef): void {
    if (this.genHealth >= this.genMax || w.time - this.genHitT < OBJECTIVES.repairDelay) return;
    let n = 0;
    for (const p of w.players) {
      // Engineers count extra (roles.ts).
      if (p.alive && p.team === this.defenders && boxDistXZ(p.pos, o.box) <= OBJECTIVES.repairRange && Math.abs(p.pos.y - o.box.min.y) < 2) n += w.settings.roles && p.role === Role.Engineer ? ROLE_TUNING.engineerRepair : 1;
    }
    if (n) this.genHealth = Math.min(this.genMax, this.genHealth + OBJECTIVES.repairRate * Math.min(n, OBJECTIVES.repairers) * dt);
  }

  /** Is a frame in the console's hack zone? */
  inHackZone(p: Player, o: ObjectiveDef = this.objective): boolean {
    return p.alive && distXZ(p.pos, o.pos) <= OBJECTIVES.hackRadius && Math.abs(p.pos.y - o.pos.y) < 1.5;
  }

  private stepConsole(w: World, dt: number, o: ObjectiveDef): void {
    let a = 0;
    let d = 0;
    let fast = false;
    for (const p of w.players) {
      if (!this.inHackZone(p, o)) continue;
      if (p.team === this.attackers) {
        a++;
        // An Infiltrator in the zone speeds the hack up (roles.ts).
        if (w.settings.roles && p.role === Role.Infiltrator) fast = true;
      } else d++;
    }
    this.hackers = a;
    this.contesters = d;
    const speed = (fast ? ROLE_TUNING.cloak.hackMult : 1) / Math.max(0.5, OBJECTIVES.hackTime);
    if (a > 0 && d === 0) {
      this.hack = Math.min(1, this.hack + dt * speed);
      if (!this.hacking) {
        this.hacking = true;
        this.emit(w, 'hackStart');
      }
    } else if (a === 0) {
      this.hack = Math.max(0, this.hack - dt * speed * OBJECTIVES.hackDecay);
      if (this.hacking) {
        this.hacking = false;
        this.emit(w, 'hackStop');
      }
    }
    if (this.hack >= 1) this.completeStage(w);
  }

  private completeStage(w: World): void {
    w.score[this.attackers]++;
    this.emit(w, 'objectiveDown');
    this.stage++;
    if (this.stage >= this.def.stages.length) return this.endRound(w);
    this.clock += this.def.stages[this.stage].time;
    this.resetObjective();
    this.gates.forEach((g, i) => {
      if (g.closed && this.def.gates[i].opensAt <= this.stage) {
        g.closed = false;
        this.emit(w, 'gateOpen');
      }
    });
    this.emit(w, 'stage');
  }

  private endRound(w: World): void {
    const done = this.stage >= this.def.stages.length;
    this.results.push({ attackers: this.attackers, stages: this.stage, progress: done ? 0 : this.progress(), time: this.elapsed, done });
    this.emit(w, 'roundEnd');
    if (this.round === 0) {
      this.phase = 'intermission';
      this.phaseEnd = w.time + OBJECTIVES.intermission;
      // Everyone's link drops for the swap (no score, no kill feed).
      for (const p of w.players) {
        p.alive = false;
        // Just after the swap (players step before this), so they come back on their new side.
        p.respawnAt = this.phaseEnd + 0.05;
        p.load = 0;
        p.lungeT = 0;
        p.fanning = false;
        p.vel = { x: 0, y: 0, z: 0 };
      }
      w.projectiles = [];
    } else {
      this.phase = 'over';
      w.endMatch(stopwatchWinner(this.results[0], this.results[1]));
    }
  }

  private startRound(w: World, round: number): void {
    this.resetRound(round);
    for (const pk of w.pickups) {
      pk.available = true;
      pk.timer = 0;
    }
    this.emit(w, 'roundStart');
  }

  private resetRound(round: number): void {
    this.round = round;
    this.attackers = round === 0 ? 0 : 1;
    this.stage = 0;
    this.clock = this.def.stages[0].time;
    this.elapsed = 0;
    this.phase = 'play';
    this.hacking = false;
    this.genCalloutT = -99;
    for (const g of this.gates) {
      g.closed = true;
      g.pass = this.defenders;
    }
    this.resetObjective();
  }

  private resetObjective(): void {
    this.genMax = OBJECTIVES.genHealth;
    this.genHealth = this.genMax;
    this.genHitT = -99;
    this.hack = 0;
    this.hackers = 0;
    this.contesters = 0;
    this.hacking = false;
  }

  private emit(w: World, what: AssaultEventKind): void {
    w.events.push({ type: 'assault', what, team: this.attackers, stage: this.stage });
  }
}
