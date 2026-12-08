// Balance lab: turn a batch of match reports (src/sim/report.ts) into balance
// numbers, compare two batches (A/B), bin heat points, export CSV / text.
// Pure functions, no DOM: unit-tested in tests/lab.test.ts.

import type { BaseCounts, Histogram, MatchReport } from '../sim/report.ts';
import { KILL_WEAPONS, LIFE_BIN, TTK_BIN } from '../sim/report.ts';

export const TEAM_LABELS = ['Local 9', 'Cassius Ore'] as const;

export const WEAPON_LABELS: Record<string, string> = {
  carbine: 'Pulse Carbine',
  emp: 'Carbine EMP',
  scatter: 'Scatter Cannon',
  slug: 'Breach slug',
  hydra: 'Hydra',
  pistol: 'Coil Pistol',
  fan: 'Pistol fan-fire',
  blade: 'Arc Blade',
  lunge: 'Blade lunge',
  spine: 'Spine cut',
  smg: 'Flechette SMG',
  ricochet: 'SMG ricochet',
  rail: 'Rail Rifle',
  mortar: 'Arc Mortar',
  sticky: 'Mortar sticky',
  shard: 'Shard Grenade',
  mine: 'Tripmine',
  fall: 'Fall',
};

export interface WeaponRow {
  kind: string;
  kills: number;
  killShare: number;
  damage: number;
  damageShare: number;
  hits: number;
  headKillPct: number;
  headHitPct: number;
  /** Mean time-to-kill for kills finished with it, s (NaN if none). */
  ttk: number;
}

export interface PickupRow {
  kind: string;
  pos: [number, number, number];
  respawn: number;
  takenPerMatch: number;
  /** Mean seconds it sat available before someone took it. */
  idleMean: number;
  /** Share of pickups by team [Local 9, Cassius Ore]. */
  teamShare: [number, number];
}

export interface DifficultyRow {
  difficulty: string;
  bots: number;
  kd: number;
  killsPerMin: number;
  damagePerMin: number;
  accuracy: number;
  headHitPct: number;
  lifeMean: number;
}

export interface Dist {
  n: number;
  mean: number;
  median: number;
  bins: number[];
  binSize: number;
}

/** Attack / defend over all rounds of all matches. */
export interface AssaultSummary {
  rounds: number;
  stages: number;
  /** Fraction of rounds that took stage i's objective. */
  stageRate: number[];
  /** Mean seconds into the round stage i fell (rounds that took it). */
  stageTime: number[];
  /** Rounds stopped at stage i: how many, and mean progress on it. */
  stoppedAt: number[];
  stoppedProgress: number[];
  /** Matches decided by stages, by time (both finished) or by progress at the same stage, or drawn. */
  decidedBy: { stages: number; time: number; progress: number; draw: number };
  /** Base systems and the console hold: mean per match. */
  base: BaseCounts;
}

export interface Summary {
  matches: number;
  map: string;
  mapName: string;
  teamSize: number;
  difficulty: [string, string];
  minutes: number;
  wins: [number, number];
  draws: number;
  winRate: [number, number];
  drawRate: number;
  /** 95% half-width of Local 9's win rate (normal approximation). */
  winRateCI: number;
  scoreMean: [number, number];
  /** Score difference Local 9 − Cassius Ore: mean, standard deviation, mean absolute. */
  diffMean: number;
  diffSd: number;
  diffAbs: number;
  killsPerMin: number;
  killsPerMinSd: number;
  accuracy: number;
  headKillPct: number;
  ttk: Dist;
  life: Dist;
  weapons: WeaponRow[];
  pickups: PickupRow[];
  /** Per match. */
  feats: Record<string, number>;
  difficulties: DifficultyRow[];
  dodgesPerMin: number;
  maxIdle: number;
  /** Attack / defend maps only. */
  assault?: AssaultSummary;
  simMsMean: number;
}

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const mean = (a: number[]) => (a.length ? sum(a) / a.length : NaN);
function sd(a: number[]): number {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(sum(a.map((v) => (v - m) ** 2)) / (a.length - 1));
}
const ratio = (a: number, b: number) => (b > 0 ? a / b : NaN);

