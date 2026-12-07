import { describe, expect, it } from 'vitest';
import { accuracy, computeAwards, favouriteWeapon, MULTI_WINDOW } from '../src/sim/feats.ts';
import { refineryYard } from '../src/sim/map.ts';
import { Match } from '../src/sim/match.ts';
import { LINES, RADIO_GAP_URGENT } from '../src/sim/radio.ts';
import { TICK, World, type GameEvent, type KillWeapon, type Player } from '../src/sim/world.ts';

const map = refineryYard();

/** A world with frames we kill by hand (no stepping), and the feats each kill makes. */
function arena(perTeam = 2) {
  const w = new World(map, { seed: 1, scoreLimit: 40 });
  for (let i = 0; i < perTeam; i++) {
    w.addPlayer(`U${i}`, 0, true);
    w.addPlayer(`C${i}`, 1, true);
  }
  const P = (name: string) => w.players.find((p) => p.name === name)!;
  const revive = (p: Player) => {
    p.alive = true;
    p.health = 100;
    p.armour = 0;
  };
  /** killer severs victim's link (killer null = suicide) at time t; returns that tick's feat/announce events. */
  const kill = (killer: Player | null, victim: Player, t: number, opts: { head?: boolean; weapon?: KillWeapon } = {}) => {
    w.time = t;
    w.tick++;
    w.events = [];
    revive(victim);
    w.damage(victim, 9999, killer, opts.weapon ?? 'carbine', opts.head ?? false);
    w.stats.process(w);
    return w.events.filter((e) => e.type === 'feat' || e.type === 'announce');
  };
  return { w, P, kill };
}

const feats = (evs: GameEvent[]) => evs.flatMap((e) => (e.type === 'feat' ? [`${e.feat}${e.n || ''}`] : []));

describe('feats', () => {
  it('first blood once, headshots called as such', () => {
    const { P, kill } = arena();
    expect(feats(kill(P('U0'), P('C0'), 1, { head: true }))).toEqual(['firstBlood', 'headshot']);
    expect(feats(kill(P('C1'), P('U1'), 10))).toEqual([]);
  });

  it('a suicide is not first blood and does not count as a kill', () => {
    const { w, P, kill } = arena();
    expect(feats(kill(null, P('U0'), 1))).toEqual([]);
    expect(w.stats.of(P('U0').id).suicides).toBe(1);
    expect(w.stats.of(P('U0').id).kills).toBe(0);
    expect(feats(kill(P('C0'), P('U1'), 2))).toContain('firstBlood');
  });

  it('multi-kills chain inside the window and reset outside it', () => {
    const { P, kill } = arena(3);
    const u = P('U0');
    kill(u, P('C0'), 1);
    expect(feats(kill(u, P('C1'), 1 + MULTI_WINDOW - 0.5))).toContain('multi2');
    expect(feats(kill(u, P('C2'), 1 + 2 * MULTI_WINDOW - 1))).toContain('multi3');
    expect(feats(kill(u, P('C0'), 1 + 4 * MULTI_WINDOW))).not.toContain('multi2');
  });

  it('sprees every five, and whoever ends one gets LOCKOUT / TAGOUT', () => {
    const { w, P, kill } = arena();
    const u = P('U0');
    const got: string[] = [];
    for (let i = 0; i < 10; i++) got.push(...feats(kill(u, P(i % 2 ? 'C1' : 'C0'), 10 + i * 10)));
    expect(got.filter((f) => f.startsWith('spree'))).toEqual(['spree5', 'spree10']);
    const ended = kill(P('C0'), u, 200);
    const end = ended.find((e) => e.type === 'feat' && e.feat === 'endSpree');
    expect(end).toMatchObject({ p: P('C0').id, n: 10, other: u.id });
    expect(w.stats.of(u.id).streak).toBe(0);
    expect(w.stats.of(u.id).bestStreak).toBe(10);
    expect(w.stats.of(P('C0').id).spreesEnded).toBe(1);
  });

  it('payback for killing whoever killed you last, once', () => {
    const { P, kill } = arena();
    kill(P('C0'), P('U0'), 1);
    expect(feats(kill(P('U0'), P('C0'), 5))).toContain('payback');
    expect(feats(kill(P('U0'), P('C0'), 50))).not.toContain('payback');
  });

  it('knocked off the edge by an enemy is a gravity assist', () => {
    const { P, kill } = arena();
    expect(feats(kill(P('U0'), P('C0'), 1, { weapon: 'fall' }))).toContain('gravity');
  });

  it('announces lead changes (not the first lead) and the run-in to the score limit', () => {
    const { w, P, kill } = arena();
    const what = (evs: GameEvent[]) => evs.flatMap((e) => (e.type === 'announce' ? [`${e.what}${e.team}`] : []));
    expect(what(kill(P('U0'), P('C0'), 1))).toEqual([]); // 1-0: first lead, that's first blood's moment
    expect(what(kill(P('C0'), P('U0'), 2))).toEqual([]); // 1-1
    expect(what(kill(P('C0'), P('U0'), 3))).toEqual(['lead1']); // 1-2: swing
    w.score = [34, 2];
    expect(what(kill(P('U0'), P('C0'), 4))).toEqual(['lead0', 'nearLimit0']);
    w.score = [38, 2];
    expect(what(kill(P('U0'), P('C0'), 5))).toEqual(['matchPoint0']);
  });
});

