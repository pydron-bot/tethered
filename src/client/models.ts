// Frames, viewmodels and pickups. Each builder uses the Blender art
// (public/assets/*.glb via assets.ts) once it has loaded, and otherwise the
// blocky stand-ins built from boxes here (same pivots, so animation code
// doesn't care which it gets).

import * as THREE from 'three';
import type { PickupKind } from '../sim/map.ts';
import { art, materialsNamed, type ArtName } from './assets.ts';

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

export interface FrameModel {
  root: THREE.Group;
  body: THREE.Object3D;
  hipL: THREE.Object3D;
  hipR: THREE.Object3D;
  armL: THREE.Object3D;
  armR: THREE.Object3D;
  head: THREE.Object3D;
  shield: THREE.Mesh;
  spineLight: THREE.Mesh;
  /** Arc Blade on the right arm, shown while it's the frame's weapon. */
  blade: THREE.Group;
  /** Arm-cannon muzzle (GLB frames only): where third-person shots start. */
  muzzle?: THREE.Object3D;
  /** Flashed white on a hit. */
  mats: THREE.MeshStandardMaterial[];
  phase: number;
  flash: number;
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
  const model = art(team === 0 ? 'frame_union' : 'frame_company', true);
  if (!model) return null;
  const get = (n: string) => model.getObjectByName(n);
  const body = get('body');
  const hipL = get('hipL');
  const hipR = get('hipR');
  const armL = get('armL');
  const armR = get('armR');
  const head = get('head');
  const spineLight = get('spineLight') as THREE.Mesh | undefined;
  if (!body || !hipL || !hipR || !armL || !armR || !head || !spineLight) return null;
  // Shadows from the bulky shell only: the trim, lights and stripes add ~20 shadow draws per frame for nothing visible.
  model.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) m.castShadow = ['plate', 'dark', 'metal'].includes((m.material as THREE.Material).name);
  });
  const root = new THREE.Group();
  root.add(model);
  const blade = bladeGroup();
  armR.add(blade);
  armL.rotation.x = 1.3;
  armR.rotation.x = 1.5;
  armL.rotation.z = 0.5;
  const shield = shieldBubble();
  root.add(shield);
  const mats = [...materialsNamed(model, 'plate'), ...materialsNamed(model, 'trim')];
  return { root, body, hipL, hipR, armL, armR, head, shield, spineLight, blade, muzzle: get('muzzleR'), mats, phase: 0, flash: 0 };
}

