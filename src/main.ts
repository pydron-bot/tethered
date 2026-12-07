import './style.css';
import { Audio } from './client/audio.ts';
import { Hud } from './client/hud.ts';
import { InputState } from './client/input.ts';
import { Renderer, type ViewSpec } from './client/render.ts';
import type { Difficulty } from './sim/bot.ts';
import { Match } from './sim/match.ts';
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

const canvas = document.getElementById('view') as HTMLCanvasElement;
const ui = document.getElementById('ui')!;
const $ = (id: string) => document.getElementById(id)!;

type State = 'menu' | 'playing' | 'paused';
let state: State = 'menu';
let match = new Match({ difficulty: settings.difficulty, humanTeam: -1, seed });
const renderer = new Renderer(canvas, match.world);
const hud = new Hud(ui);
const input = new InputState(canvas);
const audio = new Audio();
let me = -1;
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
  document.body.classList.toggle('in-game', s === 'playing');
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
$('build').textContent = `v${__VERSION__} · ${__BUILD__}`;

document.addEventListener('pointerlockchange', () => {
  if (state === 'playing' && !input.locked && !match.world.over) setState('paused');
});
canvas.addEventListener('click', () => {
  if (state === 'playing' && !input.locked && !match.world.over) input.lock();
});
window.addEventListener('keydown', (e) => {
  if (state === 'playing' && match.world.over) {
    if (e.code === 'Enter') startMatch(settings.team);
    else if (e.code === 'Escape') toMenu();
  } else if (state === 'paused' && e.code === 'Enter') {
    setState('playing');
    input.lock();
  }
});

if (!autoplay && !matchMedia('(pointer: fine)').matches) $('nodesk').classList.remove('hidden');
if (autoplay) {
  $('menu').classList.add('hidden');
  hud.show(true);
}

applySettings();
resize();

function frame(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const world = match.world;
  // Whose eyes: the human's, a bot's in autoplay, or the orbit camera.
  const viewId = me >= 0 ? me : autoplay ? 0 : -1;

  if (state !== 'paused') {
    acc += dt;
    let steps = 0;
    while (acc >= TICK && steps < 6) {
      let inp: Input | undefined;
      if (me >= 0) {
        const p = world.players[me];
        input.currentWeapon = p.weapon;
        input.owned = p.has.map((h, i) => h && p.ammo[i] > 0);
        inp = input.sample();
      }
      match.step(inp);
      const ev = world.events;
      for (const e of ev) if (e.type === 'spawn' && e.p === me) input.reset(world.players[me].yaw);
      renderer.consume(ev, viewId);
      hud.consume(ev, world, viewId);
      audio.consume(ev, world, viewId);
      if (world.over && me >= 0 && document.pointerLockElement) document.exitPointerLock();
      acc -= TICK;
      steps++;
    }
    if (steps === 6) acc = 0;
  }

  let view: ViewSpec;
  if (me >= 0) view = { mode: 'first', id: me, yaw: input.yaw, pitch: input.pitch };
  else if (autoplay) {
    const p = world.players[viewId];
    view = { mode: 'first', id: viewId, yaw: p.yaw, pitch: p.pitch };
  } else view = { mode: 'orbit', id: -1, yaw: 0, pitch: 0 };
  renderer.render(acc / TICK, view, dt);
  const cam = renderer.camera;
  audio.listener = { x: cam.position.x, y: cam.position.y, z: cam.position.z, yaw: cam.rotation.y };
  hud.update(world, viewId >= 0 ? world.players[viewId] : null, dt, input.scoreboard);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// For tools/shot.mjs and debugging in the console.
(window as unknown as { __tether: unknown }).__tether = { get match() { return match; }, renderer, input };
