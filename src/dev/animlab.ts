// Animation lab (anim.html): a scripted puppet runs, strafes, jumps, slides,
// shoots and gets shot while the frame animator (src/client/frameanim.ts)
// poses one or two frames. Optional side-by-side with the old animation,
// slow motion, and live tuning of ANIM.
//
// URL: ?preset=run  &compare  &company  &speed=0.25  &ui=0  &pause  &t=1.2
// Screenshots: window.__animlab (tools/anim-shot.mjs).

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { loadArt } from '../client/assets.ts';
import { ANIM, animateFrame, animateLegacy, animFire, animHit, newAnim, type AnimInput } from '../client/frameanim.ts';
import { buildFrame, type FrameModel } from '../client/models.ts';
import { CROUCH_HEIGHT, HEIGHT, MOVE } from '../sim/physics.ts';
import { W } from '../sim/weapons.ts';

// ------------------------------------------------------------------- puppet

/** What a preset asks for at time t (seconds since the preset started). */
interface Intent {
  /** Wish direction in the puppet's own space (-1..1). */
  fwd?: number;
  side?: number;
  /** Turn rate (rad/s), or a yaw to snap towards at mouse-flick speed. */
  yawRate?: number;
  yawTo?: number;
  pitch?: number;
  crouch?: boolean;
  jump?: boolean;
  fire?: { weapon: number; alt?: boolean };
  hit?: { damage: number; head?: boolean };
  lunge?: boolean;
}

interface Puppet {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  yaw: number;
  pitch: number;
  onGround: boolean;
  height: number;
  slideT: number;
  lungeT: number;
  prevCrouch: boolean;
}

const every = (t: number, dt: number, period: number, offset = 0) => {
  const a = Math.floor((t - offset) / period);
  const b = Math.floor((t - offset - dt) / period);
  return t >= offset && a !== b;
};

type Preset = { label: string; run: (t: number, dt: number) => Intent };
const PRESETS: Record<string, Preset> = {
  idle: { label: 'Idle', run: (t) => ({ pitch: Math.sin(t * 0.7) * 0.25, yawRate: Math.sin(t * 0.5) * 0.4 }) },
  run: { label: 'Run', run: () => ({ fwd: 1, yawRate: 0.12 }) },
  stop: { label: 'Stop / start', run: (t) => ({ fwd: t % 3 < 1.4 ? 1 : 0, yawRate: 0.1 }) },
  strafe: { label: 'Strafe', run: (t) => ({ side: Math.sin((t * Math.PI) / 2.2) > 0 ? 1 : -1 }) },
  back: { label: 'Backpedal', run: () => ({ fwd: -1, yawRate: 0.12 }) },
  diag: { label: 'Diagonals', run: (t) => (t % 4 < 2 ? { fwd: 1, side: 1 } : { fwd: -1, side: -1 }) },
  circle: { label: 'Circle-strafe', run: () => ({ side: 1, yawRate: MOVE.run / 6 }) },
  turn: { label: 'Turn in place', run: (t) => ({ yawTo: Math.floor(t / 1.6) % 2 ? 1.8 : 0 }) },
  jump: { label: 'Jump', run: (t, dt) => ({ fwd: 1, yawRate: 0.12, jump: every(t, dt, 1.3, 0.4) }) },
  crouch: { label: 'Crouch walk', run: (t) => ({ fwd: t % 4 < 3 ? 1 : 0, crouch: true }) },
  slide: { label: 'Slide', run: (t) => ({ fwd: 1, crouch: t % 3.2 > 1.2 && t % 3.2 < 2.2, yawRate: 0.1 }) },
  shoot: {
    label: 'Shoot',
    run: (t, dt) => {
      const k = Math.floor(t / 3) % 3;
      const w = [W.Carbine, W.Scatter, W.Hydra][k];
      const period = w === W.Carbine ? 0.12 : 0.9;
      return { pitch: Math.sin(t * 0.6) * 0.15, fire: every(t, dt, period, 0.2) ? { weapon: w } : undefined };
    },
  },
  fight: {
    label: 'Duel',
    run: (t, dt) => ({
      side: Math.sin(t * 3.1) + Math.sin(t * 1.3) > 0 ? 1 : -1,
      fwd: Math.sin(t * 0.9) * 0.6,
      yawRate: Math.sin(t * 1.7) * 0.8,
      jump: every(t, dt, 2.3, 1.1),
      fire: every(t, dt, 0.13) ? { weapon: W.Carbine } : undefined,
      hit: every(t, dt, 1.7, 0.6) ? { damage: 14 + 30 * Math.abs(Math.sin(t)), head: Math.sin(t * 5) > 0.7 } : undefined,
    }),
  },
  hit: { label: 'Take hits', run: (t, dt) => ({ hit: every(t, dt, 0.9, 0.3) ? { damage: 20 + (Math.floor(t / 0.9) % 3) * 25, head: Math.floor(t / 0.9) % 4 === 3 } : undefined }) },
  blade: {
    label: 'Arc Blade',
    run: (t, dt) => ({ fwd: t % 2.4 < 0.35 ? 1 : 0, lunge: every(t, dt, 2.4, 0.05), fire: every(t, dt, 0.6, 0.1) ? { weapon: W.Blade, alt: t % 2.4 < 0.6 } : undefined }),
  },
};
const TOUR = ['run', 'stop', 'strafe', 'back', 'circle', 'turn', 'jump', 'slide', 'crouch', 'fight', 'hit'];
const TOUR_LEN = 4.5;

