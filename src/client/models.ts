// Frames, viewmodels and pickups. Each builder uses the Blender art
// (public/assets/*.glb via assets.ts) once it has loaded, and otherwise the
// blocky stand-ins built from boxes here (same pivots, so animation code
// doesn't care which it gets).

import * as THREE from 'three';
import type { PickupKind } from '../sim/map.ts';
import { art, materialsNamed, type ArtName } from './assets.ts';
import { newAnim, type AnimState } from './frameanim.ts';

export const TEAM_COLORS = [
  // Local 9 (Union): blue-collar blue plates, amber work-light visor.
  { plate: 0x2d5fb5, trim: 0x1b2f52, visor: 0xffb347, light: 0x4f8cff, css: '#4f8cff' },
  // Cassius Ore (Company): white corporate plates, red trim and visor.
  { plate: 0xd8d6cf, trim: 0xb3242b, visor: 0xff3b3b, light: 0xff4d4d, css: '#ff5a5a' },
];

const std = (color: number, rough = 0.6, metal = 0.5, emissive = 0) =>
  new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, emissive, emissiveIntensity: emissive ? 1.6 : 0 });

function part(geo: THREE.BoxGeometry, mat: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  parent.add(m);
  return m;
}

const B = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);

/** Joint offsets (see blender/lib/frame.py): waist above the feet, knee below the hip, elbow below the shoulder. */
export const WAIST = 1.05;
export const KNEE = 0.47;
export const ELBOW = 0.39;

/** A frame's pivots (all rest at zero rotation; src/client/frameanim.ts poses them). */
export interface FrameModel {
  root: THREE.Group;
  /** Pelvis and everything above it. */
  body: THREE.Object3D;
  hipL: THREE.Object3D;
  hipR: THREE.Object3D;
  kneeL: THREE.Object3D;
  kneeR: THREE.Object3D;
  /** Waist pivot: torso, arms and head. */
  chest: THREE.Object3D;
  armL: THREE.Object3D;
  armR: THREE.Object3D;
  elbowL: THREE.Object3D;
  elbowR: THREE.Object3D;
  head: THREE.Object3D;
  shield: THREE.Mesh;
  spineLight: THREE.Mesh;
  /** Arc Blade on the right arm, shown while it's the frame's weapon. */
  blade: THREE.Group;
  /** Arm-cannon muzzle (GLB frames only): where third-person shots start. */
  muzzle?: THREE.Object3D;
  /** Flashed white on a hit. */
  mats: THREE.MeshStandardMaterial[];
  anim: AnimState;
  flash: number;
}

const JOINTS = ['body', 'hipL', 'hipR', 'kneeL', 'kneeR', 'chest', 'armL', 'armR', 'elbowL', 'elbowR', 'head'] as const;
type Joints = Record<(typeof JOINTS)[number], THREE.Object3D>;

function finishFrame(root: THREE.Group, j: Joints, rest: Omit<FrameModel, keyof Joints | 'root' | 'anim' | 'flash'>): FrameModel {
  // Yaw first, then pitch/swing, then roll: legs swing in the plane they're turned to.
  for (const k of ['body', 'hipL', 'hipR', 'chest', 'head'] as const) j[k].rotation.order = 'YXZ';
  const f: FrameModel = { root, ...j, ...rest, anim: newAnim(), flash: 0 };
  return f;
}

const darkMetal = std(0x2c2e31, 0.55, 0.75);
const midMetal = std(0x55585c, 0.5, 0.7);
const hazardMat = std(0xd9a400, 0.6, 0.2);

/**
 * A frame: about 1.8 m tall, facing -z. Origin at the feet.
 * Repurposed mining machinery: heavy shoulders, piston legs, a sensor-block head
 * and the uplink spine on its back.
 */
export function buildFrame(team: number): FrameModel {
  return frameFromArt(team) ?? boxFrame(team);
}

