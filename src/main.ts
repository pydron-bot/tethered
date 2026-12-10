import { roleByKey, ROLES } from './sim/roles.ts';
import './style.css';
import { Audio } from './client/audio.ts';
import { Callouts, tension } from './client/callouts.ts';
import { hasUnseenChanges, markChangesSeen, renderChangelog } from './client/changelog.ts';
import { BTN, Pad, type PadLike } from './client/gamepad.ts';
import { Hud } from './client/hud.ts';
import { InputState } from './client/input.ts';
import { PadNav } from './client/padnav.ts';
import { PracticeHud } from './client/practicehud.ts';
import { loadPrefs, PracticeMenu, savePrefs } from './client/practicemenu.ts';
import { Renderer, type ViewSpec } from './client/render.ts';
import { QUALITIES, type Quality } from './client/post.ts';
import { ScreenAwake } from './client/wakelock.ts';
import { DebugOverlays } from './dev/overlay.ts';
import { devPanel } from './dev/panel.ts';
import { applyStoredTuning } from './dev/presets.ts';
import { stepsFor } from './dev/timestep.ts';
import { registerStoredMaps } from './editor/storage.ts';
import type { Difficulty } from './sim/bot.ts';
import { DEFAULT_MAP, MAPS, PRACTICE_MAPS } from './sim/map.ts';
import { Match, setDefaultMap, type MatchOptions } from './sim/match.ts';
import { Practice } from './sim/practice.ts';
import { diffTuning, getValue, setValue } from './sim/tuning.ts';
import { idleInput, TICK, type Input } from './sim/world.ts';

declare const __BUILD__: string;
declare const __VERSION__: string;

interface Settings {
  team: number;
  difficulty: Difficulty;
  sens: number;
  fov: number;
  volume: number;
  invertY: boolean;
  /** Controller right-stick look speed. */
  stickSens: number;
  /** Keep the screen on while playing or watching (Screen Wake Lock). */
  keepAwake: boolean;
  /** Post-processing level (high: AO + bloom; medium: bloom; low: none). */
  graphics: Quality;
  /** Motion blur strength, 0 (off) … 1 (Medium and High graphics only). */
  motionBlur: number;
  /** Map id picked on the menu (?map= overrides it for that visit). */
  map?: string;
  /** Role key (roles.ts) for your frame. */
  role?: string;
  /** Take the role's alternative loadout (Infiltrator: Marksman) when it has one. */
  marksman?: boolean;
}

const KEY = 'tethered.settings';
const settings: Settings = { team: 0, difficulty: 'normal', sens: 1, fov: 90, volume: 0.7, invertY: false, stickSens: 1, keepAwake: true, graphics: matchMedia('(pointer: fine)').matches ? 'high' : 'medium', motionBlur: 0.5 };
let chosenGraphics = false;
try {
  const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
  chosenGraphics = 'graphics' in saved;
  Object.assign(settings, saved);
} catch {
  // ignore bad saved settings
}
const save = () => localStorage.setItem(KEY, JSON.stringify(settings));
/** Your role (roles.ts) from the settings; Assault if unset. */
const myRole = (): number => roleByKey(settings.role) ?? 0;
/** Loadout within the role: 1 = its `alt` (Marksman) when it has one and you picked it. */
const myLoadout = (): number => (settings.marksman && ROLES[myRole()].alt ? 1 : 0);

const params = new URLSearchParams(location.search);
// ?autoplay: watch a bot's first-person view (no menu). Used for screenshots and as a demo.
const autoplay = params.has('autoplay');
const seed = Number(params.get('seed') ?? Math.floor(Math.random() * 1e9));
// ?map=yard: the original small arena (default: Ore Terminal). ?map=custom:<name>: a map from the map designer.
registerStoredMaps();
setDefaultMap(params.get('map') ?? settings.map);
// Dev panel tuning (localStorage tethered.tuning) applies before the first match is built.
applyStoredTuning();

const canvas = document.getElementById('view') as HTMLCanvasElement;
const ui = document.getElementById('ui')!;
const $ = (id: string) => document.getElementById(id)!;

