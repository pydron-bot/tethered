import './style.css';
import { Audio } from './client/audio.ts';
import { Callouts, tension } from './client/callouts.ts';
import { Hud } from './client/hud.ts';
import { InputState } from './client/input.ts';
import { Renderer, type ViewSpec } from './client/render.ts';
import { DebugOverlays } from './dev/overlay.ts';
import type { Difficulty } from './sim/bot.ts';
import { Match, setDefaultMap } from './sim/match.ts';
import { TICK, type Input } from './sim/world.ts';

declare const __BUILD__: string;
declare const __VERSION__: string;

interface Settings {
  team: number;
  difficulty: Difficulty;
  sens: number;
  fov: number;
  volume: number;
  invertY: boolean;
}

const KEY = 'tethered.settings';
const settings: Settings = { team: 0, difficulty: 'normal', sens: 1, fov: 90, volume: 0.7, invertY: false };
try {
  Object.assign(settings, JSON.parse(localStorage.getItem(KEY) ?? '{}'));
} catch {
  // ignore bad saved settings
}
const save = () => localStorage.setItem(KEY, JSON.stringify(settings));

const params = new URLSearchParams(location.search);
// ?autoplay: watch a bot's first-person view (no menu). Used for screenshots and as a demo.
const autoplay = params.has('autoplay');
const seed = Number(params.get('seed') ?? Math.floor(Math.random() * 1e9));
// ?map=yard: the original small arena (default: Ore Terminal).
setDefaultMap(params.get('map'));

const canvas = document.getElementById('view') as HTMLCanvasElement;
const ui = document.getElementById('ui')!;
const $ = (id: string) => document.getElementById(id)!;

type State = 'menu' | 'playing' | 'paused' | 'watch';
let state: State = 'menu';
let match = new Match({ difficulty: settings.difficulty, humanTeam: -1, seed });
const renderer = new Renderer(canvas, match.world);
// Menu text follows the map (?map=).
const teamFormat = `${match.world.settings.teamSize}v${match.world.settings.teamSize}`;
$('mode-note').textContent = `${teamFormat} Team Deathmatch · ${match.world.map.name} · bots fill every slot`;
$('btn-watch').querySelector('span')!.textContent = `spectate a live ${teamFormat} bot match`;
const hud = new Hud(ui);
const callouts = new Callouts(hud.root);
const input = new InputState(canvas);
const audio = new Audio();
// Debug overlays (F2 menu, F3-F8): perf, nav graph, bot brains, hitboxes, pickup timers.
const overlays = new DebugOverlays(renderer);
let me = -1;
// Watch mode (spectating an all-bot match).
let watchId = 0;
let watchView: 'chase' | 'first' = 'chase';
let director = true;
let directorT = 0;
let deadT = 0;
let overT = 0;
let showBoard = false;
const TOUCH = !matchMedia('(pointer: fine)').matches;
let acc = 0;
let last = performance.now();

function applySettings(): void {
  input.sensitivity = settings.sens;
  input.invertY = settings.invertY;
  renderer.fov = vFov(settings.fov);
  audio.setVolume(settings.volume);
}

/** Horizontal FOV setting → vertical FOV for the camera (at the current aspect). */
function vFov(h: number): number {
  const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight) || 16 / 9;
  return (2 * Math.atan(Math.tan(((h * Math.PI) / 180) / 2) / aspect) * 180) / Math.PI;
}

function resize(): void {
  renderer.resize(window.innerWidth, window.innerHeight);
  renderer.fov = vFov(settings.fov);
}
window.addEventListener('resize', resize);

function startMatch(team: number): void {
  settings.team = team;
  save();
  audio.start();
  match = new Match({ difficulty: settings.difficulty, humanTeam: team, seed: Math.floor(Math.random() * 1e9) });
  me = match.human;
  renderer.setWorld(match.world);
  hud.reset();
  callouts.reset();
  hud.show(true);
  input.reset(match.world.players[me].yaw);
  input.enabled = true;
  acc = 0;
  setState('playing');
  input.lock();
}

function toMenu(): void {
  input.enabled = false;
  if (document.pointerLockElement) document.exitPointerLock();
  match = new Match({ difficulty: settings.difficulty, humanTeam: -1, seed: Math.floor(Math.random() * 1e9) });
  me = -1;
  renderer.setWorld(match.world);
  hud.show(false);
  setState('menu');
}