function newPuppet(): Puppet {
  return { pos: new THREE.Vector3(), vel: new THREE.Vector3(), yaw: 0, pitch: 0, onGround: true, height: HEIGHT, slideT: 0, lungeT: 0, prevCrouch: false };
}

interface Rig {
  frame: FrameModel;
  legacy: boolean;
}

const params = new URLSearchParams(location.search);
let preset = params.get('preset') ?? 'tour';
let presetT = 0;
let puppet = newPuppet();
let rigs: Rig[] = [];

function currentPreset(): { p: Preset; t: number; name: string } {
  if (preset !== 'tour') return { p: PRESETS[preset], t: presetT, name: preset };
  const i = Math.floor(presetT / TOUR_LEN) % TOUR.length;
  return { p: PRESETS[TOUR[i]], t: presetT % TOUR_LEN, name: TOUR[i] };
}

/** One fixed step of the puppet + the animators. */
function step(dt: number): void {
  const { p, t } = currentPreset();
  const it = p.run(t, dt);
  const pu = puppet;
  if (it.yawTo !== undefined) {
    const d = it.yawTo - pu.yaw;
    pu.yaw += Math.sign(d) * Math.min(Math.abs(d), 9 * dt);
  } else pu.yaw += (it.yawRate ?? 0) * dt;
  pu.pitch += ((it.pitch ?? 0) - pu.pitch) * Math.min(1, dt * 8);

  // Crouch, slide.
  const crouch = !!it.crouch;
  const hs = Math.hypot(pu.vel.x, pu.vel.z);
  if (crouch && !pu.prevCrouch && pu.onGround && hs > MOVE.slideMinSpeed) {
    pu.slideT = MOVE.slideTime;
    const k = MOVE.slideSpeed / hs;
    pu.vel.x *= k;
    pu.vel.z *= k;
  }
  if (!crouch) pu.slideT = 0;
  if (pu.slideT > 0) pu.slideT -= dt;
  pu.prevCrouch = crouch;
  pu.height += ((crouch ? CROUCH_HEIGHT : HEIGHT) - pu.height) * Math.min(1, dt * 14);

  // Ground movement.
  const sy = Math.sin(pu.yaw);
  const cy = Math.cos(pu.yaw);
  const f = it.fwd ?? 0;
  const s = it.side ?? 0;
  let wx = -sy * f + cy * s;
  let wz = -cy * f - sy * s;
  const wl = Math.hypot(wx, wz);
  if (wl > 1) {
    wx /= wl;
    wz /= wl;
  }
  const top = crouch && pu.slideT <= 0 ? MOVE.crouchSpeed : MOVE.run;
  if (pu.onGround) {
    if (pu.slideT > 0) {
      const fr = Math.max(0, 1 - MOVE.slideFriction * dt);
      pu.vel.x *= fr;
      pu.vel.z *= fr;
    } else {
      const acc = (crouch ? MOVE.crouchAccel : MOVE.groundAccel) * dt;
      const dx = wx * top - pu.vel.x;
      const dz = wz * top - pu.vel.z;
      const dl = Math.hypot(dx, dz);
      const k = dl > acc ? acc / dl : 1;
      pu.vel.x += dx * k;
      pu.vel.z += dz * k;
    }
    if (it.jump) {
      pu.vel.y = MOVE.jump;
      pu.onGround = false;
      pu.slideT = 0;
    }
  } else {
    pu.vel.y -= MOVE.gravity * dt;
  }
  pu.pos.addScaledVector(pu.vel, dt);
  if (pu.pos.y <= 0 && !pu.onGround) {
    pu.pos.y = 0;
    pu.vel.y = 0;
    pu.onGround = true;
  }
  if (it.lunge) pu.lungeT = 0.35;
  if (pu.lungeT > 0) {
    pu.lungeT -= dt;
    pu.vel.x = -sy * 14;
    pu.vel.z = -cy * 14;
  }

  const inp: AnimInput = {
    vel: pu.vel,
    yaw: pu.yaw,
    pitch: pu.pitch,
    onGround: pu.onGround,
    crouch: (HEIGHT - pu.height) / (HEIGHT - CROUCH_HEIGHT),
    sliding: pu.slideT > 0,
    lunging: pu.lungeT > 0,
  };
  for (const r of rigs) {
    const fm = r.frame;
    // Old one walks a lane to the puppet's left.
    const off = r.legacy ? -1.5 : 0;
    fm.root.position.set(pu.pos.x + cy * off, pu.pos.y, pu.pos.z - sy * off);
    fm.root.rotation.y = pu.yaw;
    fm.blade.visible = preset === 'blade' || currentPreset().name === 'blade';
    if (r.legacy) {
      animateLegacy(fm, inp, dt);
      continue;
    }
    if (it.fire) animFire(fm.anim, it.fire.weapon, !!it.fire.alt);
    if (it.hit) {
      animHit(fm.anim, it.hit.damage, !!it.hit.head);
      fm.flash = 1;
    }
    animateFrame(fm, inp, dt);
    fm.flash = Math.max(0, fm.flash - dt * 6);
    for (const m of fm.mats) {
      m.emissive.setRGB(fm.flash, fm.flash * 0.9, fm.flash * 0.8);
      m.emissiveIntensity = fm.flash > 0 ? 1 : 0;
    }
  }
  presetT += dt;
}

