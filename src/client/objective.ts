// Attack / defend text for the HUD, scoreboard, debrief and callouts: what the
// objective is, how it's going, and how each round went. Read-only over World.

import { OBJECTIVES, type Assault, type RoundResult } from '../sim/assault.ts';
import { TEAM_NAMES, type World } from '../sim/world.ts';

export const clock = (t: number) => {
  const s = Math.max(0, Math.ceil(t));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

const team = (t: number) => `<b class="t${t}">${TEAM_NAMES[t].toUpperCase()}</b>`;

/** "the generator" / "the console": the objective's short name. */
export function objectiveNoun(a: Assault, stage = a.stage): string {
  const st = a.def.stages[Math.min(stage, a.def.stages.length - 1)];
  return st.objective.name.toUpperCase();
}

/** What the viewer should be doing right now (team -1: spectator). */
export function orders(a: Assault, viewer: number): string {
  const o = a.objective;
  if (viewer < 0) return `${team(a.attackers)} ATTACK · ${team(a.defenders)} DEFEND`;
  if (o.kind === 'console' && a.held) return a.isAttacker(viewer) ? 'HOLD · KEEP DEFENDERS OUT OF THE CONSOLE ZONE' : 'DEFEND · CLEAR THE ZONE AND RESECURE THE CONSOLE';
  if (a.isAttacker(viewer)) return o.kind === 'generator' ? 'ATTACK · DESTROY THE SHIELD GENERATOR' : 'ATTACK · HOLD THE CONSOLE ZONE TO HACK IT';
  return o.kind === 'generator' ? 'DEFEND · STAND BY THE GENERATOR TO REPAIR IT' : 'DEFEND · STEP INTO THE CONSOLE ZONE TO STOP THE HACK';
}

/** One round's result in a few words. */
export function roundLine(a: Assault, r: RoundResult): string {
  const n = a.def.stages.length;
  if (r.done) return `${team(r.attackers)} took all ${n} objectives in ${clock(r.time)}`;
  if (r.stages === 0) return `${team(r.attackers)} were held at the ${objectiveNoun(a, 0).toLowerCase()} (${Math.round(r.progress * 100)}%)`;
  return `${team(r.attackers)} took ${r.stages}/${n}, held at the ${objectiveNoun(a, r.stages).toLowerCase()} (${Math.round(r.progress * 100)}%)`;
}

/** Round 2's target, for the attackers to beat. */
export function toBeatLine(a: Assault): string {
  const r = a.toBeat;
  if (!r) return '';
  const n = a.def.stages.length;
  if (r.done) return `TO BEAT: all ${n} in ${clock(r.time)}`;
  return `TO BEAT: ${r.stages}/${n} + ${Math.round(r.progress * 100)}%`;
}

/** The objective bar: progress 0..1 and its label. */
export function progressLine(a: Assault): { label: string; value: number; state: string } {
  const o = a.objective;
  if (o.kind === 'generator') {
    const hp = a.genHealth / Math.max(1, a.genMax);
    return { label: `${o.name.toUpperCase()} ${Math.ceil(hp * 100)}%`, value: hp, state: a.genHealth < a.genMax && a.genHitT > -1 ? 'hit' : '' };
  }
  if (a.held) {
    // Hacked: the hold clock, and how far the defenders have got resecuring it.
    const hold = Math.max(0.1, OBJECTIVES.holdTime);
    const ot = a.overtime ? ' · OVERTIME' : '';
    if (a.resecure > 0) return { label: `RESECURING ${Math.floor(a.resecure * 100)}% · HOLD ${clock(hold - a.holdT)}${ot}`, value: a.resecure, state: 'resecuring' };
    return { label: `${o.name.toUpperCase()} HACKED · HOLD ${clock(hold - a.holdT)}${ot}`, value: Math.min(1, a.holdT / hold), state: a.contesters > 0 ? 'contested' : 'held' };
  }
  const state = a.hackers > 0 && a.contesters > 0 ? 'contested' : a.hackers > 0 ? 'hacking' : a.hack > 0 ? 'draining' : '';
  const word = state === 'contested' ? ' · CONTESTED' : state === 'hacking' ? ' · HACKING' : '';
  return { label: `${o.name.toUpperCase()} HACK ${Math.floor(a.hack * 100)}%${word}`, value: a.hack, state };
}

/** The base's state: power (generator or relays), and this stage's spawn tubes and turrets still working ('' when the map has none). */
export function baseLine(a: Assault, viewer: number): string {
  const here = a.systems.filter((s) => s.stages.includes(a.stage));
  const parts: string[] = [];
  if (a.relayPowered) {
    // This stage runs on power relays.
    if (a.powered) parts.push('<b class="on">POWER ON · RELAY</b>');
    else parts.push(`<b class="off">POWER OUT</b>${viewer >= 0 && !a.isAttacker(viewer) ? ' · REPAIR THE RELAY' : ''}`);
  } else if (a.powerStage >= 0 && (a.genFallen || here.length)) {
    if (a.powered) parts.push(a.genFallen ? '<b class="on">POWER REBUILT</b>' : '<b class="on">POWER ON</b>');
    else parts.push(`<b class="off">POWER OUT</b>${viewer >= 0 && !a.isAttacker(viewer) ? ' · REBUILD THE GENERATOR' : ''}`);
  }
  for (const kind of ['tube', 'turret'] as const) {
    const list = here.filter((s) => s.kind === kind);
    if (!list.length) continue;
    const up = list.filter((s) => a.systemActive(s)).length;
    parts.push(`<b class="${up ? 'on' : 'off'}">${kind === 'tube' ? 'TUBES' : 'TURRETS'} ${up}/${list.length}</b>`);
  }
  return parts.join(' · ');
}

/** Debrief / scoreboard lines: how each round went. */
export function resultLines(w: World): string[] {
  const a = w.assault;
  if (!a) return [];
  return a.results.map((r, i) => `ROUND ${i + 1}: ${roundLine(a, r)}`);
}