/** Median from a histogram (linear inside the bin). */
export function histMedian(bins: number[], binSize: number): number {
  const n = sum(bins);
  if (n === 0) return NaN;
  let acc = 0;
  for (let i = 0; i < bins.length; i++) {
    if (acc + bins[i] >= n / 2) return (i + (n / 2 - acc) / bins[i]) * binSize;
    acc += bins[i];
  }
  return bins.length * binSize;
}

function mergeHist(hs: Histogram[], binSize: number): Dist {
  const bins = new Array<number>(hs[0]?.bins.length ?? 0).fill(0);
  let n = 0;
  let s = 0;
  for (const h of hs) {
    n += h.n;
    s += h.sum;
    h.bins.forEach((v, i) => (bins[i] += v));
  }
  return { n, mean: ratio(s, n), median: histMedian(bins, binSize), bins, binSize };
}

/** Win rates, pace, weapons, pickups, feats... over a batch of reports (all on one map). */
export function summarize(reports: MatchReport[]): Summary {
  const r0 = reports[0];
  const N = reports.length;
  const wins: [number, number] = [0, 0];
  let draws = 0;
  for (const r of reports) {
    if (r.winner === 0 || r.winner === 1) wins[r.winner]++;
    else draws++;
  }
  const diffs = reports.map((r) => r.score[0] - r.score[1]);
  const kpm = reports.map((r) => ratio(r.teamKills[0] + r.teamKills[1], r.seconds / 60));
  const minutes = sum(reports.map((r) => r.seconds)) / 60;
  const wr0 = ratio(wins[0], N);

  // Weapons.
  const wk: Record<string, { kills: number; damage: number; hits: number; headKills: number; headHits: number; ttkN: number; ttkSum: number }> = {};
  for (const r of reports) {
    for (const [k, s] of Object.entries(r.weapons)) {
      const a = (wk[k] ??= { kills: 0, damage: 0, hits: 0, headKills: 0, headHits: 0, ttkN: 0, ttkSum: 0 });
      a.kills += s.kills;
      a.damage += s.damage;
      a.hits += s.hits;
      a.headKills += s.headKills;
      a.headHits += s.headHits;
      a.ttkN += s.ttkN;
      a.ttkSum += s.ttkSum;
    }
  }
  const totalKills = sum(Object.values(wk).map((s) => s.kills));
  const totalDmg = sum(Object.values(wk).map((s) => s.damage));
  const order = (k: string) => {
    const i = KILL_WEAPONS.indexOf(k as (typeof KILL_WEAPONS)[number]);
    return i < 0 ? 99 : i;
  };
  const weapons: WeaponRow[] = Object.entries(wk)
    .sort((a, b) => order(a[0]) - order(b[0]))
    .map(([kind, s]) => ({
      kind,
      kills: s.kills,
      killShare: ratio(s.kills, totalKills),
      damage: s.damage,
      damageShare: ratio(s.damage, totalDmg),
      hits: s.hits,
      headKillPct: ratio(s.headKills, s.kills),
      headHitPct: ratio(s.headHits, s.hits),
      ttk: ratio(s.ttkSum, s.ttkN),
    }));

  // Pickups (by spot index; every report is on the same map).
  const pickups: PickupRow[] = (r0?.pickups ?? []).map((p, i) => {
    let taken = 0;
    let idleSum = 0;
    let idleN = 0;
    const by = [0, 0];
    for (const r of reports) {
      const q = r.pickups[i];
      if (!q) continue;
      taken += q.taken;
      idleSum += q.idleSum;
      idleN += q.idleN;
      by[0] += q.takenBy[0];
      by[1] += q.takenBy[1];
    }
    return {
      kind: p.kind,
      pos: p.pos,
      respawn: p.respawn,
      takenPerMatch: ratio(taken, N),
      idleMean: ratio(idleSum, idleN),
      teamShare: [ratio(by[0], taken), ratio(by[1], taken)],
    };
  });

  // Feats per match.
  const feats: Record<string, number> = {};
  for (const r of reports) for (const [k, v] of Object.entries(r.feats)) feats[k] = (feats[k] ?? 0) + v;
  for (const k of Object.keys(feats)) feats[k] /= N;

  // Bot skill comparison (by difficulty).
  const dd: Record<string, { bots: number; kills: number; deaths: number; damage: number; shots: number; landed: number; hits: number; head: number; mins: number; lives: number; life: number }> = {};
  let shots = 0;
  let landed = 0;
  let headKills = 0;
  for (const r of reports) {
    for (const p of r.players) {
      const a = (dd[p.difficulty] ??= { bots: 0, kills: 0, deaths: 0, damage: 0, shots: 0, landed: 0, hits: 0, head: 0, mins: 0, lives: 0, life: 0 });
      a.bots++;
      a.kills += p.kills;
      a.deaths += p.deaths;
      a.damage += p.damage;
      a.shots += p.shots;
      a.landed += p.landed;
      a.head += p.headHits;
      a.mins += r.seconds / 60;
      a.lives += p.lives;
      a.life += p.lifeTime;
      shots += p.shots;
      landed += p.landed;
      headKills += p.headKills;
    }
  }
  const rank: Record<string, number> = { easy: 0, normal: 1, hard: 2 };
  const difficulties: DifficultyRow[] = Object.entries(dd)
    .sort((a, b) => (rank[a[0]] ?? 9) - (rank[b[0]] ?? 9))
    .map(([difficulty, a]) => ({
      difficulty,
      bots: a.bots / Math.max(1, N),
      kd: ratio(a.kills, a.deaths),
      killsPerMin: ratio(a.kills, a.mins),
      damagePerMin: ratio(a.damage, a.mins),
      accuracy: ratio(a.landed, a.shots),
      headHitPct: ratio(a.head, a.landed),
      lifeMean: ratio(a.life, a.lives),
    }));

  return {
    matches: N,
    map: r0?.map ?? '',
    mapName: r0?.mapName ?? '',
    teamSize: r0?.teamSize ?? 0,
    difficulty: r0 ? [r0.difficulty[0], r0.difficulty[1]] : ['', ''],
    minutes,
    wins,
    draws,
    winRate: [wr0, ratio(wins[1], N)],
    drawRate: ratio(draws, N),
    winRateCI: N > 0 ? 1.96 * Math.sqrt(Math.max(wr0 * (1 - wr0), 0.25 / N) / N) : NaN,
    scoreMean: [mean(reports.map((r) => r.score[0])), mean(reports.map((r) => r.score[1]))],
    diffMean: mean(diffs),
    diffSd: sd(diffs),
    diffAbs: mean(diffs.map(Math.abs)),
    killsPerMin: mean(kpm),
    killsPerMinSd: sd(kpm),
    accuracy: ratio(landed, shots),
    headKillPct: ratio(headKills, totalKills),
    ttk: mergeHist(
      reports.map((r) => r.ttk),
      TTK_BIN,
    ),
    life: mergeHist(
      reports.map((r) => r.life),
      LIFE_BIN,
    ),
    weapons,
    pickups,
    feats,
    difficulties,
    dodgesPerMin: ratio(sum(reports.map((r) => r.dodges)), minutes),
    maxIdle: Math.max(0, ...reports.map((r) => r.maxIdle)),
    ...(r0?.assault ? { assault: summarizeAssault(reports) } : {}),
    simMsMean: mean(reports.map((r) => r.simMs)),
  };
}