// -------------------------------------------------------------------- scene

const gl = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
gl.setPixelRatio(Math.min(devicePixelRatio, 2));
gl.setSize(innerWidth, innerHeight);
gl.shadowMap.enabled = true;
gl.shadowMap.type = THREE.PCFSoftShadowMap;
gl.toneMapping = THREE.ACESFilmicToneMapping;
gl.toneMappingExposure = 1.05;
document.body.appendChild(gl.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x14161a);
scene.fog = new THREE.Fog(0x14161a, 30, 70);
scene.add(new THREE.HemisphereLight(0x8c9cc8, 0x3a3027, 1.1));
const sun = new THREE.DirectionalLight(0xffdcb4, 2.4);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 1, far: 40 });
scene.add(sun, sun.target);
// Lab-only fill from the camera side so dark plates read (the game has no such light).
const fill = new THREE.DirectionalLight(0xc8d4ff, 1.2);
scene.add(fill);

// Floor: a checker so foot skating shows.
const tex = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#3a3d42';
  g.fillRect(0, 0, 128, 128);
  g.fillStyle = '#33363b';
  g.fillRect(0, 0, 64, 64);
  g.fillRect(64, 64, 64, 64);
  g.strokeStyle = '#4a4e55';
  g.strokeRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(200, 200);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
})();
const floor = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9, metalness: 0.1 }));
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);

