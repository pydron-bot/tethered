// Headless batch of bot matches: the balance lab (lab.html) on the command line.
// Runs matches in parallel child processes and prints the lab's text summary.
//
//   npm run batch -- [matches=12] [seconds=300] [map] [--diff normal|hard,normal]
//                    [--first-seed 1] [--jobs N] [--tuning tune.json] [--score-limit N]
//
// Same numbers as lab.html (src/sim/report.ts + src/lab/aggregate.ts).

import { fork } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseTuning } from '../src/dev/presets.ts';
import { summarize, textSummary } from '../src/lab/aggregate.ts';
import type { Difficulty } from '../src/sim/bot.ts';
import { runReport, type MatchReport, type ReportOptions } from '../src/sim/report.ts';
import type { Overrides } from '../src/sim/tuning.ts';

interface Job {
  seeds: number[];
  opts: Omit<ReportOptions, 'seed'>;
}

if (process.env.TETHER_BATCH_CHILD) {
  // Child: run the seeds it is given, send each report back.
  process.on('message', (job: Job) => {
    for (const seed of job.seeds) process.send!(runReport({ ...job.opts, seed }));
    process.exit(0);
  });
} else {
  const args = process.argv.slice(2);
  const flag = (name: string): string | undefined => {
    const i = args.indexOf(name);
    return i >= 0 ? args.splice(i, 2)[1] : undefined;
  };
  const diffArg = flag('--diff') ?? 'normal';
  const firstSeed = Number(flag('--first-seed') ?? 1);
  const jobs = Number(flag('--jobs') ?? Math.max(1, availableParallelism()));
  const tuningFile = flag('--tuning');
  const scoreLimit = flag('--score-limit');
  const matches = Number(args[0] ?? 12);
  const seconds = Number(args[1] ?? 300);
  const map = args[2];
  const ds = diffArg.split(',') as Difficulty[];
  const difficulty: ReportOptions['difficulty'] = ds.length > 1 ? [ds[0], ds[1]] : ds[0];
  let tuning: Overrides | undefined;
  if (tuningFile) {
    const parsed = parseTuning(readFileSync(tuningFile, 'utf8'));
    if (!parsed.overrides) throw new Error(`${tuningFile} holds named presets: export a single tune`);
    tuning = parsed.overrides;
  }
  const opts: Job['opts'] = { seconds, map, difficulty, tuning, scoreLimit: scoreLimit ? Number(scoreLimit) : undefined };
  const seeds = Array.from({ length: matches }, (_, i) => firstSeed + i);
  const n = Math.min(jobs, seeds.length);
  const reports: MatchReport[] = [];
  const t0 = performance.now();
  await Promise.all(
    Array.from({ length: n }, (_, k) => {
      const child = fork(fileURLToPath(import.meta.url), [], {
        env: { ...process.env, TETHER_BATCH_CHILD: '1' },
        execArgv: process.execArgv,
      });
      child.on('message', (r: MatchReport) => {
        reports.push(r);
        process.stderr.write(`\r${reports.length}/${seeds.length} matches`);
      });
      child.send({ seeds: seeds.filter((_, i) => i % n === k), opts } satisfies Job);
      return new Promise<void>((res, rej) => child.on('exit', (c) => (c ? rej(new Error(`child exited ${c}`)) : res())));
    }),
  );
  process.stderr.write(`\r${reports.length} matches in ${((performance.now() - t0) / 1000).toFixed(0)} s\n`);
  reports.sort((a, b) => a.seed - b.seed);
  const s = summarize(reports);
  console.log(textSummary(s, '', tuning ?? {}));
  const ends = reports.map((r) => r.seconds);
  console.log(`match length: mean ${(ends.reduce((a, b) => a + b, 0) / ends.length / 60).toFixed(1)} min (score limit ${reports[0].scoreLimit})`);
  const fired: Record<string, number> = {};
  for (const r of reports) for (const [k, v] of Object.entries(r.fired)) fired[k] = (fired[k] ?? 0) + v / reports.length;
  console.log('trigger pulls per match:', Object.entries(fired).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(', '));
  const pk = s.pickups.map((p) => `${p.kind}(${p.pos[0]},${p.pos[1]},${p.pos[2]}) ${p.takenPerMatch.toFixed(1)}`);
  console.log('pickups taken/match:', pk.join(' · '));
  console.log(`longest idle: ${Math.max(...reports.map((r) => r.maxIdle)).toFixed(1)} s`);
}
