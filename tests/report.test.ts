// Balance reports (src/sim/report.ts) and the lab's aggregation (src/lab/aggregate.ts).
import { describe, expect, it } from 'vitest';
import { binHeat, compare, histMedian, matchesCSV, summarize, textSummary } from '../src/lab/aggregate.ts';
import { runReport, type MatchReport } from '../src/sim/report.ts';
import { getValue } from '../src/sim/tuning.ts';
import { RULES } from '../src/sim/weapons.ts';

const strip = (r: MatchReport) => ({ ...r, simMs: 0 });

describe('match report', () => {
  const a = runReport({ seconds: 40, seed: 7, map: 'yard' });

  it('is deterministic: same seed, same report', () => {
    const b = runReport({ seconds: 40, seed: 7, map: 'yard' });
    expect(strip(b)).toEqual(strip(a));
    const c = runReport({ seconds: 40, seed: 8, map: 'yard' });
    expect(strip(c)).not.toEqual(strip(a));
  });

  it('adds up', () => {
    expect(a.map).toBe('yard');
    expect(a.players).toHaveLength(8);
    expect(a.seconds).toBeGreaterThanOrEqual(40);
    expect(a.seconds).toBeLessThan(40.1);
    const kills = a.players.reduce((s, p) => s + p.kills, 0);
    const deaths = a.players.reduce((s, p) => s + p.deaths, 0);
    expect(kills).toBeGreaterThan(3);
    expect(a.teamKills[0] + a.teamKills[1]).toBe(kills);
    expect(deaths).toBe(kills + a.suicides);
    // Score = enemy kills minus suicides.
    expect(a.score[0] + a.score[1]).toBe(kills - a.suicides);
    expect(Object.values(a.weapons).reduce((s, w) => s + w.kills, 0)).toBe(kills);
    expect(a.deathPts).toHaveLength(deaths);
    expect(a.killPts).toHaveLength(kills);
    expect(a.life.n).toBe(deaths);
    expect(a.ttk.n).toBeLessThanOrEqual(kills);
    expect(a.ttk.n).toBeGreaterThan(0);
    expect(a.ttk.sum / a.ttk.n).toBeGreaterThan(0.1);
    expect(a.ttk.sum / a.ttk.n).toBeLessThan(10);
    expect(a.pickups.reduce((s, p) => s + p.taken, 0)).toBe(a.players.reduce((s, p) => s + p.pickups, 0));
    for (const p of a.pickups) expect(p.takenBy[0] + p.takenBy[1]).toBe(p.taken);
    expect(a.fired.carbine).toBeGreaterThan(0);
    expect(a.winner).toBe(a.score[0] === a.score[1] ? -1 : a.score[0] > a.score[1] ? 0 : 1);
    expect(a.maxIdle).toBeLessThan(15);
  });

  it('applies tuning for the match only, and per-team skill', () => {
    const before = RULES.respawnTime;
    const t = runReport({ seconds: 20, seed: 7, map: 'yard', tuning: { 'rules.respawnTime': 9 }, difficulty: ['hard', 'easy'] });
    expect(RULES.respawnTime).toBe(before);
    expect(getValue('rules.respawnTime')).toBe(before);
    expect(t.tuning).toEqual({ 'rules.respawnTime': 9 });
    expect(t.difficulty).toEqual(['hard', 'easy']);
    expect(t.players.filter((p) => p.team === 0).every((p) => p.difficulty === 'hard')).toBe(true);
    expect(strip(t)).not.toEqual(strip(runReport({ seconds: 20, seed: 7, map: 'yard', difficulty: ['hard', 'easy'] })));
  });
});

describe('lab aggregation', () => {
  const reports = [7, 8, 9].map((seed) => runReport({ seconds: 30, seed, map: 'yard' }));

  it('summarizes win rates and pace', () => {
    const s = summarize(reports);
    expect(s.matches).toBe(3);
    expect(s.wins[0] + s.wins[1] + s.draws).toBe(3);
    expect(s.winRate[0] + s.winRate[1] + s.drawRate).toBeCloseTo(1);
    expect(s.killsPerMin).toBeGreaterThan(1);
    expect(s.weapons.reduce((a, w) => a + w.killShare, 0)).toBeCloseTo(1);
    expect(s.pickups).toHaveLength(reports[0].pickups.length);
    expect(s.ttk.mean).toBeGreaterThan(0);
    expect(textSummary(s)).toContain('Refinery Yard');
    expect(matchesCSV(reports.map((report) => ({ variant: 'A', report }))).trim().split('\n')).toHaveLength(4);
  });

  it('counts wins exactly', () => {
    const fake = (score: [number, number]) => ({ ...reports[0], score, winner: score[0] === score[1] ? -1 : score[0] > score[1] ? 0 : 1 });
    const s = summarize([fake([10, 5]), fake([10, 5]), fake([3, 9]), fake([4, 4])]);
    expect(s.wins).toEqual([2, 1]);
    expect(s.draws).toBe(1);
    expect(s.winRate[0]).toBe(0.5);
    expect(s.diffMean).toBeCloseTo((5 + 5 - 6 + 0) / 4);
    expect(s.diffAbs).toBeCloseTo(4);
  });

  it('compares A and B and flags big moves', () => {
    const s = summarize(reports);
    const same = compare(s, s);
    expect(same.every((d) => d.delta === 0 && !d.notable)).toBe(true);
    const b = { ...s, killsPerMin: s.killsPerMin * 1.5, winRate: [s.winRate[0] + 0.2, s.winRate[1] - 0.2] as [number, number] };
    const d = compare(s, b);
    expect(d.find((x) => x.metric.key === 'kpm')!.notable).toBe(true);
    expect(d.find((x) => x.metric.key === 'win0')!.delta).toBeCloseTo(0.2);
  });

  it('bins heat points into cells', () => {
    const g = binHeat(
      [
        [0.5, 0, 0.5, 0, 0],
        [1.5, 0, 0.5, 1, 0],
        [1.9, 2, 0.1, 1, 0],
        [-50, 0, 50, 0, 0], // outside: clamped into the corner cell
      ],
      { minX: 0, maxX: 4, minZ: 0, maxZ: 2 },
      1,
    );
    expect(g.cols).toBe(4);
    expect(g.rows).toBe(2);
    expect(g.cells[0]).toBe(1);
    expect(g.cells[1]).toBe(2);
    expect(g.cells[1 * 4 + 0]).toBe(1);
    expect(g.max).toBe(2);
    expect(g.total).toBe(4);
    const team1 = binHeat([[1.5, 0, 0.5, 1, 0], [0.5, 0, 0.5, 0, 0]], { minX: 0, maxX: 4, minZ: 0, maxZ: 2 }, 1, (p) => p[3] === 1);
    expect(team1.total).toBe(1);
  });

  it('takes medians from histograms', () => {
    expect(histMedian([0, 2, 0, 0], 1)).toBeCloseTo(1.5);
    expect(histMedian([1, 1, 1, 1], 0.5)).toBeCloseTo(1);
    expect(histMedian([0, 0], 1)).toBeNaN();
  });
});