function frameFromArt(team: number): FrameModel | null {
  const model = art(team === 0 ? 'frame_union' : 'frame_company', ['plate', 'trim']);
  if (!model) return null;
  const get = (n: string) => model.getObjectByName(n);
  const j = {} as Joints;
  for (const n of ['body', 'hipL', 'hipR', 'armL', 'armR', 'head'] as const) {
    const o = get(n);
    if (!o) return null; // not a frame we understand: use the stand-in
    j[n] = o;
  }
  // Joints added later (an older GLB lacks them): an empty pivot keeps the art
  // and the animation working, that part just doesn't bend.
  const extra = (n: 'chest' | 'kneeL' | 'kneeR' | 'elbowL' | 'elbowR', parent: THREE.Object3D) => {
    const o = get(n);
    if (o) return o;
    const g = new THREE.Group();
    g.name = n;
    parent.add(g);
    return g;
  };
  j.chest = extra('chest', j.body);
  j.kneeL = extra('kneeL', j.hipL);
  j.kneeR = extra('kneeR', j.hipR);
  j.elbowL = extra('elbowL', j.armL);
  j.elbowR = extra('elbowR', j.armR);
  const spineLight = get('spineLight') as THREE.Mesh | undefined;
  if (!spineLight) return null;
  // Clone only spineLight's material so each frame pulses independently without cloning all 11 frame materials.
  spineLight.material = (spineLight.material as THREE.Material).clone();
  // Shadows from the bulky shell only: the trim, lights and stripes add ~20 shadow draws per frame for nothing visible.
  model.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) m.castShadow = ['plate', 'dark', 'metal'].includes((m.material as THREE.Material).name);
  });
  const root = new THREE.Group();
  root.add(model);
  const blade = bladeGroup();
  j.elbowR.add(blade);
  const shield = shieldBubble();
  root.add(shield);
  const mats = [...materialsNamed(model, 'plate'), ...materialsNamed(model, 'trim')];
  // Subtle team/sky-keyed Fresnel silhouette rim (Render Lab) for instant UT99-speed target readability in dark industrial bays.
  const rimCol = new THREE.Color(TEAM_COLORS[team]?.light ?? 0x8cb8ff).lerp(new THREE.Color(0xc8dcff), 0.35);
  for (const fm of mats) {
    if (fm.userData._rimPatched) continue;
    fm.userData._rimPatched = true;
    fm.onBeforeCompile = (sh) => {
      sh.uniforms.uFrameRim = { value: rimCol };
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec3 uFrameRim;')
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
float fRimNdv = clamp(dot(normalize(vNormal), normalize(vViewPosition)), 0.0, 1.0);
totalEmissiveRadiance += uFrameRim * pow(1.0 - fRimNdv, 3.1) * 0.42;`,
        );
    };
    fm.customProgramCacheKey = () => `tether-frame-rim-${team}`;
  }
  return finishFrame(root, j, { shield, spineLight, blade, muzzle: get('muzzleR'), mats });
}

/** The Arc Blade along the right forearm (built along -y; the arm swings forward to aim). */
function bladeGroup(): THREE.Group {
  const blade = new THREE.Group();
  part(B(0.05, 0.12, 0.08), darkMetal, -0.05, -0.68 + ELBOW, -0.05, blade);
  part(B(0.025, 0.7, 0.1), std(0x111111, 0.3, 0.2, 0x7fe8ff), -0.05, -1.08 + ELBOW, -0.07, blade);
  blade.visible = false;
  return blade;
}

/** Overshield: an additive bubble round the frame. */
function shieldBubble(): THREE.Mesh {
  const shield = new THREE.Mesh(
    new THREE.SphereGeometry(1.15, 18, 12),
    new THREE.MeshBasicMaterial({ color: 0xb070ff, transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending, depthWrite: false }),
  );
  shield.position.y = 1.0;
  shield.scale.set(0.7, 1, 0.7);
  shield.visible = false;
  return shield;
}

function boxFrame(team: number): FrameModel {
  const tc = TEAM_COLORS[team];
  const plate = std(tc.plate, 0.5, 0.35);
  const trim = std(tc.trim, 0.55, 0.4);
  const visor = std(0x111111, 0.3, 0.2, tc.visor);
  const spineGlow = std(0x111111, 0.3, 0.2, tc.light);
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const pivot = (parent: THREE.Object3D, x: number, y: number, z = 0) => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    parent.add(g);
    return g;
  };

  // Legs: hip pivots at 0.88 m, knees 0.47 below.
  const mkLeg = (x: number) => {
    const hip = pivot(body, x, 0.88);
    part(B(0.26, 0.48, 0.3), darkMetal, 0, -0.24, 0, hip); // thigh
    const knee = pivot(hip, 0, -KNEE);
    part(B(0.3, 0.44, 0.34), plate, 0, -0.62 + KNEE, 0.02, knee); // shin plate
    part(B(0.1, 0.36, 0.1), midMetal, 0, -0.5 + KNEE, 0.2, knee); // piston
    part(B(0.34, 0.12, 0.46), trim, 0, -0.82 + KNEE, -0.05, knee); // boot
    return [hip, knee];
  };
  const [hipL, kneeL] = mkLeg(-0.2);
  const [hipR, kneeR] = mkLeg(0.2);

  part(B(0.6, 0.22, 0.4), darkMetal, 0, 0.95, 0, body); // pelvis
  // Everything above the waist: frame-space heights minus WAIST.
  const chest = pivot(body, 0, WAIST);
  const W0 = -WAIST;
  part(B(0.82, 0.58, 0.52), plate, 0, 1.32 + W0, 0, chest); // torso
  part(B(0.6, 0.18, 0.06), hazardMat, 0, 1.12 + W0, -0.27, chest); // hazard band on the chest
  part(B(0.5, 0.2, 0.08), trim, 0, 1.42 + W0, -0.27, chest); // chest plate
  const shoulderL = part(B(0.34, 0.24, 0.5), trim, -0.55, 1.55 + W0, 0, chest);
  const shoulderR = part(B(0.34, 0.24, 0.5), trim, 0.55, 1.55 + W0, 0, chest);
  shoulderL.rotation.z = 0.15;
  shoulderR.rotation.z = -0.15;

  // Uplink spine on the back (the backstab weak point, later).
  part(B(0.12, 0.62, 0.1), midMetal, 0, 1.45 + W0, 0.3, chest);
  part(B(0.04, 0.4, 0.04), darkMetal, 0, 1.92 + W0, 0.3, chest);
  const spineLight = part(B(0.08, 0.08, 0.08), spineGlow, 0, 2.13 + W0, 0.3, chest);

  // Head: a sensor block with a visor slit.
  const head = pivot(chest, 0, 1.64 + W0);
  part(B(0.36, 0.28, 0.38), darkMetal, 0, 0.06, 0, head);
  part(B(0.3, 0.07, 0.04), visor, 0, 0.08, -0.2, head);
  part(B(0.06, 0.12, 0.06), plate, 0.15, 0.24, 0.05, head); // sensor stub

  const mkArm = (x: number, gun: boolean) => {
    const sh = pivot(chest, x, 1.5 + W0);
    part(B(0.2, 0.5, 0.22), darkMetal, 0, -0.22, 0, sh);
    const el = pivot(sh, 0, -ELBOW);
    part(B(0.24, 0.3, 0.26), plate, 0, -0.5 + ELBOW, -0.05, el);
    if (gun) {
      // Built along the arm (-y); the arm swings forward to aim.
      part(B(0.14, 0.75, 0.16), midMetal, -0.05, -0.72 + ELBOW, 0.1, el);
      part(B(0.06, 0.3, 0.06), darkMetal, -0.05, -1.2 + ELBOW, 0.08, el);
    }
    return [sh, el];
  };
  const [armL, elbowL] = mkArm(-0.48, false);
  const [armR, elbowR] = mkArm(0.48, true);
  const blade = bladeGroup();
  elbowR.add(blade);
  const shield = shieldBubble();
  root.add(shield);

  const j: Joints = { body, hipL, hipR, kneeL, kneeR, chest, armL, armR, elbowL, elbowR, head };
  return finishFrame(root, j, { shield, spineLight, blade, mats: [plate, trim] });
}

// --------------------------------------------------------------- viewmodels

export interface ViewWeapon {
  group: THREE.Group;
  muzzle: THREE.Object3D;
  loadLights?: THREE.Mesh[];
  /** Coil Pistol: the coil rings (glow shows the magazine). Arc Blade: the energy edge. */
  glow?: THREE.Mesh[];
  /** GLB art: the same glow as one material (coil rings + sights / blade edge), and its authored strength. */
  glowMat?: THREE.MeshStandardMaterial;
  glowBase?: number;
  /** Rail Rifle: charge lights (one material each). Arc Mortar: the sticky-mode light. */
  chargeMats?: THREE.MeshStandardMaterial[];
  stickyMat?: THREE.MeshStandardMaterial;
}

/** Viewmodel GLB per weapon (W order), its glow material and the stand-in's placement. */
const VM_ART: { file: ArtName; tip?: string; glow?: string; pos?: [number, number, number]; rot?: [number, number, number]; scale?: number }[] = [
  { file: 'vm_pulse_carbine' },
  { file: 'vm_scatter_cannon' },
  { file: 'vm_hydra_launcher' },
  { file: 'vm_coil_pistol', glow: 'glow_teal', pos: [-0.02, -0.03, -0.16], rot: [0.04, 0.16, 0], scale: 0.85 },
  { file: 'vm_arc_blade', tip: 'tip', glow: 'glow_arc', pos: [0, -0.02, -0.08], rot: [0.12, 0.28, -0.35] },
  { file: 'vm_flechette_smg', glow: 'glow_lime' },
  { file: 'vm_rail_rifle', glow: 'glow_violet' },
  { file: 'vm_arc_mortar', glow: 'glow_blue' },
];

/** First-person weapon models (in view space: -z forward, right-hand side). */
export function buildViewWeapons(): ViewWeapon[] {
  let boxes: ViewWeapon[] | null = null;
  return VM_ART.map((a, i) => {
    const model = art(a.file, true);
    const muzzle = model?.getObjectByName(a.tip ?? 'muzzle');
    if (!model || !muzzle) return (boxes ??= boxViewWeapons())[i];
    const group = new THREE.Group();
    group.add(model);
    if (a.pos) group.position.set(...a.pos);
    if (a.rot) group.rotation.set(...a.rot);
    if (a.scale) group.scale.setScalar(a.scale);
    model.traverse((o) => (o.castShadow = o.receiveShadow = false));
    const vw: ViewWeapon = { group, muzzle };
    const loads = ['load0', 'load1', 'load2'].map((n) => model.getObjectByName(n) as THREE.Mesh | undefined);
    if (loads.every((l) => l?.isMesh)) vw.loadLights = loads as THREE.Mesh[];
    if (a.glow) {
      vw.glowMat = materialsNamed(model, a.glow)[0];
      // Viewmodel glows fill a big slice of the screen: keep them under the bloom's blow-out point.
      if (vw.glowMat) vw.glowMat.emissiveIntensity *= VM_GLOW;
      vw.glowBase = vw.glowMat?.emissiveIntensity ?? 1;
    }
    const charge = [0, 1, 2, 3].map((n) => materialsNamed(model, `charge${n}`)[0]);
    if (charge.every(Boolean)) vw.chargeMats = charge;
    vw.stickyMat = materialsNamed(model, 'sticky')[0];
    return vw;
  });
}

function boxViewWeapons(): ViewWeapon[] {
  const out: ViewWeapon[] = [];
  const glowCyan = std(0x111111, 0.3, 0.2, 0x37d6ff);
  const glowOrange = std(0x111111, 0.3, 0.2, 0xff8a1f);
  glowCyan.emissiveIntensity = glowOrange.emissiveIntensity = 0.9;
  // No environment map in the viewmodel scene: keep metals mostly diffuse so they don't go black.
  const darkMetal = std(0x45484e, 0.55, 0.25);
  const midMetal = std(0x7a7e85, 0.5, 0.25);

  // Pulse Carbine.
  {
    const g = new THREE.Group();
    part(B(0.09, 0.11, 0.55), darkMetal, 0, 0, -0.1, g);
    part(B(0.07, 0.08, 0.3), midMetal, 0, 0.02, -0.48, g);
    part(B(0.012, 0.025, 0.36), glowCyan, 0.047, 0.03, -0.12, g);
    part(B(0.012, 0.025, 0.36), glowCyan, -0.047, 0.03, -0.12, g);
    part(B(0.06, 0.16, 0.08), darkMetal, 0, -0.12, 0.02, g); // grip
    part(B(0.07, 0.14, 0.1), hazardMat, 0, -0.1, -0.2, g); // magazine
    part(B(0.05, 0.06, 0.12), darkMetal, 0, -0.06, -0.42, g); // EMP tube
    const muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0.02, -0.65);
    g.add(muzzle);
    out.push({ group: g, muzzle });
  }
  // Scatter Cannon.
  {
    const g = new THREE.Group();
    part(B(0.16, 0.14, 0.5), midMetal, 0, 0, -0.12, g);
    part(B(0.07, 0.07, 0.35), darkMetal, -0.04, 0.02, -0.5, g);
    part(B(0.07, 0.07, 0.35), darkMetal, 0.04, 0.02, -0.5, g);
    part(B(0.17, 0.06, 0.22), hazardMat, 0, 0.09, -0.05, g);
    part(B(0.012, 0.03, 0.3), glowOrange, 0.083, -0.02, -0.25, g);
    part(B(0.012, 0.03, 0.3), glowOrange, -0.083, -0.02, -0.25, g);
    part(B(0.07, 0.16, 0.08), darkMetal, 0, -0.13, 0.04, g);
    const muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0.02, -0.7);
    g.add(muzzle);
    out.push({ group: g, muzzle });
  }
  // Hydra Launcher: three tubes, load lights on top.
  {
    const g = new THREE.Group();
    const tube = new THREE.CylinderGeometry(0.045, 0.05, 0.7, 10);
    tube.rotateX(Math.PI / 2);
    for (const [x, y] of [
      [-0.05, 0],
      [0.05, 0],
      [0, 0.085],
    ]) {
      const m = new THREE.Mesh(tube, darkMetal);
      m.position.set(x, y, -0.25);
      g.add(m);
    }
    part(B(0.2, 0.18, 0.3), std(0x6a5a3a, 0.6, 0.4), 0, 0.03, 0.05, g);
    part(B(0.07, 0.16, 0.08), darkMetal, 0, -0.13, 0.08, g);
    const loadLights: THREE.Mesh[] = [];
    for (let i = 0; i < 3; i++) {
      const l = part(B(0.03, 0.02, 0.03), std(0x222222, 0.4, 0.2, 0xff5a1f), -0.05 + i * 0.05, 0.13, 0.05, g);
      loadLights.push(l);
    }
    const muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0.03, -0.62);
    g.add(muzzle);
    out.push({ group: g, muzzle, loadLights });
  }
  // Coil Pistol: a stubby slug thrower with magnetic coil rings round the barrel.
  {
    const g = new THREE.Group();
    part(B(0.07, 0.07, 0.3), darkMetal, 0, 0.01, -0.12, g); // frame
    part(B(0.075, 0.03, 0.26), midMetal, 0, 0.06, -0.12, g); // top rail
    part(B(0.045, 0.045, 0.22), midMetal, 0, 0.035, -0.33, g); // barrel
    part(B(0.06, 0.17, 0.08), darkMetal, 0, -0.1, 0.0, g); // grip
    part(B(0.065, 0.03, 0.08), hazardMat, 0, -0.025, 0.0, g);
    const glow: THREE.Mesh[] = [];
    for (let i = 0; i < 4; i++) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.036, 0.009, 6, 12), std(0x111111, 0.3, 0.2, 0x37d6ff));
      ring.position.set(0, 0.035, -0.25 - i * 0.05);
      g.add(ring);
      glow.push(ring);
    }
    const muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0.035, -0.46);
    g.add(muzzle);
    g.position.set(-0.02, -0.03, -0.16);
    g.rotation.set(0.04, 0.16, 0);
    g.scale.setScalar(0.85);
    out.push({ group: g, muzzle, glow });
  }
  // Arc Blade: a hilt and a long glowing edge, held point-forward.
  {
    const g = new THREE.Group();
    part(B(0.05, 0.16, 0.06), darkMetal, 0, -0.08, 0.04, g); // grip
    part(B(0.12, 0.035, 0.08), midMetal, 0, 0.01, 0.0, g); // guard
    part(B(0.03, 0.03, 0.08), hazardMat, 0, 0.01, 0.06, g);
    const edgeMat = std(0x111111, 0.3, 0.2, 0x7fe8ff);
    edgeMat.emissiveIntensity = 1;
    const edge = part(B(0.012, 0.04, 0.44), edgeMat, 0, 0.025, -0.24, g);
    part(B(0.018, 0.02, 0.4), midMetal, 0, 0.0, -0.21, g); // spine of the blade
    const muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0.03, -0.46);
    g.add(muzzle);
    g.position.set(0.0, -0.02, -0.08);
    g.rotation.set(0.12, 0.28, -0.35);
    out.push({ group: g, muzzle, glow: [edge] });
  }
  // Flechette SMG: compact, a lime dart window.
  {
    const g = new THREE.Group();
    part(B(0.08, 0.1, 0.42), darkMetal, 0, 0, -0.12, g);
    part(B(0.04, 0.04, 0.16), midMetal, 0, 0.02, -0.4, g);
    part(B(0.012, 0.03, 0.2), std(0x111111, 0.3, 0.2, 0x9dff3a), 0.042, 0.02, -0.12, g);
    part(B(0.06, 0.2, 0.07), hazardMat, 0, -0.14, -0.14, g); // long magazine
    part(B(0.06, 0.15, 0.08), darkMetal, 0, -0.11, 0.04, g);
    const muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0.02, -0.5);
    g.add(muzzle);
    out.push({ group: g, muzzle });
  }
  // Rail Rifle: long twin rails, a scope, four charge lights.
  {
    const g = new THREE.Group();
    part(B(0.08, 0.1, 0.6), darkMetal, 0, 0, -0.1, g);
    const rail = std(0x111111, 0.3, 0.2, 0xb070ff);
    part(B(0.015, 0.025, 0.55), rail, 0.03, 0.01, -0.62, g);
    part(B(0.015, 0.025, 0.55), rail, -0.03, 0.01, -0.62, g);
    part(B(0.05, 0.05, 0.2), midMetal, 0, 0.09, -0.08, g); // scope
    part(B(0.06, 0.16, 0.08), darkMetal, 0, -0.12, 0.08, g);
    const chargeMats: THREE.MeshStandardMaterial[] = [];
    for (let i = 0; i < 4; i++) {
      const m = std(0x222222, 0.4, 0.2, 0xb070ff);
      chargeMats.push(m);
      part(B(0.02, 0.015, 0.03), m, 0, 0.055, -0.22 - i * 0.05, g);
    }
    const muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0.01, -0.88);
    g.add(muzzle);
    out.push({ group: g, muzzle, chargeMats });
  }
  // Arc Mortar: a fat drum and a short wide barrel.
  {
    const g = new THREE.Group();
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.18, 12), midMetal);
    drum.rotation.z = Math.PI / 2;
    drum.position.set(0, -0.02, -0.08);
    g.add(drum);
    const barrel = new THREE.CylinderGeometry(0.06, 0.07, 0.4, 10);
    barrel.rotateX(Math.PI / 2);
    const b = new THREE.Mesh(barrel, darkMetal);
    b.position.set(0, 0.03, -0.35);
    g.add(b);
    part(B(0.07, 0.16, 0.08), darkMetal, 0, -0.14, 0.06, g);
    const stickyMat = std(0x222222, 0.4, 0.2, 0x3aa0ff);
    part(B(0.03, 0.02, 0.03), stickyMat, 0, 0.1, -0.1, g);
    const muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0.03, -0.56);
    g.add(muzzle);
    out.push({ group: g, muzzle, stickyMat });
  }
  return out;
}

// ------------------------------------------------------------- throwables

const NADE_ART: ArtName[] = ['grenade_shard', 'grenade_overload', 'grenade_haze'];
const NADE_COLOR = [0xff7a2a, 0xe8f0ff, 0x9aa6b0];

/**
 * A grenade (T.Shard / Overload / Haze) or Tripmine (T.Mine) at world scale,
 * with its blinking `light` mesh (null on the stand-in if none). The Tripmine's
 * local +Y is the surface normal; its `laser` node is the beam origin.
 */
export function buildThrowable(kind: number): { root: THREE.Object3D; light: THREE.MeshStandardMaterial | null } {
  const model = art(kind === 3 ? 'tripmine' : NADE_ART[kind], true);
  if (model) {
    const light = materialsNamed(model, 'light')[0] ?? null;
    model.getObjectByName('pin')?.removeFromParent();
    return { root: model, light };
  }
  const g = new THREE.Group();
  const light = std(0x222222, 0.4, 0.2, kind === 3 ? 0xff3030 : 0xff5a1f);
  if (kind === 3) {
    part(B(0.16, 0.05, 0.1), std(0x3a3d42, 0.6, 0.3), 0, 0.025, 0, g);
    part(B(0.03, 0.02, 0.03), light, 0, 0.06, 0, g);
  } else {
    g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.12, 8), std(NADE_COLOR[kind], 0.6, 0.3)));
    part(B(0.03, 0.03, 0.03), light, 0, 0.07, 0, g);
  }
  return { root: g, light };
}

// ------------------------------------------------------------------ pickups

/** A pickup model, centred on its origin (spun and bobbed by the renderer). */
export function buildPickup(kind: PickupKind): THREE.Group {
  // Throwables have no pickup GLB: the grenade itself, scaled up.
  const nade = ({ shard: 0, overload: 1, haze: 2, mine: 3 } as Partial<Record<PickupKind, number>>)[kind];
  if (nade !== undefined) {
    const g = new THREE.Group();
    const m = buildThrowable(nade).root;
    m.scale.setScalar(nade === 3 ? 2.4 : 3);
    if (nade === 3) m.rotation.x = Math.PI / 2;
    g.add(m);
    return g;
  }
  const model = art(`pickup_${kind}` as ArtName);
  if (model) {
    for (const m of materialsNamed(model, 'glow')) m.emissive.setHex(PICKUP_GLOW[kind]);
    const g = new THREE.Group();
    g.add(model);
    return g;
  }
  return boxPickup(kind);
}

function boxPickup(kind: PickupKind): THREE.Group {
  const g = new THREE.Group();
  switch (kind) {
    case 'health': {
      part(B(0.36, 0.5, 0.36), std(0xe8e8e8, 0.5, 0.2), 0, 0, 0, g);
      part(B(0.38, 0.12, 0.38), std(0x111111, 0.4, 0.2, 0x3dff7a), 0, 0, 0, g);
      part(B(0.12, 0.38, 0.38), std(0x111111, 0.4, 0.2, 0x3dff7a), 0, 0, 0, g);
      break;
    }
    case 'armour':
    case 'plating': {
      const s = kind === 'armour' ? 1 : 0.7;
      part(B(0.7 * s, 0.5 * s, 0.14), std(0x7d8896, 0.45, 0.8), 0, 0, 0, g);
      part(B(0.5 * s, 0.1 * s, 0.16), std(0x111111, 0.4, 0.2, 0x5fb8ff), 0, 0.05, 0, g);
      part(B(0.2 * s, 0.3 * s, 0.16), hazardMat, 0.28 * s, -0.05, 0, g);
      break;
    }
    case 'shield': {
      const core = new THREE.Mesh(new THREE.IcosahedronGeometry(0.28, 0), std(0x220033, 0.3, 0.2, 0xb070ff));
      g.add(core);
      const shell = new THREE.Mesh(
        new THREE.IcosahedronGeometry(0.5, 1),
        new THREE.MeshBasicMaterial({ color: 0xc490ff, wireframe: true, transparent: true, opacity: 0.6 }),
      );
      g.add(shell);
      break;
    }
    case 'hydra': {
      const tube = new THREE.CylinderGeometry(0.06, 0.07, 0.9, 10);
      tube.rotateX(Math.PI / 2);
      for (const [x, y] of [
        [-0.07, 0],
        [0.07, 0],
        [0, 0.12],
      ]) {
        const m = new THREE.Mesh(tube, darkMetal);
        m.position.set(x, y, 0);
        g.add(m);
      }
      part(B(0.26, 0.24, 0.36), std(0x6a5a3a, 0.6, 0.4), 0, 0.04, 0.2, g);
      part(B(0.28, 0.05, 0.2), std(0x111111, 0.4, 0.2, 0xff5a1f), 0, 0.18, 0.2, g);
      break;
    }
    case 'rail':
    case 'mortar':
      part(B(0.18, 0.18, 0.9), darkMetal, 0, 0, 0, g);
      part(B(0.2, 0.05, 0.3), std(0x111111, 0.4, 0.2, PICKUP_GLOW[kind]), 0, 0.12, 0, g);
      break;
    case 'ammo': {
      part(B(0.6, 0.34, 0.38), std(0x4b5a2a, 0.7, 0.3), 0, 0, 0, g);
      part(B(0.62, 0.06, 0.4), hazardMat, 0, 0.1, 0, g);
      part(B(0.2, 0.05, 0.05), std(0x111111, 0.4, 0.2, 0xffd84a), 0, 0.0, -0.2, g);
      break;
    }
  }
  return g;
}

/** Scale on viewmodel glow materials (they sit right in front of the camera, so bloom hits them hardest). */
const VM_GLOW = 0.5;

export const PICKUP_GLOW: Record<PickupKind, number> = {
  health: 0x3dff7a,
  armour: 0x5fb8ff,
  plating: 0x5fb8ff,
  shield: 0xb070ff,
  hydra: 0xff7a2a,
  ammo: 0xffd84a,
  rail: 0xb070ff,
  mortar: 0x3aa0ff,
  shard: 0xff8a3a,
  overload: 0xe8f0ff,
  haze: 0x9aa6b0,
  mine: 0xff3030,
};
