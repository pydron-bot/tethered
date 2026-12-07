// Dev panel "Match" tab: time scale, pause / single step, restart, and a new
// match with any map, team size, limits, bot difficulty, seed and side.

import type { Difficulty } from '../sim/bot.ts';
import { MAPS } from '../sim/map.ts';
import type { MatchOptions } from '../sim/match.ts';
import { TEAM_NAMES } from '../sim/world.ts';
import type { DevHost, DevPanel } from './panel.ts';
import { TIME_SCALES } from './timestep.ts';
import { button, el, field, numInput, row, select, setOptions } from './ui.ts';

export function buildMatchTab(panel: DevPanel, host: DevHost, body: HTMLElement): () => void {
  const clock = panel.clock;
  const info = el('div', { class: 'dv-info' });

  // --- time
  const scaleBtns = TIME_SCALES.map((s) => {
    const b = button(`${s}×`, () => {
      clock.scale = s;
      panel.markDirty = true; // refresh the DEV marker now
      update();
    });
    return [s, b] as const;
  });
  const pauseBtn = button('Pause sim', () => {
    clock.paused = !clock.paused;
    clock.pending = 0;
    panel.markDirty = true;
    update();
  }, 'Freeze the simulation (the camera still moves)');
  const stepBtn = button('Step 1 tick', () => {
    if (!clock.paused) clock.paused = true;
    clock.pending++;
    update();
  }, 'Run one 1/60 s tick (key: . while paused)');

  // --- restart / new match
  const restart = (newSeed: boolean) => {
    const o: MatchOptions = { ...host.options };
    if (newSeed) o.seed = Math.floor(Math.random() * 1e9);
    host.newMatch(o);
  };

  const mapSel = select([], '');
  const teamSize = numInput(8, 1, 16);
  const scoreLimit = numInput(160, 1, 999);
  const timeLimit = numInput(10, 0.5, 120, 'any');
  const diff = select(
    [
      ['easy', 'Easy'],
      ['normal', 'Normal'],
      ['hard', 'Hard'],
    ],
    'normal',
  );
  const seed = numInput(1, 0, undefined);
  const team = select(
    [
      ['0', TEAM_NAMES[0]],
      ['1', TEAM_NAMES[1]],
      ['-1', 'Spectate (watch)'],
    ],
    '0',
  );
  /** Fill the form from the match that's running. */
  const fromCurrent = () => {
    const w = host.match.world;
    setOptions(mapSel, Object.keys(MAPS).map((id) => [id, id]), w.map.id);
    mapSel.value = w.map.id;
    teamSize.value = String(w.settings.teamSize);
    scoreLimit.value = String(w.settings.scoreLimit);
    timeLimit.value = String(Number((w.settings.timeLimit / 60).toFixed(2)));
    diff.value = host.options.difficulty;
    seed.value = String(w.settings.seed);
    team.value = String(host.options.humanTeam >= 0 ? host.options.humanTeam : -1);
  };
  mapSel.addEventListener('focus', () => setOptions(mapSel, Object.keys(MAPS).map((id) => [id, id]))); // custom maps registered later
  // Picking a map fills in its own team size and score limit (edit them after if you like).
  mapSel.addEventListener('change', () => {
    const make = MAPS[mapSel.value];
    if (!make) return;
    const m = make();
    teamSize.value = String(m.teamSize);
    scoreLimit.value = String(m.scoreLimit);
  });
  fromCurrent();

  const start = () => {
    const num = (i: HTMLInputElement, d: number) => (Number.isFinite(Number(i.value)) && i.value !== '' ? Number(i.value) : d);
    host.newMatch({
      map: mapSel.value,
      teamSize: Math.max(1, Math.round(num(teamSize, 8))),
      scoreLimit: Math.max(1, Math.round(num(scoreLimit, 160))),
      timeLimit: Math.max(10, num(timeLimit, 10) * 60),
      difficulty: diff.value as Difficulty,
      seed: Math.round(num(seed, 1)),
      humanTeam: Number(team.value),
    });
  };

  body.append(
    info,
    el('div', { class: 'dv-h', text: 'Time' }),
    row(...scaleBtns.map(([, b]) => b)),
    row(pauseBtn, stepBtn),
    el('div', { class: 'dv-h', text: 'Match' }),
    row(
      button('Restart (same seed)', () => restart(false), 'Same map, settings and seed: bots replay the same opening'),
      button('Restart (new seed)', () => restart(true)),
    ),
    el('div', { class: 'dv-h', text: 'New match' }),
    el(
      'div',
      { class: 'dv-form' },
      field('Map', mapSel),
      field('Team size', teamSize),
      field('Score limit', scoreLimit),
      field('Time (min)', timeLimit),
      field('Bots', diff),
      field('Seed', seed),
      field('Your side', team),
    ),
    row(
      button('Random seed', () => (seed.value = String(Math.floor(Math.random() * 1e9)))),
      button('From current', fromCurrent),
      button('Start', start, 'Start a new match with these settings', 'dv-go'),
    ),
  );

  let lastMatch = host.match;
  function update(): void {
    const m = host.match;
    const w = m.world;
    if (m !== lastMatch) {
      lastMatch = m;
      fromCurrent();
    }
    const mm = Math.floor(w.time / 60);
    const ss = Math.floor(w.time % 60)
      .toString()
      .padStart(2, '0');
    info.innerHTML =
      `<b>${w.map.name}</b> · ${w.settings.teamSize}v${w.settings.teamSize} · ${host.options.difficulty}<br>` +
      `seed <b>${w.settings.seed}</b> · tick <b>${w.tick}</b> · ${mm}:${ss} · ${w.score[0]}–${w.score[1]}${w.over ? ' · over' : ''}<br>` +
      `${host.state}${host.me >= 0 ? ` as ${TEAM_NAMES[w.players[host.me].team]}` : ''} · ${clock.paused ? 'sim paused' : `${clock.scale}×`}`;
    for (const [s, b] of scaleBtns) b.classList.toggle('on', clock.scale === s);
    pauseBtn.textContent = clock.paused ? 'Resume sim' : 'Pause sim';
    pauseBtn.classList.toggle('on', clock.paused);
  }
  update();
  return update;
}