describe('debrief', () => {
  it('awards go to the right frames and only when earned', () => {
    const { w, P, kill } = arena();
    const ace = P('U0');
    for (let i = 0; i < 6; i++) kill(ace, P(i % 2 ? 'C1' : 'C0'), 10 + i * 10, { head: i < 3, weapon: i < 4 ? 'carbine' : 'scatter' });
    kill(null, P('C1'), 100, { weapon: 'hydra' });
    const awards = computeAwards(w, w.stats);
    const by = (id: string) => awards.find((a) => a.id === id);
    expect(by('mvp')?.player).toBe(ace.id);
    expect(by('optics')?.player).toBe(ace.id);
    expect(by('spree')?.player).toBe(ace.id);
    expect(by('incidents')?.player).toBe(P('C1').id); // 3 frags + the suicide = 4 deaths
    expect(by('hazard')?.player).toBe(P('C1').id);
    expect(by('firstBlood')?.player).toBe(ace.id);
    expect(by('accuracy')).toBeUndefined(); // nobody fired 40 shots
    expect(favouriteWeapon(w.stats.of(ace.id))).toBe('carbine');
  });

  it('tracks shots, accuracy and damage over a real bot match', () => {
    const m = new Match({ difficulty: 'normal', humanTeam: -1, seed: 3, map: 'yard' });
    for (let i = 0; i < 60 / TICK; i++) m.step();
    const all = m.world.players.map((p) => m.world.stats.of(p.id));
    expect(all.reduce((n, s) => n + s.shots, 0)).toBeGreaterThan(100);
    for (const s of all) {
      expect(accuracy(s)).toBeGreaterThanOrEqual(0);
      expect(accuracy(s)).toBeLessThanOrEqual(1);
    }
    expect(all.reduce((n, s) => n + s.kills, 0)).toBe(m.world.players.reduce((n, p) => n + m.world.stats.of(p.id).deaths, 0) - all.reduce((n, s) => n + s.suicides, 0));
  });
});

describe('radio', () => {
  const run = (seed: number, secs: number) => {
    const m = new Match({ difficulty: 'normal', humanTeam: -1, seed, map: 'yard' });
    const lines: { t: number; p: number; text: string }[] = [];
    const feat: string[] = [];
    for (let i = 0; i < secs / TICK; i++) {
      m.step();
      for (const e of m.world.events) {
        if (e.type === 'radio') lines.push({ t: m.world.time, p: e.p, text: e.text });
        if (e.type === 'feat') feat.push(`${e.p}${e.feat}${e.n}`);
      }
    }
    return { lines, feat, score: [...m.world.score] };
  };

  it('is deterministic per seed, talks, and keeps its distance', () => {
    const a = run(5, 90);
    const b = run(5, 90);
    expect(a).toEqual(b);
    expect(a.lines.length).toBeGreaterThan(3);
    expect(a.lines.length).toBeLessThan(90 / RADIO_GAP_URGENT);
    for (let i = 1; i < a.lines.length; i++) expect(a.lines[i].t - a.lines[i - 1].t).toBeGreaterThanOrEqual(RADIO_GAP_URGENT - 1e-9);
    for (const l of a.lines) expect(l.text).not.toMatch(/[{}]/);
  });

  it('every cue has lines for both factions', () => {
    for (const [cue, [union, company]] of Object.entries(LINES)) {
      expect(union.length, cue).toBeGreaterThan(0);
      expect(company.length, cue).toBeGreaterThan(0);
    }
  });
});