// ------------------------------------------------------------------- A/B

export type Fmt = 'pct' | 'num' | 'sec' | 'int';

export interface Metric {
  key: string;
  label: string;
  fmt: Fmt;
  get: (s: Summary) => number;
}

/** The headline numbers compared side by side in A/B mode (and in the text summary). */
export function headlineMetrics(a: Summary, b?: Summary): Metric[] {
  const m: Metric[] = [
    { key: 'win0', label: `${TEAM_LABELS[0]} win rate`, fmt: 'pct', get: (s) => s.winRate[0] },
    { key: 'win1', label: `${TEAM_LABELS[1]} win rate`, fmt: 'pct', get: (s) => s.winRate[1] },
    { key: 'draw', label: 'Draws', fmt: 'pct', get: (s) => s.drawRate },
    { key: 'diffAbs', label: 'Mean |score difference|', fmt: 'num', get: (s) => s.diffAbs },
    { key: 'kpm', label: 'Kills per minute', fmt: 'num', get: (s) => s.killsPerMin },
    { key: 'ttk', label: 'Time to kill, mean', fmt: 'sec', get: (s) => s.ttk.mean },
    { key: 'ttkMed', label: 'Time to kill, median', fmt: 'sec', get: (s) => s.ttk.median },
    { key: 'life', label: 'Average lifetime', fmt: 'sec', get: (s) => s.life.mean },
    { key: 'acc', label: 'Accuracy (shots that landed)', fmt: 'pct', get: (s) => s.accuracy },
    { key: 'head', label: 'Headshot kills', fmt: 'pct', get: (s) => s.headKillPct },
    { key: 'dodge', label: 'Dodges per minute', fmt: 'num', get: (s) => s.dodgesPerMin },
  ];
  const kinds = new Set([...a.weapons.map((w) => w.kind), ...(b?.weapons ?? []).map((w) => w.kind)]);
  for (const k of KILL_WEAPONS) {
    if (!kinds.has(k)) continue;
    m.push({ key: `share.${k}`, label: `Kill share: ${WEAPON_LABELS[k] ?? k}`, fmt: 'pct', get: (s) => s.weapons.find((w) => w.kind === k)?.killShare ?? 0 });
  }
  return m;
}