/** The Arc Blade along the right arm (built along -y; the arm swings forward to aim). */
function bladeGroup(): THREE.Group {
  const blade = new THREE.Group();
  part(B(0.05, 0.12, 0.08), darkMetal, -0.05, -0.68, -0.05, blade);
  part(B(0.025, 0.7, 0.1), std(0x111111, 0.3, 0.2, 0x7fe8ff), -0.05, -1.08, -0.07, blade);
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

  // Legs: hip pivots at 0.88 m.
  const mkLeg = (x: number) => {
    const hip = new THREE.Group();
    hip.position.set(x, 0.88, 0);
    body.add(hip);
    part(B(0.26, 0.48, 0.3), darkMetal, 0, -0.24, 0, hip); // thigh
    part(B(0.3, 0.44, 0.34), plate, 0, -0.62, 0.02, hip); // shin plate
    part(B(0.1, 0.36, 0.1), midMetal, 0, -0.5, 0.2, hip); // piston
    part(B(0.34, 0.12, 0.46), trim, 0, -0.82, -0.05, hip); // boot
    return hip;
  };
  const hipL = mkLeg(-0.2);
  const hipR = mkLeg(0.2);

  part(B(0.6, 0.22, 0.4), darkMetal, 0, 0.95, 0, body); // pelvis
  part(B(0.82, 0.58, 0.52), plate, 0, 1.32, 0, body); // torso
  part(B(0.6, 0.18, 0.06), hazardMat, 0, 1.12, -0.27, body); // hazard band on the chest
  part(B(0.5, 0.2, 0.08), trim, 0, 1.42, -0.27, body); // chest plate
  const shoulderL = part(B(0.34, 0.24, 0.5), trim, -0.55, 1.55, 0, body);
  const shoulderR = part(B(0.34, 0.24, 0.5), trim, 0.55, 1.55, 0, body);
  shoulderL.rotation.z = 0.15;
  shoulderR.rotation.z = -0.15;

  // Uplink spine on the back (the backstab weak point, later).
  part(B(0.12, 0.62, 0.1), midMetal, 0, 1.45, 0.3, body);
  part(B(0.04, 0.4, 0.04), darkMetal, 0, 1.92, 0.3, body);
  const spineLight = part(B(0.08, 0.08, 0.08), spineGlow, 0, 2.13, 0.3, body);

  // Head: a sensor block with a visor slit.
  const head = new THREE.Group();
  head.position.set(0, 1.64, 0);
  body.add(head);
  part(B(0.36, 0.28, 0.38), darkMetal, 0, 0.06, 0, head);
  part(B(0.3, 0.07, 0.04), visor, 0, 0.08, -0.2, head);
  part(B(0.06, 0.12, 0.06), plate, 0.15, 0.24, 0.05, head); // sensor stub

  const mkArm = (x: number, gun: boolean) => {
    const sh = new THREE.Group();
    sh.position.set(x, 1.5, 0);
    body.add(sh);
    part(B(0.2, 0.5, 0.22), darkMetal, 0, -0.22, 0, sh);
    part(B(0.24, 0.3, 0.26), plate, 0, -0.5, -0.05, sh);
    if (gun) {
      // Built along the arm (-y); the arm swings forward to aim.
      part(B(0.14, 0.75, 0.16), midMetal, -0.05, -0.72, 0.1, sh);
      part(B(0.06, 0.3, 0.06), darkMetal, -0.05, -1.2, 0.08, sh);
    }
    return sh;
  };
  const armL = mkArm(-0.48, false);
  const armR = mkArm(0.48, true);
  const blade = bladeGroup();
  armR.add(blade);
  armL.rotation.x = 1.3;
  armR.rotation.x = 1.5;
  armL.rotation.z = 0.5;
  const shield = shieldBubble();
  root.add(shield);

  return { root, body, hipL, hipR, armL, armR, head, shield, spineLight, blade, mats: [plate, trim], phase: 0, flash: 0 };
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
}

/** Viewmodel GLB per weapon (W order), its glow material and the stand-in's placement. */
const VM_ART: { file: ArtName; tip?: string; glow?: string; pos?: [number, number, number]; rot?: [number, number, number]; scale?: number }[] = [
  { file: 'vm_pulse_carbine' },
  { file: 'vm_scatter_cannon' },
  { file: 'vm_hydra_launcher' },
  { file: 'vm_coil_pistol', glow: 'glow_teal', pos: [-0.02, -0.03, -0.16], rot: [0.04, 0.16, 0], scale: 0.85 },
  { file: 'vm_arc_blade', tip: 'tip', glow: 'glow_arc', pos: [0, -0.02, -0.08], rot: [0.12, 0.28, -0.35] },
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
      vw.glowBase = vw.glowMat?.emissiveIntensity ?? 1;
    }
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
  return out;
}

// ------------------------------------------------------------------ pickups

/** A pickup model, centred on its origin (spun and bobbed by the renderer). */
export function buildPickup(kind: PickupKind): THREE.Group {
  const model = art(`pickup_${kind}`);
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
    case 'ammo': {
      part(B(0.6, 0.34, 0.38), std(0x4b5a2a, 0.7, 0.3), 0, 0, 0, g);
      part(B(0.62, 0.06, 0.4), hazardMat, 0, 0.1, 0, g);
      part(B(0.2, 0.05, 0.05), std(0x111111, 0.4, 0.2, 0xffd84a), 0, 0.0, -0.2, g);
      break;
    }
  }
  return g;
}

export const PICKUP_GLOW: Record<PickupKind, number> = {
  health: 0x3dff7a,
  armour: 0x5fb8ff,
  plating: 0x5fb8ff,
  shield: 0xb070ff,
  hydra: 0xff7a2a,
  ammo: 0xffd84a,
};