const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.05, 200);
camera.position.set(3.2, 1.9, 4.2);
const controls = new OrbitControls(camera, gl.domElement);
controls.target.set(0, 1, 0);
controls.enableDamping = true;

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  gl.setSize(innerWidth, innerHeight);
});

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const compareEl = $<HTMLInputElement>('compare');
const companyEl = $<HTMLInputElement>('company');
const speedEl = $<HTMLInputElement>('speed');
const followEl = $<HTMLInputElement>('follow');
compareEl.checked = params.has('compare');
companyEl.checked = params.has('company');
if (params.has('speed')) speedEl.value = params.get('speed')!;
if (params.get('ui') === '0') {
  $('ui').classList.add('hidden');
  $('toggle').style.display = 'none';
}

function buildRigs(): void {
  for (const r of rigs) scene.remove(r.frame.root);
  const team = companyEl.checked ? 1 : 0;
  rigs = [{ frame: buildFrame(team), legacy: false }];
  if (compareEl.checked) rigs.push({ frame: buildFrame(team), legacy: true });
  for (const r of rigs) scene.add(r.frame.root);
}

function restart(): void {
  puppet = newPuppet();
  presetT = 0;
  for (const r of rigs) {
    r.frame.anim = newAnim();
    r.frame.anim.seed = 1;
  }
  camera.position.set(3.2, 1.9, 4.2);
  controls.target.set(0, 1, 0);
}

const presetsEl = $('presets');
const presetButtons: Record<string, HTMLButtonElement> = {};
for (const [id, label] of [['tour', 'Tour'] as const, ...Object.entries(PRESETS).map(([k, v]) => [k, v.label] as const)]) {
  const b = document.createElement('button');
  b.textContent = label;
  b.onclick = () => {
    preset = id;
    restart();
    markPreset();
  };
  presetsEl.appendChild(b);
  presetButtons[id] = b;
}
function markPreset(): void {
  const cur = currentPreset().name;
  for (const [id, b] of Object.entries(presetButtons)) b.classList.toggle('on', id === preset || (preset === 'tour' && id === cur));
}

compareEl.onchange = companyEl.onchange = () => {
  buildRigs();
  restart();
};
const showSpeed = () => ($('speedv').textContent = `${+Number(speedEl.value).toFixed(2)}×`);
speedEl.oninput = showSpeed;
showSpeed();
$('toggle').onclick = () => $('ui').classList.toggle('hidden');