export interface Delta {
  metric: Metric;
  a: number;
  b: number;
  delta: number;
  /** Relative change (b − a) / |a|. */
  rel: number;
  /** Big enough to call out. */
  notable: boolean;
}

/** B against A, metric by metric. A change is notable past 5 points (rates) or 10% (everything else). */
export function compare(a: Summary, b: Summary): Delta[] {
  return headlineMetrics(a, b).map((metric) => {
    const va = metric.get(a);
    const vb = metric.get(b);
    const delta = vb - va;
    const rel = va !== 0 ? delta / Math.abs(va) : delta === 0 ? 0 : Infinity;
    const notable = Number.isFinite(delta) && (metric.fmt === 'pct' ? Math.abs(delta) >= 0.05 : Math.abs(rel) >= 0.1);
    return { metric, a: va, b: vb, delta, rel, notable };
  });
}

export function fmt(v: number, f: Fmt, signed = false): string {
  if (!Number.isFinite(v)) return '–';
  const sign = signed && v > 0 ? '+' : '';
  switch (f) {
    case 'pct':
      return `${sign}${(v * 100).toFixed(1)}${signed ? ' pt' : '%'}`;
    case 'sec':
      return `${sign}${v.toFixed(2)} s`;
    case 'int':
      return `${sign}${Math.round(v)}`;
    default:
      return `${sign}${v.toFixed(2)}`;
  }
}

// ------------------------------------------------------------------ heat

export interface Bounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface HeatGrid {
  cols: number;
  rows: number;
  cell: number;
  bounds: Bounds;
  /** Row-major counts, row = z. */
  cells: number[];
  max: number;
  total: number;
}

/**
 * Count points ([x, y, z, team, weapon], as in MatchReport.deathPts) into
 * square cells over the bounds. Points outside are clamped to the edge cells.
 */
export function binHeat(points: number[][], bounds: Bounds, cell: number, keep?: (p: number[]) => boolean): HeatGrid {
  const cols = Math.max(1, Math.ceil((bounds.maxX - bounds.minX) / cell));
  const rows = Math.max(1, Math.ceil((bounds.maxZ - bounds.minZ) / cell));
  const cells = new Array<number>(cols * rows).fill(0);
  let max = 0;
  let total = 0;
  for (const p of points) {
    if (keep && !keep(p)) continue;
    const cx = Math.min(cols - 1, Math.max(0, Math.floor((p[0] - bounds.minX) / cell)));
    const cz = Math.min(rows - 1, Math.max(0, Math.floor((p[2] - bounds.minZ) / cell)));
    const v = ++cells[cz * cols + cx];
    if (v > max) max = v;
    total++;
  }
  return { cols, rows, cell, bounds, cells, max, total };
}

