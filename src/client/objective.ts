// Attack / defend text for the HUD, scoreboard, debrief and callouts: what the
// objective is, how it's going, and how each round went. Read-only over World.

import type { Assault, RoundResult } from '../sim/assault.ts';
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
  const state = a.hackers > 0 && a.contesters > 0 ? 'contested' : a.hackers > 0 ? 'hacking' : a.hack > 0 ? 'draining' : '';
  const word = state === 'contested' ? ' · CONTESTED' : state === 'hacking' ? ' · HACKING' : '';
  return { label: `${o.name.toUpperCase()} HACK ${Math.floor(a.hack * 100)}%${word}`, value: a.hack, state };
}

/** Debrief / scoreboard lines: how each round went. */
export function resultLines(w: World): string[] {
  const a = w.assault;
  if (!a) return [];
  return a.results.map((r, i) => `ROUND ${i + 1}: ${roundLine(a, r)}`);
}