// Tuning sliders over ANIM.
const DEFAULTS = { ...ANIM };
const sliders: (() => void)[] = [];
for (const key of Object.keys(ANIM) as (keyof typeof ANIM)[]) {
  const d = DEFAULTS[key];
  const max = d === 0 ? 1 : Math.abs(d) * 3;
  const lab = document.createElement('label');
  lab.innerHTML = `<span style="width:96px;overflow:hidden;text-overflow:ellipsis" title="${key}">${key}</span><input type="range" min="0" max="${max}" step="${max / 300}"><span class="v"></span>`;
  const input = lab.querySelector('input')!;
  const v = lab.querySelector('.v')!;
  const sync = () => {
    input.value = String(ANIM[key]);
    v.textContent = ANIM[key].toFixed(2);
    lab.style.color = ANIM[key] === d ? '' : '#ffb347';
  };
  input.oninput = () => {
    ANIM[key] = Number(input.value);
    sync();
  };
  sync();
  sliders.push(sync);
  $('sliders').appendChild(lab);
}
$('reset').onclick = () => {
  Object.assign(ANIM, DEFAULTS);
  for (const s of sliders) s();
};
$('copy').onclick = () => {
  const lines = (Object.keys(ANIM) as (keyof typeof ANIM)[]).filter((k) => ANIM[k] !== DEFAULTS[k]).map((k) => `frameanim.ts ANIM.${k}: ${DEFAULTS[k]} → ${+ANIM[k].toFixed(3)}`);
  void navigator.clipboard?.writeText(lines.join('\n') || '(no changes)');
  $('copy').textContent = lines.length ? `Copied ${lines.length}` : 'No changes';
  setTimeout(() => ($('copy').textContent = 'Copy changed values'), 1500);
};

// -------------------------------------------------------------------- loop

const STEP = 1 / 60;
let acc = 0;
let paused = params.has('pause');
let last = performance.now();
addEventListener('keydown', (e) => {
  if (e.key === ' ') {
    paused = !paused;
    e.preventDefault();
  } else if (e.key === '.' && paused) step(STEP);
});

function follow(): void {
  const r = rigs[0];
  if (!r || !followEl.checked) return;
  const p = r.frame.root.position;
  const mid = new THREE.Vector3(p.x, 1, p.z);
  if (rigs.length > 1) mid.add(rigs[1].frame.root.position).setY(2).multiplyScalar(0.5);
  const d = mid.clone().sub(controls.target);
  controls.target.add(d);
  camera.position.add(d);
  sun.position.set(mid.x + 6, 12, mid.z + 4);
  sun.target.position.copy(mid);
}

function frame(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (!paused) {
    acc += dt * Number(speedEl.value);
    while (acc >= STEP) {
      step(STEP);
      acc -= STEP;
    }
  }
  markPreset();
  follow();
  controls.update();
  fill.position.copy(camera.position).add(new THREE.Vector3(0, 3, 0));
  fill.target.position.copy(controls.target);
  fill.target.updateMatrixWorld();
  gl.render(scene, camera);
  requestAnimationFrame(frame);
}

// Screenshot hooks (tools/anim-shot.mjs).
const api = {
  ready: false,
  /** Restart `name` and run it to time t (fixed steps), paused there. */
  seek(name: string, t: number, compare = false): void {
    paused = true;
    preset = name;
    if (compare !== compareEl.checked) {
      compareEl.checked = compare;
      buildRigs();
    }
    restart();
    while (presetT < t - 1e-6) step(STEP);
    follow();
  },
  /** Camera at `yaw` round the frame (0 = in front, -PI/2 = its right side, PI = behind), `dist` m away. */
  view(yaw: number, dist = 5, height = 1.3): void {
    const r = rigs[0].frame.root;
    const target = r.position.clone().setY(r.position.y + 1);
    if (rigs.length > 1) target.add(rigs[1].frame.root.position).setY(r.position.y * 2 + 2).multiplyScalar(0.5);
    const a = r.rotation.y + yaw;
    controls.target.copy(target);
    camera.position.set(target.x - Math.sin(a) * dist, target.y + height - 1, target.z - Math.cos(a) * dist);
    controls.update();
  },
  capture(): string {
    fill.position.copy(camera.position).add(new THREE.Vector3(0, 3, 0));
    fill.target.position.copy(controls.target);
    fill.target.updateMatrixWorld();
    gl.render(scene, camera);
    return gl.domElement.toDataURL('image/png');
  },
};
(window as unknown as { __animlab: typeof api }).__animlab = api;

void loadArt().then(() => {
  buildRigs();
  restart();
  if (params.has('t')) api.seek(preset, Number(params.get('t')), compareEl.checked);
  api.ready = true;
  requestAnimationFrame(frame);
});