// ---------------------------------------------------------------- export

/** One row per match (with its variant label in A/B mode). */
export function matchesCSV(rows: { variant: string; report: MatchReport }[]): string {
  const kinds = KILL_WEAPONS.filter((k) => rows.some((r) => r.report.weapons[k]?.kills));
  const head = ['variant', 'seed', 'map', 'teamSize', 'diff0', 'diff1', 'seconds', 'score0', 'score1', 'winner', 'killsPerMin', 'ttkMean', 'lifeMean', 'dodges', 'maxIdle', 'simMs', ...kinds.map((k) => `kills_${k}`)];
  const lines = [head.join(',')];
  for (const { variant, report: r } of rows) {
    const kills = r.teamKills[0] + r.teamKills[1];
    lines.push(
      [
        JSON.stringify(variant),
        r.seed,
        r.map,
        r.teamSize,
        r.difficulty[0],
        r.difficulty[1],
        r.seconds,
        r.score[0],
        r.score[1],
        r.winner,
        (kills / (r.seconds / 60)).toFixed(3),
        r.ttk.n ? (r.ttk.sum / r.ttk.n).toFixed(3) : '',
        r.life.n ? (r.life.sum / r.life.n).toFixed(2) : '',
        r.dodges,
        r.maxIdle,
        r.simMs,
        ...kinds.map((k) => r.weapons[k]?.kills ?? 0),
      ].join(','),
    );
  }
  return lines.join('\n') + '\n';
}

/** Plain-text summary for pasting into a chat or a commit message. */
/** Attack / defend: how far attacks get, how fast, and how matches are decided. */
export function summarizeAssault(reports: MatchReport[]): AssaultSummary {
  const n = Math.max(0, ...reports.map((r) => r.assault?.stages ?? 0));
  const took = new Array<number>(n).fill(0);
  const tSum = new Array<number>(n).fill(0);
  const stopped = new Array<number>(n).fill(0);
  const pSum = new Array<number>(n).fill(0);
  const decidedBy = { stages: 0, time: 0, progress: 0, draw: 0 };
  let rounds = 0;
  const base: BaseCounts = { tubesDown: 0, turretsDown: 0, repaired: 0, powerDown: 0, powerUp: 0, hacked: 0, resecured: 0 };
  let matches = 0;
  for (const r of reports) {
    const a = r.assault;
    if (!a) continue;
    matches++;
    if (a.base) for (const k of Object.keys(base) as (keyof BaseCounts)[]) base[k] += a.base[k];
    a.rounds.forEach((rr, i) => {
      rounds++;
      for (let s = 0; s < rr.stages; s++) {
        took[s]++;
        tSum[s] += a.stageTimes[i]?.[s] ?? 0;
      }
      if (!rr.done && rr.stages < n) {
        stopped[rr.stages]++;
        pSum[rr.stages] += rr.progress;
      }
    });
    const [x, y] = a.rounds;
    if (!x || !y || r.winner < 0) decidedBy.draw++;
    else if (x.stages !== y.stages) decidedBy.stages++;
    else if (x.done && y.done) decidedBy.time++;
    else decidedBy.progress++;
  }
  return {
    rounds,
    stages: n,
    stageRate: took.map((t) => ratio(t, rounds)),
    stageTime: took.map((t, i) => ratio(tSum[i], t)),
    stoppedAt: stopped,
    stoppedProgress: stopped.map((s, i) => ratio(pSum[i], s)),
    decidedBy,
    base: Object.fromEntries(Object.entries(base).map(([k, v]) => [k, ratio(v, matches)])) as unknown as BaseCounts,
  };
}

