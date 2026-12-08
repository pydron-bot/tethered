// Attack / defend ("assault"). A map with an `assault` definition is played as
// two rounds with a side swap (stopwatch): one team attacks a chain of stages
// (destroy the shield generator, then hack the control console), the other
// defends; then they swap and the second attackers try to beat the first.
//
// Each stage has one objective, its own spawn points for both sides and time it
// adds to the attackers' clock. Gates are faction-keyed shields: the defenders
// walk through them, the attackers can't until the stage that opens them, and
// shots stop at them both ways.
//
// Base systems (Planetside-style): defenders re-tether at **spawn tubes** and
// **base turrets** cover the approaches. Both run on the shield generator's
// power, both can be shot out by the attackers, and Engineers repair them. With
// every tube of the stage down (or the power out) the defenders fall back to the
// stage's own defender spawns. Once the generator has fallen the base stays dark
// unless the defenders rebuild the wreck (and the attackers can knock it out
// again), or a later stage runs on its own **power relays** (`relays`): then
// the base has power while one of that stage's relays stands. The control console isn't taken by the hack alone: the attackers then
// hold it for `holdTime` while the defenders try to resecure it.
// Pure sim: no DOM, no three.js.

import { Role, ROLE_TUNING } from './roles.ts';
import type { SpawnPoint } from './map.ts';
import { anglesFromDir, clamp, distXZ, type Box, type V3 } from './math.ts';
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

/** A defenders' spawn tube: they re-tether at its spawn points while it stands and has power. */
export interface TubeDef {
  name: string;
  /** The pod (also a solid box of kind `tube` in map.boxes). */
  box: Box;
  spawns: SpawnPoint[];
  /** Stages it serves in. */
  stages: number[];
}

/**
 * A base turret: fires on attackers in the stages listed while it has power,
 * within `arc` of facing the attackers' spawns of its first stage (perimeter
 * guns: once you're past one, you're on its blind side).
 */
export interface TurretDef {
  name: string;
  /** The turret (also a solid box of kind `turret` in map.boxes); the muzzle sits just above its top. */
  box: Box;
  stages: number[];
  /** Half-angle of its field of fire (degrees); default OBJECTIVES.turret.arc. */
  arc?: number;
}

/**
 * A power relay: in the stages listed, the base runs on its relays instead of
 * the generator. While one of them stands, the stage's tubes and turrets have
 * power; shoot them all out and the base goes dark until one is repaired.
 */
export interface RelayDef {
  name: string;
  /** The relay (also a solid box of kind `relay` in map.boxes). */
  box: Box;
  stages: number[];
}

export interface AssaultDef {
  stages: StageDef[];
  gates: GateDef[];
  tubes?: TubeDef[];
  turrets?: TurretDef[];
  relays?: RelayDef[];
}

export type SystemKind = 'tube' | 'turret' | 'relay';