function setState(s: State): void {
  state = s;
  $('menu').classList.toggle('hidden', s !== 'menu');
  $('pause').classList.toggle('hidden', s !== 'paused');
  $('spectate').classList.toggle('hidden', s !== 'watch');
  document.body.classList.toggle('in-game', s === 'playing');
  document.body.classList.toggle('watching', s === 'watch');
}

/** Spectate the bots. Picks up the match already running behind the menu. */
function startWatch(view: 'chase' | 'first' = watchView): void {
  audio.start();
  if (match.world.over || match.human >= 0) {
    match = new Match({ difficulty: settings.difficulty, humanTeam: -1, seed: Math.floor(Math.random() * 1e9) });
    renderer.setWorld(match.world);
  }
  me = -1;
  watchView = view;
  director = true;
  directorT = 0;
  overT = 0;
  showBoard = false;
  watchId = pickAction();
  hud.reset();
  callouts.reset();
  hud.show(true);
  setState('watch');
  updateSpecBar();
}

/** Auto-director: the frame most likely to be in a fight right now. */
function pickAction(): number {
  const w = match.world;
  let best = watchId;
  let bestScore = -Infinity;
  for (const p of w.players) {
    if (!p.alive) continue;
    let sc = Math.random() * 2;
    if (w.time - p.lastFireT < 1.5) sc += 10;
    if (w.time - p.hurtT < 1.5) sc += 5;
    if (p.has[2]) sc += 2;
    sc += p.kills * 0.2;
    sc += w.stats.of(p.id).streak * 0.6; // someone on a spree is worth watching
    if (p.id === watchId) sc -= 4; // prefer a change of scene
    if (sc > bestScore) {
      bestScore = sc;
      best = p.id;
    }
  }
  directorT = 7 + Math.random() * 5;
  deadT = 0;
  return best;
}

function cycleWatch(dir: number): void {
  const n = match.world.players.length;
  watchId = (watchId + dir + n) % n;
  director = false;
  deadT = 0;
  updateSpecBar();
}

function updateSpecBar(): void {
  const p = match.world.players[watchId];
  if (!p) return;
  const team = p.team === 0 ? 'LOCAL 9' : 'CASSIUS ORE';
  $('spec-name').innerHTML = `<span class="t${p.team}">${p.name}</span> · ${team} · K ${p.kills} D ${p.deaths}`;
  $('spec-auto').classList.toggle('on', director);
  $('spec-view').textContent = watchView === 'chase' ? 'Chase cam' : 'Eyes';
  $('spec-board').classList.toggle('on', showBoard);
}

function stepWatch(dt: number): void {
  const w = match.world;
  if (w.over) {
    overT += dt;
    if (overT > 16) startWatch(); // time to read the debrief
    return;
  }
  const p = w.players[watchId];
  if (!p.alive) {
    // Watch the death for a moment, then move on.
    deadT += dt;
    if (deadT > 2.2) watchId = director ? pickAction() : watchId;
  } else if (director) {
    directorT -= dt;
    if (directorT <= 0 && w.time - p.lastFireT > 3) watchId = pickAction();
  }
}

// Menu wiring.
document.querySelectorAll<HTMLButtonElement>('.team-btn').forEach((b) => b.addEventListener('click', () => startMatch(Number(b.dataset.team))));
const diff = $('set-diff') as HTMLSelectElement;
const sens = $('set-sens') as HTMLInputElement;
const fov = $('set-fov') as HTMLInputElement;
const vol = $('set-vol') as HTMLInputElement;
const inv = $('set-invert') as HTMLInputElement;
diff.value = settings.difficulty;
sens.value = String(settings.sens);
fov.value = String(settings.fov);
vol.value = String(settings.volume);
inv.checked = settings.invertY;
const showVals = () => {
  $('out-sens').textContent = Number(sens.value).toFixed(2);
  $('out-fov').textContent = fov.value;
};
showVals();
const onSet = () => {
  settings.difficulty = diff.value as Difficulty;
  settings.sens = Number(sens.value);
  settings.fov = Number(fov.value);
  settings.volume = Number(vol.value);
  settings.invertY = inv.checked;
  showVals();
  applySettings();
  save();
};
for (const el of [diff, sens, fov, vol, inv]) el.addEventListener('input', onSet);
$('btn-resume').addEventListener('click', () => {
  setState('playing');
  input.lock();
});
$('btn-quit').addEventListener('click', toMenu);
$('btn-watch').addEventListener('click', () => startWatch());
$('spec-prev').addEventListener('click', () => cycleWatch(-1));
$('spec-next').addEventListener('click', () => cycleWatch(1));
$('spec-auto').addEventListener('click', () => {
  director = !director;
  if (director) watchId = pickAction();
  updateSpecBar();
});
$('spec-view').addEventListener('click', () => {
  watchView = watchView === 'chase' ? 'first' : 'chase';
  updateSpecBar();
});
$('spec-board').addEventListener('click', () => {
  showBoard = !showBoard;
  updateSpecBar();
});
$('spec-exit').addEventListener('click', toMenu);
$('build').textContent = `v${__VERSION__} · ${__BUILD__}`;