type State = 'menu' | 'playing' | 'paused' | 'watch';
let state: State = 'menu';
/** How the current match was made (the dev panel restarts with these). */
let matchOpts: MatchOptions;
// Firing Range (practice mode): drills, dummy and duel settings, best course time (localStorage tethered.practice).
const practicePrefs = loadPrefs();
function createMatch(o: MatchOptions): Match {
  matchOpts = o;
  if (o.map && PRACTICE_MAPS[o.map]) {
    const pr = new Practice({ seed: o.seed, settings: practicePrefs.settings });
    if (practicePrefs.courseBest !== null) pr.course.best = practicePrefs.courseBest;
    return pr;
  }
  return new Match(o);
}
/** The practice controller when on the Firing Range. */
const practice = (): Practice | null => (match instanceof Practice ? match : null);
let match = createMatch({ difficulty: settings.difficulty, humanTeam: -1, seed });
const renderer = new Renderer(canvas, match.world);
// Software WebGL (no GPU) can't keep up with ambient occlusion: start it on Medium unless the player picked.
if (!chosenGraphics && renderer.software && settings.graphics === 'high') settings.graphics = 'medium';
// Menu text follows the map (?map= or the menu's map picker).
function modeNote(): void {
  const w = match.world;
  const teamFormat = `${w.settings.teamSize}v${w.settings.teamSize}`;
  const mode = w.assault ? 'Attack/Defend · two rounds, sides swap' : 'Team Deathmatch';
  $('mode-note').textContent = `${teamFormat} ${mode} · ${w.map.name} · bots fill every slot`;
  $('btn-watch').querySelector('span')!.textContent = `spectate a live ${teamFormat} bot match`;
}
modeNote();
const hud = new Hud(ui);
const callouts = new Callouts(hud.root);
hud.project = (p) => renderer.project(p);
const input = new InputState(canvas);
// Game controllers (src/client/gamepad.ts): play with a pad, menus included; on phones a pad unlocks playing.
const pad = new Pad(() => (navigator.getGamepads?.() ?? []) as unknown as readonly (PadLike | null)[]);
const padNav = new PadNav();
// Read the pad between frames too: on a slow frame a quick tap would otherwise come and go unseen.
setInterval(() => pad.sample(), 8);
let padWas = false;
const audio = new Audio();
const awake = new ScreenAwake();
const practiceHud = new PracticeHud(hud.root, renderer.scene, renderer.camera);
practiceHud.damageNumbers = practicePrefs.damageNumbers;
const practiceMenu = new PracticeMenu(ui, {
  get practice() {
    return practice();
  },
  changed(moved) {
    const pr = practice();
    if (moved && pr) input.reset(pr.me.yaw);
  },
  damageNumbers(on) {
    practiceHud.damageNumbers = on;
  },
  close: () => setPracticeMenu(false),
  leave() {
    setPracticeMenu(false);
    toMenu();
  },
}, practicePrefs);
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
const clock = devPanel.clock;
let last = performance.now();