/** A base system's live state (Assault.systems: the tubes, then the turrets, then the relays). */
export interface BaseSystem {
  kind: SystemKind;
  name: string;
  box: Box;
  stages: number[];
  /** Tubes: where the defenders come out. */
  spawns: SpawnPoint[];
  health: number;
  max: number;
  /** Shot out: offline until repaired to `OBJECTIVES.onlineAt` of its integrity. */
  down: boolean;
  hitT: number;
  /** Turrets: muzzle, rest facing and half field of fire (rad), aim, target (-1 none) and since when, refire timer. */
  head: V3;
  rest: number;
  arc: number;
  yaw: number;
  pitch: number;
  target: number;
  targetT: number;
  refireT: number;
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
  hackTime: 10,
  /** Hack zone radius around the console's hack spot (m). */
  hackRadius: 3.2,
  /** With no attacker in the zone, hack progress drains at this fraction of the hack speed. */
  hackDecay: 0.5,
  /** Pause between the rounds (s). */
  intermission: 10,
  /** Defenders re-tether this much later than attackers (they spawn next to the objective). */
  defenderDelay: 2,
  /** Console: once hacked, the attackers hold it this long (s) to take it (0: the hack takes it). */
  holdTime: 20,
  /** Defenders alone in the zone resecure a hacked console in this many seconds (any attacker there freezes it). */
  resecureTime: 12,
  /** While the console is hacked the base's tethers are scrambled: defenders re-tether this much later (s). */
  holdDelay: 6,
  /** A fallen generator's wreck: rebuilt (by defenders, like a repair) to this fraction, the base has power again. */
  restoreAt: 0.4,
  /** Base systems (spawn tubes, turrets). */
  systems: {
    tubeHealth: 400,
    turretHealth: 450,
    relayHealth: 700,
    /** Repair per Engineer per second (anyone when roles are off), at most `repairers` at once, after `repairDelay`. */
    repairRate: 40,
    /** A shot-out system comes back online when repaired to this fraction. */
    onlineAt: 0.5,
    /** EMP charges overload systems: damage × this (explosives use blastMult). */
    empMult: 3,
  },
  /** Base turret gunnery. */
  turret: {
    range: 34,
    /** Head turn rate (rad/s). */
    turn: 2,
    refire: 0.18,
    damage: 4,
    spread: 0.05,
    /** Wait after spotting a frame before opening up (s). */
    reaction: 0.9,
    /** Half-angle of the field of fire (degrees) around facing the attackers' spawns. */
    arc: 75,
  },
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
  | 'roundEnd'
  /** Base systems: `sys` = index into Assault.systems. */
  | 'sysDown'
  | 'sysUp'
  | 'powerDown'
  | 'powerUp'
  /** The console is hacked: the hold starts. */
  | 'hacked'
  /** The defenders resecured a hacked console. */
  | 'resecured';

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

export function boxCenter(b: Box, up = 0.5): V3 {
  return { x: (b.min.x + b.max.x) / 2, y: b.min.y + (b.max.y - b.min.y) * up, z: (b.min.z + b.max.z) / 2 };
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
  /** Seconds the attackers have left (below 0 in overtime: a hacked console still being held). */
  clock = 0;
  /** Seconds this round has run. */
  elapsed = 0;
  phase: AssaultPhase = 'play';
  /** World time the intermission ends. */
  phaseEnd = 0;
  /**
   * Integrity of the generator that powers the base (`powerStage`): the current
   * objective while its stage runs, afterwards its wreck (0 until rebuilt).
   */
  genHealth = 0;
  genMax = 0;
  /** Last time the generator was hit (repair waits for a lull). */
  genHitT = -99;
  private genCalloutT = -99;
  /** The base has power (see `powered`). */
  powerOn = true;
  /** Console hack progress 0..1, and who is in the zone right now. */
  hack = 0;
  hackers = 0;
  contesters = 0;
  /** The console is hacked and being held: seconds held so far, the defenders' resecure 0..1. */
  held = false;
  holdT = 0;
  resecure = 0;
  private hacking = false;
  private announced = false;
  readonly gates: Gate[];
  /** Spawn tubes, then turrets (def order). */
  readonly systems: BaseSystem[];
  readonly results: RoundResult[] = [];

  constructor(def: AssaultDef) {
    this.def = def;
    this.gates = def.gates.map((g) => ({ min: { ...g.box.min }, max: { ...g.box.max }, kind: 'door', team: -1, closed: true, pass: 1 }));
    const sys = (kind: SystemKind, d: TubeDef | TurretDef | RelayDef): BaseSystem => {
      const c = boxCenter(d.box);
      return {
        kind,
        name: d.name,
        box: d.box,
        stages: d.stages,
        spawns: kind === 'tube' ? (d as TubeDef).spawns : [],
        health: 0,
        max: 0,
        down: false,
        hitT: -99,
        head: { x: c.x, y: d.box.max.y + 0.3, z: c.z },
        rest: 0,
        arc: Math.PI,
        yaw: 0,
        pitch: 0,
        target: -1,
        targetT: 0,
        refireT: 0,
      };
    };
    this.systems = [
      ...(def.tubes ?? []).map((t) => sys('tube', t)),
      ...(def.turrets ?? []).map((t) => sys('turret', t)),
      ...(def.relays ?? []).map((t) => sys('relay', t)),
    ];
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

  /** Stage whose generator powers the base now (the latest one so far; -1: none, always powered). */
  get powerStage(): number {
    for (let i = Math.min(this.stage, this.def.stages.length - 1); i >= 0; i--) if (this.def.stages[i].objective.kind === 'generator') return i;
    return -1;
  }

  /** This stage runs on power relays (the generator no longer matters). */
  get relayPowered(): boolean {
    for (const s of this.systems) if (s.kind === 'relay' && s.stages.includes(this.stage)) return true;
    return false;
  }

  /** Does the base have power (tubes and turrets work)? A relay stage: while one of its relays stands. */
  get powered(): boolean {
    let relays = false;
    for (const s of this.systems) {
      if (s.kind !== 'relay' || !s.stages.includes(this.stage)) continue;
      if (!s.down) return true;
      relays = true;
    }
    if (relays) return false;
    return this.powerStage < 0 || this.powerOn;
  }

  /** The power generator is a wreck being rebuilt / rebuilt (its stage has fallen). */
  get genFallen(): boolean {
    const g = this.powerStage;
    return g >= 0 && g < this.stage;
  }

  /** Clock out, but a hacked console is still being held: play on until the hold is decided. */
  get overtime(): boolean {
    return this.held && this.clock <= 0;
  }

  /** 0..1 on the current objective (with a hold: hacking is the first half, holding the second). */
  progress(): number {
    if (this.stage >= this.def.stages.length) return 1;
    if (this.objective.kind === 'generator') return clamp(1 - this.genHealth / Math.max(1, this.genMax), 0, 1);
    const hold = OBJECTIVES.holdTime;
    if (hold <= 0) return this.hack;
    return this.held ? 0.5 + 0.5 * clamp(this.holdT / hold, 0, 1) : 0.5 * this.hack;
  }

  /** The best result the second attackers must beat (null in round 1). */
  get toBeat(): RoundResult | null {
    return this.round === 1 ? this.results[0] : null;
  }

  /** Is this base system working right now (standing, powered, in one of its stages)? */
  systemActive(s: BaseSystem): boolean {
    return this.phase === 'play' && !s.down && (s.kind === 'relay' || this.powered) && s.stages.includes(this.stage);
  }

  /** Defenders: the live tubes of this stage, else the stage's own (fallback) spawns. */
  spawnPoints(team: number): SpawnPoint[] {
    const s = this.stageDef;
    if (team === this.attackers) return s.attackSpawns;
    const pts: SpawnPoint[] = [];
    for (const t of this.systems) if (t.kind === 'tube' && t.spawns.length && this.systemActive(t)) pts.push(...t.spawns);
    return pts.length ? pts : s.defendSpawns;
  }

  /** Is gate i closed to this team? */
  gateBlocks(i: number, team: number): boolean {
    const g = this.gates[i];
    return !!g && g.closed && g.pass !== team;
  }

  /** The power generator's box while an attacker can shoot it (standing, or its wreck being rebuilt). */
  shootable(team: number): Box | null {
    if (this.phase !== 'play' || team !== this.attackers || this.stage >= this.def.stages.length) return null;
    const g = this.powerStage;
    // On relay power the generator's wreck is just scenery.
    if (g < this.stage && this.relayPowered) return null;
    return g >= 0 && this.genHealth > 0 ? this.def.stages[g].objective.box : null;
  }

  /** Base systems an attacker can shoot at (anything not already shot out). */
  targetable(s: BaseSystem, team: number): boolean {
    return this.phase === 'play' && team === this.attackers && s.health > 0;
  }

  /** Damage to the generator from an attacker. `how` scales it (explosives hit it harder). */
  damageGen(w: World, by: Player, amount: number, how: 'shot' | 'blast' | 'emp', at: V3): void {
    if (!this.shootable(by.team) || amount <= 0) return;
    const mult = how === 'blast' ? OBJECTIVES.blastMult : how === 'emp' ? OBJECTIVES.empMult : 1;
    const dmg = amount * mult;
    this.genHealth -= dmg;
    this.genHitT = w.time;
    w.events.push({ type: 'objHit', p: by.id, damage: dmg, pos: { ...at } });
    if (this.genFallen) {
      // Knocking the rebuilt wreck out again cuts the power.
      if (this.genHealth <= 0) {
        this.genHealth = 0;
        if (this.powerOn) {
          this.powerOn = false;
          this.emit(w, 'powerDown');
        }
      }
      return;
    }
    if (w.time - this.genCalloutT > 8) {
      this.genCalloutT = w.time;
      this.emit(w, 'genAttacked');
    }
    if (this.genHealth <= 0) {
      this.genHealth = 0;
      this.completeStage(w);
    }
  }

  /** Damage to a base system from an attacker (explosives ×blastMult, EMP ×systems.empMult). */
  damageSystem(w: World, s: BaseSystem, by: Player, amount: number, how: 'shot' | 'blast' | 'emp', at: V3): void {
    if (!this.targetable(s, by.team) || amount <= 0) return;
    const mult = how === 'blast' ? OBJECTIVES.blastMult : how === 'emp' ? OBJECTIVES.systems.empMult : 1;
    const dmg = amount * mult;
    s.health -= dmg;
    s.hitT = w.time;
    w.events.push({ type: 'objHit', p: by.id, damage: dmg, pos: { ...at } });
    if (s.health <= 0) {
      s.health = 0;
      s.target = -1;
      if (!s.down) {
        const wasPowered = this.powered;
        s.down = true;
        this.emit(w, 'sysDown', this.systems.indexOf(s));
        if (wasPowered && !this.powered) this.emit(w, 'powerDown', this.systems.indexOf(s));
      }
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
    this.stepPower(w, dt);
    this.stepSystems(w, dt);
    const o = this.objective;
    if (o.kind === 'console') this.stepConsole(w, dt, o);
    if (this.phase !== 'play') return;
    // Round 2 ends as soon as it's decided.
    const prev = this.toBeat;
    if (prev) {
      if (prev.done && this.elapsed >= prev.time) return this.endRound(w);
      if (!prev.done && this.stage > prev.stages) return this.endRound(w);
    }
    // A console being held plays on past the clock until the hold is decided.
    if (this.clock <= 0 && !this.held) this.endRound(w);
  }

  /** Who repairs: defenders next to the box (Engineers count `weightEng`, others `weightAny`). */
  private repairers(w: World, b: Box, weightEng: number, weightAny: number): number {
    let n = 0;
    for (const p of w.players) {
      if (!p.alive || p.team !== this.defenders || boxDistXZ(p.pos, b) > OBJECTIVES.repairRange || Math.abs(p.pos.y - b.min.y) >= 2) continue;
      n += w.settings.roles ? (p.role === Role.Engineer ? weightEng : weightAny) : 1;
    }
    return Math.min(n, OBJECTIVES.repairers);
  }

  /** Defenders repair the power generator (while it's the objective, and its wreck afterwards). */
  private stepPower(w: World, dt: number): void {
    const g = this.powerStage;
    if (g < 0 || this.genHealth >= this.genMax || w.time - this.genHitT < OBJECTIVES.repairDelay) return;
    if (g < this.stage && this.relayPowered) return;
    // Engineers count extra (roles.ts).
    const n = this.repairers(w, this.def.stages[g].objective.box, ROLE_TUNING.engineerRepair, 1);
    if (!n) return;
    this.genHealth = Math.min(this.genMax, this.genHealth + OBJECTIVES.repairRate * n * dt);
    if (!this.powerOn && this.genHealth >= OBJECTIVES.restoreAt * this.genMax) {
      this.powerOn = true;
      this.emit(w, 'powerUp');
    }
  }

  /** Engineers repair shot-up tubes and turrets (anyone does when roles are off). */
  private stepSystems(w: World, dt: number): void {
    const S = OBJECTIVES.systems;
    this.systems.forEach((s, i) => {
      if (s.health >= s.max || w.time - s.hitT < OBJECTIVES.repairDelay) return;
      const n = this.repairers(w, s.box, 1, 0);
      if (!n) return;
      s.health = Math.min(s.max, s.health + S.repairRate * n * dt);
      if (s.down && s.health >= S.onlineAt * s.max) {
        const wasPowered = this.powered;
        s.down = false;
        this.emit(w, 'sysUp', i);
        if (!wasPowered && this.powered) this.emit(w, 'powerUp', i);
      }
    });
  }

  /** Is a frame in the console's hack zone? */
  inHackZone(p: Player, o: ObjectiveDef = this.objective): boolean {
    return p.alive && distXZ(p.pos, o.pos) <= OBJECTIVES.hackRadius && Math.abs(p.pos.y - o.pos.y) < 1.5;
  }

  private stepConsole(w: World, dt: number, o: ObjectiveDef): void {
    let a = 0;
    let d = 0;
    let fastA = false;
    let fastD = false;
    for (const p of w.players) {
      if (!this.inHackZone(p, o)) continue;
      // An Infiltrator in the zone speeds the hack (and the resecure) up (roles.ts).
      const inf = w.settings.roles && p.role === Role.Infiltrator;
      if (p.team === this.attackers) {
        a++;
        if (inf) fastA = true;
      } else {
        d++;
        if (inf) fastD = true;
      }
    }
    this.hackers = a;
    this.contesters = d;
    const mult = ROLE_TUNING.cloak.hackMult;
    if (this.held) {
      // Hacked: the attackers hold on while the defenders try to resecure it.
      this.holdT += dt;
      const rs = (fastD ? mult : 1) / Math.max(0.5, OBJECTIVES.resecureTime);
      // Defenders alone in the zone resecure it; attackers alone wind that back; with nobody there it drains.
      if (d > 0 && a === 0) this.resecure = Math.min(1, this.resecure + dt * rs);
      else if (a > 0 && d === 0) this.resecure = Math.max(0, this.resecure - dt * rs);
      else if (d === 0) this.resecure = Math.max(0, this.resecure - dt * rs * OBJECTIVES.hackDecay);
      if (this.resecure >= 1) {
        this.held = false;
        this.holdT = 0;
        this.resecure = 0;
        this.hack = 0;
        this.hacking = false;
        this.emit(w, 'resecured');
        return;
      }
      if (this.holdT >= OBJECTIVES.holdTime) this.completeStage(w);
      return;
    }
    const speed = (fastA ? mult : 1) / Math.max(0.5, OBJECTIVES.hackTime);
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
    if (this.hack >= 1) {
      if (OBJECTIVES.holdTime <= 0) return this.completeStage(w);
      this.held = true;
      this.holdT = 0;
      this.resecure = 0;
      this.hacking = false;
      this.emit(w, 'hacked');
    }
  }

  private completeStage(w: World): void {
    w.score[this.attackers]++;
    // The generator falls: the base goes dark until the wreck is rebuilt.
    if (this.objective.kind === 'generator') this.powerOn = false;
    this.emit(w, 'objectiveDown');
    this.stage++;
    if (this.stage >= this.def.stages.length) return this.endRound(w);
    this.clock = Math.max(0, this.clock) + this.def.stages[this.stage].time;
    this.resetObjective();
    for (const s of this.systems) s.target = -1;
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
    this.genMax = OBJECTIVES.genHealth;
    this.genHealth = this.genMax;
    this.genHitT = -99;
    this.powerOn = true;
    for (const g of this.gates) {
      g.closed = true;
      g.pass = this.defenders;
    }
    const S = OBJECTIVES.systems;
    for (const s of this.systems) {
      s.max = s.kind === 'tube' ? S.tubeHealth : s.kind === 'relay' ? S.relayHealth : S.turretHealth;
      s.health = s.max;
      s.down = false;
      s.hitT = -99;
      s.target = -1;
      s.refireT = 0;
      s.pitch = 0;
      // Rest facing: towards the attackers' spawns of its first stage (their middle).
      const sp = this.def.stages[Math.min(s.stages[0] ?? 0, this.def.stages.length - 1)].attackSpawns;
      let x = 0;
      let z = 0;
      for (const p of sp) {
        x += p.pos.x / sp.length;
        z += p.pos.z / sp.length;
      }
      s.rest = sp.length ? anglesFromDir({ x: x - s.head.x, y: 0, z: z - s.head.z }).yaw : 0;
      s.yaw = s.rest;
      const i = this.systems.indexOf(s) - (this.def.tubes?.length ?? 0);
      s.arc = s.kind === 'turret' ? ((this.def.turrets?.[i]?.arc ?? OBJECTIVES.turret.arc) * Math.PI) / 180 : Math.PI;
    }
    this.resetObjective();
  }

  /** A new stage's objective: a generator stage brings a fresh generator (and power); a console stage starts unhacked. */
  private resetObjective(): void {
    this.genMax = OBJECTIVES.genHealth;
    if (this.objective.kind === 'generator') {
      this.genHealth = this.genMax;
      this.genHitT = -99;
      this.powerOn = true;
    }
    this.hack = 0;
    this.hackers = 0;
    this.contesters = 0;
    this.hacking = false;
    this.held = false;
    this.holdT = 0;
    this.resecure = 0;
  }

  private emit(w: World, what: AssaultEventKind, sys = -1): void {
    w.events.push({ type: 'assault', what, team: this.attackers, stage: this.stage, sys });
  }
}