document.addEventListener('pointerlockchange', () => {
  if (state === 'playing' && !input.locked && !match.world.over) setState('paused');
});
canvas.addEventListener('click', () => {
  if (state === 'playing' && !input.locked && !match.world.over) input.lock();
});
window.addEventListener('keydown', (e) => {
  if (state === 'watch') {
    if (e.code === 'ArrowLeft') cycleWatch(-1);
    else if (e.code === 'ArrowRight') cycleWatch(1);
    else if (e.code === 'KeyV') $('spec-view').click();
    else if (e.code === 'KeyA') $('spec-auto').click();
    else if (e.code === 'Tab') {
      e.preventDefault();
      $('spec-board').click();
    } else if (e.code === 'Escape') toMenu();
    return;
  }
  if (state === 'playing' && match.world.over) {
    if (e.code === 'Enter') startMatch(settings.team);
    else if (e.code === 'Escape') toMenu();
  } else if (state === 'paused' && e.code === 'Enter') {
    setState('playing');
    input.lock();
  }
});

// Phones and tablets can't play yet (no mouse/keyboard), but they can watch.
document.body.classList.toggle('touch', TOUCH);
if (autoplay) startWatch('first');

applySettings();
resize();

function frame(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  overlays.begin(now);
  const world = match.world;
  if (state === 'watch') stepWatch(dt);
  // Who we're following: the human, a bot being watched, or nobody (orbit camera).
  const viewId = me >= 0 ? me : state === 'watch' ? watchId : -1;
  // Through whose eyes (first person: viewmodel, own frame hidden).
  const eyesId = me >= 0 ? me : state === 'watch' && watchView === 'first' ? watchId : -1;

  if (state !== 'paused') {
    acc += dt;
    let steps = 0;
    while (acc >= TICK && steps < 6) {
      let inp: Input | undefined;
      if (me >= 0) {
        const p = world.players[me];
        input.currentWeapon = p.weapon;
        input.owned = p.has.map((_, i) => world.usable(p, i));
        inp = input.sample();
      }
      const simT0 = performance.now();
      match.step(inp);
      overlays.simTick(performance.now() - simT0);
      const ev = world.events;
      for (const e of ev) if (e.type === 'spawn' && e.p === me) input.reset(world.players[me].yaw);
      renderer.consume(ev, eyesId);
      overlays.consume(ev, world);
      hud.consume(ev, world, viewId);
      callouts.consume(ev, world, viewId, eyesId >= 0 && eyesId === viewId);
      audio.consume(ev, world, viewId);
      if (world.over && me >= 0 && document.pointerLockElement) document.exitPointerLock();
      acc -= TICK;
      steps++;
    }
    if (steps === 6) acc = 0;
  }

  let view: ViewSpec;
  if (me >= 0) view = { mode: 'first', id: me, yaw: input.yaw, pitch: input.pitch };
  else if (state === 'watch') {
    const p = world.players[viewId];
    view = { mode: watchView, id: viewId, yaw: p.yaw, pitch: p.pitch };
  } else view = { mode: 'orbit', id: -1, yaw: 0, pitch: 0 };
  overlays.draw(match, acc / TICK, viewId, dt);
  renderer.render(acc / TICK, view, dt);
  overlays.end(renderer.camera, match, dt);
  const cam = renderer.camera;
  audio.listener = { x: cam.position.x, y: cam.position.y, z: cam.position.z, yaw: cam.rotation.y };
  hud.update(world, viewId >= 0 ? world.players[viewId] : null, dt, input.scoreboard || (state === 'watch' && showBoard));
  hud.root.classList.toggle('chase', state === 'watch' && watchView === 'chase');
  callouts.update(world, viewId, dt);
  audio.setTension(state === 'playing' || state === 'watch' ? tension(world) : 0);
  if (state === 'watch' && Math.floor(now / 500) !== Math.floor((now - dt * 1000) / 500)) updateSpecBar();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// For tools/shot.mjs and debugging in the console.
(window as unknown as { __tether: unknown }).__tether = { get match() { return match; }, renderer, input };