function applySettings(): void {
  input.sensitivity = settings.sens;
  input.stickSens = settings.stickSens;
  input.invertY = settings.invertY;
  renderer.fov = vFov(settings.fov);
  audio.setVolume(settings.volume);
  awake.enabled = settings.keepAwake;
  renderer.setQuality(QUALITIES.includes(settings.graphics) ? settings.graphics : 'high');
  renderer.setMotionBlur(Number(settings.motionBlur) || 0);
  awake.sync();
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

function startMatch(team: number, opts?: MatchOptions): void {
  if (!opts?.map || !PRACTICE_MAPS[opts.map]) {
    settings.team = team;
    save();
  }
  audio.start();
  match = createMatch(opts ?? { difficulty: settings.difficulty, humanTeam: team, humanRole: myRole(), humanLoadout: myLoadout(), seed: Math.floor(Math.random() * 1e9) });
  me = match.human;
  renderer.setWorld(match.world);
  hud.reset();
  callouts.reset();
  hud.show(true);
  input.reset(match.world.players[me].yaw);
  // With the dev panel open the mouse stays free until it closes.
  input.enabled = !devPanel.isOpen;
  clock.acc = 0;
  setState('playing');
  syncPractice();
  if (!devPanel.isOpen) input.lock();
}

/** The Firing Range: you against training dummies and duel bots (src/sim/practice.ts). */
function startPractice(): void {
  startMatch(0, { difficulty: settings.difficulty, humanTeam: 0, map: 'range', seed: Math.floor(Math.random() * 1e9) });
}

/** Practice HUD and menu follow the current match. */
function syncPractice(): void {
  const pr = practice();
  document.body.classList.toggle('practice', !!pr);
  practiceHud.show(!!pr && me >= 0, pr);
  if (!pr && practiceMenu.open) practiceMenu.setOpen(false);
}

/** Open / close the practice menu (P). Open frees the mouse; the range keeps running. */
function setPracticeMenu(on: boolean): void {
  if (!practice() || (state !== 'playing' && state !== 'paused')) on = false;
  if (on === practiceMenu.open) return;
  practiceMenu.setOpen(on);
  if (on) {
    input.enabled = false;
    if (state === 'paused') setState('playing');
    if (document.pointerLockElement) document.exitPointerLock();
    return;
  }
  if (state !== 'playing' || devPanel.isOpen) return;
  const pitch = input.pitch;
  input.reset(input.yaw);
  input.pitch = pitch;
  input.enabled = true;
  const r = canvas.requestPointerLock?.() as unknown as Promise<void> | undefined;
  r?.catch?.(() => {
    if (state === 'playing' && !input.locked && !input.padActive) setState('paused');
  });
}

/** Back into play from the pause menu (closing the dev panel re-locks the mouse). */
function resume(): void {
  setState('playing');
  if (devPanel.isOpen) devPanel.setOpen(false);
  else input.lock();
}

/** Pause from the controller (Start): the mouse lock goes too. */
function pause(): void {
  if (document.pointerLockElement) document.exitPointerLock();
  setState('paused');
}

function toMenu(): void {
  input.enabled = false;
  if (document.pointerLockElement) document.exitPointerLock();
  match = createMatch({ difficulty: settings.difficulty, humanTeam: -1, seed: Math.floor(Math.random() * 1e9) });
  me = -1;
  renderer.setWorld(match.world);
  hud.show(false);
  setState('menu');
  syncPractice();
  modeNote();
}

function setState(s: State): void {
  state = s;
  $('menu').classList.toggle('hidden', s !== 'menu');
  $('pause').classList.toggle('hidden', s !== 'paused');
  $('btn-practice-menu').classList.toggle('hidden', !practice());
  $('spectate').classList.toggle('hidden', s !== 'watch');
  document.body.classList.toggle('in-game', s === 'playing');
  document.body.classList.toggle('watching', s === 'watch');
  // Keep the screen on while a match is running, not on the menu or the pause screen.
  awake.want(s === 'playing' || s === 'watch');
}

/** Spectate the bots. Picks up the match already running behind the menu. */
function startWatch(view: 'chase' | 'first' = watchView, opts?: MatchOptions): void {
  audio.start();
  if (opts || match.world.over || match.human >= 0) {
    match = createMatch(opts ?? { difficulty: settings.difficulty, humanTeam: -1, seed: Math.floor(Math.random() * 1e9) });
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
  syncPractice();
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
const mapSel = $('set-map') as HTMLSelectElement;
for (const id of Object.keys(MAPS)) {
  const o = document.createElement('option');
  o.value = id;
  let label = id;
  try {
    const m = MAPS[id]();
    label = `${m.name}${m.assault ? ' · Attack/Defend' : ''}`;
  } catch {
    // a broken custom map still gets listed by id
  }
  o.textContent = label;
  mapSel.appendChild(o);
}
mapSel.value = match.world.map.id in MAPS ? match.world.map.id : DEFAULT_MAP;
mapSel.addEventListener('change', () => {
  settings.map = mapSel.value;
  save();
  setDefaultMap(mapSel.value);
  // Rebuild the match behind the menu on the new map.
  if (state === 'menu') toMenu();
});
// Role for your frame (roles.ts): applies to the next match, or the next re-tether mid-match.
const roleSel = $('set-role') as HTMLSelectElement;
const roleNote = $('role-note');
for (const r of ROLES) {
  const o = document.createElement('option');
  o.value = r.key;
  o.textContent = r.name;
  roleSel.appendChild(o);
}
roleSel.value = ROLES[myRole()].key;
const loadSel = $('set-loadout') as HTMLSelectElement;
const loadLabel = $('loadout-label');
const showRole = () => {
  const r = ROLES[myRole()];
  roleNote.textContent = myLoadout() && r.alt ? r.alt.blurb : r.blurb;
  // Loadout picker: only for roles with an alternative.
  loadLabel.style.display = r.alt ? '' : 'none';
  if (r.alt) {
    loadSel.options[0].textContent = r.stdName ?? 'Standard';
    loadSel.options[1].textContent = r.alt.name;
    loadSel.value = String(myLoadout());
  }
};
loadSel.addEventListener('change', () => {
  settings.marksman = loadSel.value === '1';
  save();
  showRole();
  if (me >= 0 && match.world.settings.roles) match.world.players[me].nextLoadout = myLoadout();
});
/** While down: the role your next frame re-tethers as (also kept as your menu choice). */
function pickRole(i: number): void {
  if (me < 0) return;
  match.world.players[me].nextRole = i;
  settings.role = ROLES[i].key;
  match.world.players[me].nextLoadout = myLoadout();
  roleSel.value = settings.role;
  save();
  showRole();
}
showRole();
roleSel.addEventListener('change', () => {
  settings.role = roleSel.value;
  save();
  showRole();
  if (me >= 0 && match.world.settings.roles) {
    match.world.players[me].nextRole = myRole();
    match.world.players[me].nextLoadout = myLoadout();
  }
});
const diff = $('set-diff') as HTMLSelectElement;
const sens = $('set-sens') as HTMLInputElement;
const fov = $('set-fov') as HTMLInputElement;
const vol = $('set-vol') as HTMLInputElement;
const inv = $('set-invert') as HTMLInputElement;
const stick = $('set-stick') as HTMLInputElement;
const keepAwake = $('set-awake') as HTMLInputElement;
const gfx = $('set-gfx') as HTMLSelectElement;
const blur = $('set-blur') as HTMLInputElement;
diff.value = settings.difficulty;
sens.value = String(settings.sens);
fov.value = String(settings.fov);
vol.value = String(settings.volume);
inv.checked = settings.invertY;
stick.value = String(settings.stickSens);
keepAwake.checked = settings.keepAwake;
gfx.value = settings.graphics;
blur.value = String(settings.motionBlur);
const showVals = () => {
  $('out-sens').textContent = Number(sens.value).toFixed(2);
  $('out-fov').textContent = fov.value;
  $('out-stick').textContent = Number(stick.value).toFixed(2);
  $('out-blur').textContent = Number(blur.value) > 0 ? `${Math.round(Number(blur.value) * 100)}%` : 'off';
  blur.disabled = gfx.value === 'low';
};
showVals();
const onSet = () => {
  settings.difficulty = diff.value as Difficulty;
  settings.sens = Number(sens.value);
  settings.fov = Number(fov.value);
  settings.volume = Number(vol.value);
  settings.invertY = inv.checked;
  settings.stickSens = Number(stick.value);
  settings.keepAwake = keepAwake.checked;
  settings.graphics = gfx.value as Quality;
  settings.motionBlur = Number(blur.value);
  showVals();
  applySettings();
  save();
};
for (const el of [diff, sens, fov, vol, inv, stick, keepAwake, gfx, blur]) el.addEventListener('input', onSet);
$('btn-resume').addEventListener('click', resume);
$('btn-quit').addEventListener('click', toMenu);
$('btn-watch').addEventListener('click', () => startWatch());
$('btn-range').addEventListener('click', startPractice);
$('btn-practice-menu').addEventListener('click', () => setPracticeMenu(true));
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
// What's new (CHANGELOG.md): a dot on the link until this version's notes are opened.
const changesBtn = $('btn-changes');
changesBtn.classList.toggle('new', hasUnseenChanges(__VERSION__));
changesBtn.addEventListener('click', () => {
  renderChangelog($('changelog-body'), __VERSION__);
  markChangesSeen(__VERSION__);
  changesBtn.classList.remove('new');
  $('menu').classList.add('hidden');
  $('changelog').classList.remove('hidden');
});
// Install app: shown when the browser offers to install the PWA (Chrome, Edge, Android); hidden once installed
// or when already running as the app. iOS has no prompt: Share → Add to Home Screen.
interface InstallPrompt extends Event {
  prompt(): Promise<void>;
}
let installPrompt: InstallPrompt | null = null;
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e as InstallPrompt;
  $('install-wrap').classList.remove('hidden');
});
addEventListener('appinstalled', () => {
  installPrompt = null;
  $('install-wrap').classList.add('hidden');
});
$('btn-install').addEventListener('click', () => {
  const p = installPrompt;
  if (!p) return;
  // A prompt can be shown once; if it's dismissed the browser fires beforeinstallprompt again later.
  void p.prompt().catch(() => {});
  installPrompt = null;
  $('install-wrap').classList.add('hidden');
});
$('btn-changes-close').addEventListener('click', () => {
  $('changelog').classList.add('hidden');
  if (state === 'menu') $('menu').classList.remove('hidden');
});

document.addEventListener('pointerlockchange', () => {
  if (state === 'playing' && !input.locked && !match.world.over && !devPanel.isOpen && !practiceMenu.open) setState('paused');
});
canvas.addEventListener('click', () => {
  if (state === 'playing' && !input.locked && !match.world.over && !devPanel.isOpen && !practiceMenu.open) input.lock();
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
  if (practice() && (state === 'playing' || state === 'paused') && !devPanel.isOpen) {
    if (e.code === 'KeyP' && !e.repeat) {
      setPracticeMenu(!practiceMenu.open);
      return;
    }
    if (e.code === 'Escape' && practiceMenu.open) {
      setPracticeMenu(false);
      return;
    }
  }
  if (state === 'playing' && match.world.over) {
    if (e.code === 'Enter') startMatch(settings.team);
    else if (e.code === 'Escape') toMenu();
  } else if (state === 'paused' && e.code === 'Enter') resume();
});

// Keyboard or mouse use switches the hints back from controller buttons.
addEventListener('keydown', () => (input.padActive = false), true);
addEventListener('mousedown', () => (input.padActive = false), true);

/** The menu screen on top, if any (a controller drives it with PadNav). */
function padLayer(): HTMLElement | null {
  if (!$('changelog').classList.contains('hidden')) return $('changelog');
  if (practiceMenu.open) return practiceMenu.root;
  if (state === 'paused') return $('pause');
  if (state === 'menu') return $('menu');
  return null;
}

/**
 * Controller, once per frame: menus, pause (Start), back (B), watch mode and the
 * end of a match. Play itself is InputState.padFrame.
 */
function padFrame(dt: number): void {
  const on = pad.poll();
  if (on !== padWas) {
    padWas = on;
    document.body.classList.toggle('pad', on);
    // A phone that loses its controller mid-match can't play on: pause.
    if (!on && TOUCH && state === 'playing' && !match.world.over) setState('paused');
  }
  if (on && pad.active()) input.padActive = true;
  document.body.classList.toggle('pad-active', on && input.padActive);
  hud.pad = on && input.padActive;
  if (!on || devPanel.isOpen) {
    padNav.clear();
    return;
  }
  const mine = state === 'playing' && me >= 0 ? match.world.players[me] : null;
  input.downed = !!mine && !mine.alive && !!match.world.settings.roles;
  const layer = padLayer();
  const before = `${state}|${layer?.id}`;
  if (layer) {
    padNav.frame(pad, layer, dt);
    const back = pad.pressed(BTN.B);
    if (layer.id === 'changelog') {
      if (back) $('btn-changes-close').click();
    } else if (layer === practiceMenu.root) {
      if (back || pad.pressed(BTN.Back) || pad.pressed(BTN.Start)) setPracticeMenu(false);
    } else if (state === 'paused' && (back || pad.pressed(BTN.Start))) resume();
  } else {
    padNav.clear();
    if (state === 'watch') {
      if (pad.pressed(BTN.Left) || pad.pressed(BTN.LB)) cycleWatch(-1);
      if (pad.pressed(BTN.Right) || pad.pressed(BTN.RB)) cycleWatch(1);
      if (pad.pressed(BTN.A)) $('spec-auto').click();
      if (pad.pressed(BTN.Y)) $('spec-view').click();
      if (pad.pressed(BTN.Back)) $('spec-board').click();
      if (pad.pressed(BTN.B) || pad.pressed(BTN.Start)) toMenu();
    } else if (state === 'playing') {
      if (match.world.over) {
        if (pad.pressed(BTN.A) || pad.pressed(BTN.Start)) startMatch(settings.team);
        else if (pad.pressed(BTN.B)) toMenu();
      } else if (pad.pressed(BTN.Start)) pause();
      else if (practice() && pad.pressed(BTN.Back)) setPracticeMenu(true);
      // Down in a match with roles: D-pad ← → choose the next frame's role.
      const p = me >= 0 ? match.world.players[me] : null;
      if (input.downed && p) {
        const n = ROLES.length;
        if (pad.pressed(BTN.Left)) pickRole((p.nextRole - 1 + n) % n);
        if (pad.pressed(BTN.Right)) pickRole((p.nextRole + 1) % n);
      }
    }
  }
  // A press that changed screens shouldn't also act on the next one (A to deploy isn't a jump).
  if (`${state}|${padLayer()?.id}` !== before) pad.swallow();
}

// Dev panel (F1 / `, or ?dev): live tuning, time controls, cheats. See src/dev/panel.ts.
devPanel.attach({
  get match() {
    return match;
  },
  get state() {
    return state;
  },
  get me() {
    return me;
  },
  get options() {
    return matchOpts;
  },
  camera: renderer.camera,
  canvas,
  newMatch(o) {
    if (o.humanTeam >= 0) startMatch(o.humanTeam, o);
    else startWatch(watchView, o);
  },
  panelOpened(open) {
    if (state !== 'playing' || match.world.over || practiceMenu.open) return;
    if (open) {
      // Free the mouse for the panel; the match keeps running.
      input.enabled = false;
      if (document.pointerLockElement) document.exitPointerLock();
      return;
    }
    const pitch = input.pitch;
    input.reset(input.yaw); // drop keys held while the panel had them
    input.pitch = pitch;
    input.enabled = true;
    const r = canvas.requestPointerLock?.() as unknown as Promise<void> | undefined;
    r?.catch?.(() => {
      if (state === 'playing' && !input.locked && !input.padActive) setState('paused');
    });
  },
});

// Phones and tablets watch the bots, and play once a controller is connected (body.pad).
document.body.classList.toggle('touch', TOUCH);
if (autoplay) startWatch('first');
// ?watch: straight into watch mode (the map designer's "Watch bots").
else if (params.has('watch')) startWatch();

applySettings();
// PWA: the service worker (dist/sw.js, built by vite.config.ts) caches the game for offline play and install.
// A new release installs in the background (and drops the old cache); the next launch runs it. Checking on
// start and whenever the app comes back to the front matters for an installed app that stays open for days.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  addEventListener('load', () => {
    navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`)
      .then((reg) => {
        const check = () => reg.update().catch(() => {});
        check();
        document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check());
      })
      .catch(() => {});
  });
}
resize();

function frame(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  overlays.begin(now);
  devPanel.frame(dt);
  padFrame(dt);
  input.padFrame(pad, dt, state === 'playing' && !match.world.over);
  // Game time this frame (dev time scale / sim pause): drives the sim and the effects.
  const gdt = clock.paused ? 0 : dt * clock.scale;
  const free = devPanel.freecam?.on ? devPanel.freecam : null;
  const world = match.world;
  if (state === 'watch') stepWatch(gdt);
  // Who we're following: the human, a bot being watched, or nobody (orbit camera).
  const viewId = me >= 0 ? me : state === 'watch' ? watchId : -1;
  // Vehicles: E / pad X get on or off only with a free one in reach or while riding (else alt-fire / reload).
  const mine = state === 'playing' && me >= 0 ? world.players[me] : null;
  input.canUse = !!mine && mine.alive && (mine.vehicle >= 0 || world.vehicleInReach(mine) !== null);
  // Through whose eyes (first person: viewmodel, own frame hidden).
  const eyesId = free ? -1 : me >= 0 ? me : state === 'watch' && watchView === 'first' ? watchId : -1;
  if (free && me >= 0) {
    // Free camera: your frame stands still, looking where it was.
    input.yaw = world.players[me].yaw;
    input.pitch = world.players[me].pitch;
  }

  if (state !== 'paused') {
    const n = stepsFor(clock, dt);
    for (let i = 0; i < n; i++) {
      let inp: Input | undefined;
      if (me >= 0) {
        const p = world.players[me];
        input.currentWeapon = p.weapon;
        input.owned = p.has.map((_, i) => world.usable(p, i));
        inp = free ? idleInput(p.yaw, p.pitch) : input.sample();
        // Down: 1-4 pick the role for the next frame (roles.ts).
        if (!p.alive && world.settings.roles && inp.weapon >= 0 && inp.weapon < ROLES.length) pickRole(inp.weapon);
      }
      const simT0 = performance.now();
      match.step(inp);
      overlays.simTick(performance.now() - simT0);
      const ev = world.events;
      for (const e of ev) if (e.type === 'spawn' && e.p === me) input.reset(world.players[me].yaw);
      const pr = practice();
      if (pr && me >= 0) {
        practiceHud.consume(ev, pr.pevents, pr, me);
        for (const pe of pr.pevents) {
          if (pe.what === 'checkpoint' || pe.what === 'start') audio.chime(false, 0.12);
          else if (pe.what === 'finish') {
            audio.chime(pe.time < pe.best, 0.2);
            if (practicePrefs.courseBest === null || pe.time < practicePrefs.courseBest) {
              practicePrefs.courseBest = pe.time;
              savePrefs(practicePrefs);
            }
          }
        }
      }
      renderer.consume(ev, eyesId);
      overlays.consume(ev, world);
      hud.consume(ev, world, viewId);
      callouts.consume(ev, world, viewId, eyesId >= 0 && eyesId === viewId);
      audio.consume(ev, world, viewId);
      if (world.over && me >= 0 && document.pointerLockElement) document.exitPointerLock();
    }
  }

  let view: ViewSpec;
  if (free) view = { mode: 'free', id: -1, yaw: free.yaw, pitch: free.pitch, pos: free.pos };
  else if (me >= 0) view = { mode: 'first', id: me, yaw: input.yaw, pitch: input.pitch };
  else if (state === 'watch') {
    const p = world.players[viewId];
    view = { mode: watchView, id: viewId, yaw: p.yaw, pitch: p.pitch };
  } else view = { mode: 'orbit', id: -1, yaw: 0, pitch: 0 };
  overlays.draw(match, clock.acc / TICK, viewId, dt);
  renderer.render(clock.acc / TICK, view, gdt);
  input.aimScale = renderer.aimScale;
  overlays.end(renderer.camera, match, dt);
  const cam = renderer.camera;
  audio.listener = { x: cam.position.x, y: cam.position.y, z: cam.position.z, yaw: cam.rotation.y };
  hud.update(world, viewId >= 0 ? world.players[viewId] : null, gdt, input.board || (state === 'watch' && showBoard));
  hud.root.classList.toggle('chase', state === 'watch' && watchView === 'chase');
  callouts.update(world, viewId, gdt);
  const pr = practice();
  if (pr && me >= 0) {
    practiceHud.update(pr, input.yaw, input.pitch, gdt);
    practiceMenu.update(dt);
  }
  audio.setTension(state === 'playing' || state === 'watch' ? tension(world) : 0);
  audio.setEngines(world, viewId, state === 'playing' || state === 'watch');
  if (state === 'watch' && Math.floor(now / 500) !== Math.floor((now - dt * 1000) / 500)) updateSpecBar();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// For tools/shot.mjs and debugging in the console.
(window as unknown as { __tether: unknown }).__tether = { get match() { return match; }, renderer, input, dev: devPanel, tuning: { getValue, setValue, diffTuning } };