export function textSummary(s: Summary, label = '', tuning: Record<string, number> = {}): string {
  const L: string[] = [];
  const pct = (v: number) => fmt(v, 'pct');
  L.push(`${label ? label + ': ' : ''}${s.mapName} ${s.teamSize}v${s.teamSize}, ${s.difficulty[0]} vs ${s.difficulty[1]}, ${s.matches} matches, ${s.minutes.toFixed(0)} min simulated`);
  const t = Object.entries(tuning);
  if (t.length) L.push(`tuning: ${t.map(([k, v]) => `${k}=${v}`).join(', ')}`);
  L.push(`wins: ${TEAM_LABELS[0]} ${pct(s.winRate[0])} (±${(s.winRateCI * 100).toFixed(0)}) · ${TEAM_LABELS[1]} ${pct(s.winRate[1])} · draws ${pct(s.drawRate)}`);
  L.push(`score: ${s.scoreMean[0].toFixed(1)} – ${s.scoreMean[1].toFixed(1)}, difference ${s.diffMean.toFixed(1)} ± ${s.diffSd.toFixed(1)} (mean |diff| ${s.diffAbs.toFixed(1)})`);
  L.push(`pace: ${s.killsPerMin.toFixed(2)} kills/min · TTK mean ${fmt(s.ttk.mean, 'sec')} median ${fmt(s.ttk.median, 'sec')} · lifetime ${fmt(s.life.mean, 'sec')} · accuracy ${pct(s.accuracy)} · headshot kills ${pct(s.headKillPct)}`);
  L.push('weapons (kill share / damage share / headshot kills / TTK):');
  for (const w of s.weapons) {
    L.push(`  ${(WEAPON_LABELS[w.kind] ?? w.kind).padEnd(16)} ${pct(w.killShare).padStart(6)} ${pct(w.damageShare).padStart(6)} ${pct(w.headKillPct).padStart(6)} ${fmt(w.ttk, 'sec').padStart(7)}`);
  }
  if (s.difficulties.length > 1) {
    L.push('bot skill (K/D, kills/min, accuracy):');
    for (const d of s.difficulties) L.push(`  ${d.difficulty.padEnd(7)} ${d.kd.toFixed(2)}  ${d.killsPerMin.toFixed(2)}  ${pct(d.accuracy)}`);
  }
  const a = s.assault;
  if (a) {
    const st = a.stageRate.map((r, i) => `stage ${i + 1} taken ${pct(r)} of rounds${a.stageTime[i] ? ` (at ${fmt(a.stageTime[i], 'sec')})` : ''}`);
    L.push(`attack/defend, ${a.rounds} rounds: ${st.join(' · ')}`);
    L.push(`  stopped at: ${a.stoppedAt.map((k, i) => `stage ${i + 1} ×${k} (progress ${pct(a.stoppedProgress[i])})`).join(' · ')}`);
    const d = a.decidedBy;
    L.push(`  decided by: stages ${d.stages} · time ${d.time} · progress ${d.progress} · draws ${d.draw}`);
    const b = a.base;
    if (b.tubesDown + b.turretsDown + b.hacked > 0)
      L.push(
        `  per match: tubes shot out ${b.tubesDown.toFixed(1)} · turrets ${b.turretsDown.toFixed(1)} · repaired ${b.repaired.toFixed(1)} · power cut ${b.powerDown.toFixed(1)} / rebuilt ${b.powerUp.toFixed(1)} · consoles hacked ${b.hacked.toFixed(1)} / resecured ${b.resecured.toFixed(1)}`,
      );
  }
  const quiet = s.pickups.filter((p) => p.takenPerMatch < 1);
  if (quiet.length) L.push(`rarely taken pickups: ${quiet.map((p) => `${p.kind} (${p.pos[0]}, ${p.pos[2]})`).join(', ')}`);
  return L.join('\n');
}

/** A/B text: both summaries' headline numbers and what moved. */
export function abText(a: Summary, b: Summary, labels: [string, string]): string {
  const L = [`A/B over the same ${a.matches} seeds: A = ${labels[0]}, B = ${labels[1]}`];
  for (const d of compare(a, b)) {
    const f = d.metric.fmt;
    L.push(`${d.notable ? '*' : ' '} ${d.metric.label.padEnd(30)} ${fmt(d.a, f).padStart(8)} → ${fmt(d.b, f).padStart(8)}  (${fmt(d.delta, f, true)})`);
  }
  L.push('* notable change');
  return L.join('\n');
}
