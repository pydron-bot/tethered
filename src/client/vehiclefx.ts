// Vehicle visuals (vehicles.ts): the Runner hover bike and the Bastion APC
// (six wheels, a sloped armoured hull, a roof turret that follows the gunner's
// aim; deployed, stabiliser legs drop and a beacon pulses). Procedural three.js
// (no GLB yet): hull and side pods in the side's colours, a seat and bars,
// thruster pads underneath that glow with the throttle, a headlight. It floats
// and bobs a little, noses to the ground and leans into turns. The renderer
// calls `update` once per drawn frame; wrecks are drawn from the `explode`
// event (kind 'wreck') in render.ts.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { lerp } from '../sim/math.ts';
import { tuningOf, VEHICLES, type Vehicle } from '../sim/vehicles.ts';
import type { World } from '../sim/world.ts';
import { TEAM_COLORS } from './models.ts';

/** How high the bike's hull rides over the ground (visual: the sim body sits on it). */
export const HOVER = 0.32;

/** Visual ride height over the sim body's feet, per kind (the Bastion sits on its wheels). */
export function rideHeight(v: Vehicle): number {
  return v.kind === 'bike' ? HOVER : 0;
}

interface BikeView {
  root: THREE.Group;
  /** Pitch and roll (inside the yaw). */
  tilt: THREE.Group;
  plate: THREE.MeshStandardMaterial;
  trim: THREE.MeshStandardMaterial;
  thrust: THREE.MeshStandardMaterial;
  team: number;
  phase: number;
  /** Bastion: the turret (yaw) and gun (pitch), stabiliser legs, beacon, wheels. */
  turret?: THREE.Group;
  barrel?: THREE.Group;
  legs?: THREE.Object3D[];
  beacon?: THREE.MeshStandardMaterial;
  wheels?: THREE.Object3D[];
  legT?: number;
  recoil?: number;
}

interface MergedSet {
  dark: THREE.BufferGeometry;
  plate: THREE.BufferGeometry;
  trim: THREE.BufferGeometry;
  seat?: THREE.BufferGeometry;
  hazard: THREE.BufferGeometry;
  lamp: THREE.BufferGeometry;
  thrust: THREE.BufferGeometry;
}

interface ApcGeos {
  hull: MergedSet;
  beacon: THREE.BufferGeometry;
  leg: THREE.BufferGeometry;
  wheelTire: THREE.BufferGeometry;
  wheelHub: THREE.BufferGeometry;
  turretDark: THREE.BufferGeometry;
  turretTrim: THREE.BufferGeometry;
  barrelDark: THREE.BufferGeometry;
}

const wrapA = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

function bakePart(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
    new THREE.Vector3(1, 1, 1),
  );
  geo.applyMatrix4(m);
  const out = geo.index ? geo.toNonIndexed() : geo;
  if (out !== geo) geo.dispose();
  return out;
}

function mergeGroup(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts)!;
  for (const p of parts) p.dispose();
  return merged;
}

function buildBikeGeos(): MergedSet {
  const L = VEHICLES.bike.length;
  const dark: THREE.BufferGeometry[] = [
    bakePart(new THREE.BoxGeometry(0.5, 0.34, L * 0.72), 0, 0.2, 0.05),
    bakePart(new THREE.CylinderGeometry(0.03, 0.03, 0.8, 8), 0, 0.78, -0.55, 0, 0, Math.PI / 2),
    bakePart(new THREE.BoxGeometry(0.05, 0.28, 0.05), -0.12, 0.66, -0.52, 0.3),
    bakePart(new THREE.BoxGeometry(0.05, 0.28, 0.05), 0.12, 0.66, -0.52, 0.3),
  ];
  const plate: THREE.BufferGeometry[] = [
    bakePart(new THREE.BoxGeometry(0.62, 0.22, L * 0.5), 0, 0.42, -0.1),
    bakePart(new THREE.BoxGeometry(0.5, 0.18, 0.7), 0, 0.3, -L * 0.42, -0.35),
    bakePart(new THREE.BoxGeometry(0.44, 0.2, 0.5), 0, 0.6, -0.3),
  ];
  const trim: THREE.BufferGeometry[] = [bakePart(new THREE.BoxGeometry(0.04, 0.3, 0.35), 0, 0.55, L * 0.38, 0.4)];
  const hazard: THREE.BufferGeometry[] = [];
  const thrust: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) {
    trim.push(bakePart(new THREE.CylinderGeometry(0.17, 0.2, L * 0.85, 12), s * 0.48, 0.12, 0, Math.PI / 2));
    hazard.push(bakePart(new THREE.BoxGeometry(0.06, 0.1, L * 0.6), s * 0.66, 0.15, 0));
    for (const z of [-L * 0.3, L * 0.3]) thrust.push(bakePart(new THREE.CylinderGeometry(0.13, 0.13, 0.03, 12), s * 0.48, -0.08, z));
    thrust.push(bakePart(new THREE.CylinderGeometry(0.12, 0.09, 0.08, 12), s * 0.48, 0.12, L * 0.43, Math.PI / 2));
  }
  return {
    dark: mergeGroup(dark),
    plate: mergeGroup(plate),
    trim: mergeGroup(trim),
    seat: bakePart(new THREE.BoxGeometry(0.42, 0.12, 0.75), 0, 0.58, 0.35),
    hazard: mergeGroup(hazard),
    lamp: bakePart(new THREE.BoxGeometry(0.22, 0.08, 0.04), 0, 0.36, -L * 0.5 + 0.02),
    thrust: mergeGroup(thrust),
  };
}

function buildApcGeos(): ApcGeos {
  const T = VEHICLES.apc;
  const L = T.length;
  const W = T.width;
  const dark: THREE.BufferGeometry[] = [
    bakePart(new THREE.BoxGeometry(W - 0.9, 0.5, L * 0.9), 0, 0.75, 0),
    bakePart(new THREE.CylinderGeometry(0.04, 0.04, 0.6, 6), W * 0.35, 2.05, L * 0.36),
  ];
  const plate: THREE.BufferGeometry[] = [
    bakePart(new THREE.BoxGeometry(W - 0.1, 0.9, L * 0.62), 0, 1.35, L * 0.12),
    bakePart(new THREE.BoxGeometry(W - 0.1, 0.5, L * 0.36), 0, 1.15, -L * 0.3, -0.42),
  ];
  const trim: THREE.BufferGeometry[] = [bakePart(new THREE.BoxGeometry(W * 0.5, 0.8, 0.06), 0, 1.2, L * 0.43)];
  const hazard: THREE.BufferGeometry[] = [];
  const lamp: THREE.BufferGeometry[] = [bakePart(new THREE.BoxGeometry(W * 0.6, 0.1, 0.06), 0, 1.55, -L * 0.18)];
  const thrust: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) {
    trim.push(bakePart(new THREE.BoxGeometry(0.12, 0.42, L * 0.92), s * (W / 2 - 0.02), 1.0, 0));
    hazard.push(bakePart(new THREE.BoxGeometry(0.04, 0.1, L * 0.5), s * (W / 2 + 0.05), 1.25, L * 0.1));
    lamp.push(bakePart(new THREE.BoxGeometry(0.28, 0.12, 0.05), s * 0.85, 1.0, -L * 0.48));
    thrust.push(bakePart(new THREE.CylinderGeometry(0.1, 0.08, 0.1, 10), s * 0.95, 1.55, L * 0.44, Math.PI / 2));
  }
  const barrelDark = mergeGroup([
    bakePart(new THREE.CylinderGeometry(0.07, 0.08, 1.7, 10), -0.14, 0, -0.85, Math.PI / 2),
    bakePart(new THREE.CylinderGeometry(0.07, 0.08, 1.7, 10), 0.14, 0, -0.85, Math.PI / 2),
    bakePart(new THREE.BoxGeometry(0.5, 0.3, 0.5), 0, 0, 0),
  ]);
  return {
    hull: {
      dark: mergeGroup(dark),
      plate: mergeGroup(plate),
      trim: mergeGroup(trim),
      hazard: mergeGroup(hazard),
      lamp: mergeGroup(lamp),
      thrust: mergeGroup(thrust),
    },
    beacon: bakePart(new THREE.SphereGeometry(0.12, 10, 8), W * 0.35, 2.4, L * 0.36),
    leg: new THREE.BoxGeometry(0.22, 0.9, 0.22),
    wheelTire: bakePart(new THREE.CylinderGeometry(0.55, 0.55, 0.42, 16), 0, 0, 0, 0, 0, Math.PI / 2),
    wheelHub: new THREE.BoxGeometry(0.44, 0.5, 0.12),
    turretDark: new THREE.CylinderGeometry(0.75, 0.85, 0.3, 16),
    turretTrim: bakePart(new THREE.BoxGeometry(1.2, 0.55, 1.3), 0, 0.4, 0.1),
    barrelDark,
  };
}

export class VehicleFx {
  private views = new Map<number, BikeView>();
  private alive = new Set<number>();
  private bikeGeos: MergedSet | null = null;
  private apcGeos: ApcGeos | null = null;
  private dark = new THREE.MeshStandardMaterial({ color: 0x24272c, metalness: 0.72, roughness: 0.36 });
  private seat = new THREE.MeshStandardMaterial({ color: 0x15161a, metalness: 0.1, roughness: 0.85 });
  private hazard = (() => {
    // Optical corner-cube retroreflective hazard striping (Render Lab) — catches bright amber return under arena lights & sightlines!
    const m = new THREE.MeshStandardMaterial({ color: 0xd9a400, metalness: 0.28, roughness: 0.32 });
    m.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vHazLocal;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvHazLocal = position;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vHazLocal;')
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
float hzNdv = max(dot(normalize(vNormal), normalize(vViewPosition)), 0.0);
vec3 hzCell = vHazLocal * 36.0;
float hzPrism = 0.72 + smoothstep(0.15, 0.85, max(abs(fract(hzCell.x + hzCell.z) - 0.5), abs(fract(hzCell.y - hzCell.z) - 0.5)) * 2.0) * 0.5;
totalEmissiveRadiance += vec3(1.0, 0.74, 0.08) * smoothstep(0.2, 0.75, hzNdv) * pow(hzNdv, 0.6) * hzPrism * 0.65;`,
        );
    };
    m.customProgramCacheKey = () => 'tether-retro-hazard';
    return m;
  })();
  private lamp = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0xfff1d0, emissiveIntensity: 3 });

  constructor(private scene: THREE.Scene) {}

  private disposeView(v: BikeView): void {
    this.scene.remove(v.root);
    v.plate.dispose();
    v.trim.dispose();
    v.thrust.dispose();
    v.beacon?.dispose();
  }

  clear(): void {
    for (const v of this.views.values()) this.disposeView(v);
    this.views.clear();
  }

  /** Every bike's scene root (the renderer's motion blur gives them their own motion). */
  *roots(): Iterable<THREE.Object3D> {
    for (const v of this.views.values()) yield v.root;
  }

  /** Smoothed pose of a vehicle between ticks (for the chase camera too). */
  pose(v: Vehicle, alpha: number): { x: number; y: number; z: number; yaw: number } {
    return {
      x: lerp(v.prevPos.x, v.pos.x, alpha),
      y: lerp(v.prevPos.y, v.pos.y, alpha),
      z: lerp(v.prevPos.z, v.pos.z, alpha),
      yaw: v.prevYaw + wrapA(v.yaw - v.prevYaw) * alpha,
    };
  }

  /** `dust(pos, vel)`: kick up a dust puff (the renderer's particles). */
  update(world: World, alpha: number, time: number, dust: (x: number, y: number, z: number, vx: number, vz: number) => void): void {
    const alive = this.alive;
    alive.clear();
    for (const v of world.vehicles) {
      alive.add(v.id);
      let view = this.views.get(v.id);
      if (!view) {
        view = this.build(v);
        this.views.set(v.id, view);
        this.scene.add(view.root);
      }
      if (view.team !== v.team) this.paint(view, v.team);
      const p = this.pose(v, alpha);
      const bob = v.kind === 'bike' ? Math.sin(time * 2.2 + view.phase) * 0.04 * (v.driver >= 0 ? 1 : 0.6) : 0;
      view.root.position.set(p.x, p.y + rideHeight(v) + bob, p.z);
      view.root.rotation.y = p.yaw;
      view.tilt.rotation.set(v.pitch, 0, v.roll, 'XYZ');
      const sp = Math.hypot(v.vel.x, v.vel.z);
      if (view.turret && view.barrel) {
        view.turret.rotation.y = wrapA(v.gunYaw - p.yaw);
        view.barrel.rotation.x = v.gunPitch;
        view.recoil = Math.max(0, (view.recoil ?? 0) - 0.06);
        view.barrel.position.z = (view.recoil ?? 0) * 0.25;
        // Wheels turn with the ground speed (forward or back).
        const f = -Math.sin(v.yaw) * v.vel.x - Math.cos(v.yaw) * v.vel.z;
        for (const wl of view.wheels!) wl.rotation.x -= (f / 0.55) * (1 / 60);
        // Legs ease down when deployed; the beacon pulses.
        view.legT = (view.legT ?? 0) + ((v.deployed ? 1 : 0) - (view.legT ?? 0)) * 0.08;
        for (const l of view.legs!) l.position.y = 0.55 - view.legT * 0.5;
        view.beacon!.emissiveIntensity = v.deployed ? 1.5 + Math.sin(time * 6) * 1.4 : 0.15;
      }
      view.thrust.emissiveIntensity = (v.driver >= 0 ? 1.4 : 0.5) + Math.max(0, v.throttle) * 2.2 + Math.sin(time * 30 + view.phase) * 0.25;
      // Dust off the ground at speed.
      if (v.onGround && sp > 4 && Math.random() < Math.min(0.9, sp / 25)) {
        dust(p.x + (Math.random() - 0.5) * 0.8, p.y + 0.1, p.z + (Math.random() - 0.5) * 0.8, -v.vel.x * 0.15, -v.vel.z * 0.15);
      }
    }
    for (const [id, view] of this.views) {
      if (alive.has(id)) continue;
      this.disposeView(view);
      this.views.delete(id);
    }
  }

  /** The gun just fired (vehicleShot): kick the barrel back. */
  recoil(id: number): void {
    const view = this.views.get(id);
    if (view) view.recoil = 1;
  }

  private paint(view: BikeView, team: number): void {
    const c = TEAM_COLORS[team];
    view.plate.color.setHex(c ? c.plate : 0x8a8a86);
    view.trim.color.setHex(c ? c.trim : 0x4a4a48);
    view.thrust.emissive.setHex(c ? c.light : 0xffb060);
    view.team = team;
  }

  private mesh(parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, castShadow = true): THREE.Mesh {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = castShadow;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  }

  private build(v: Vehicle): BikeView {
    if (v.kind === 'apc') return this.buildApc(v);
    const geos = (this.bikeGeos ??= buildBikeGeos());
    const root = new THREE.Group();
    const tilt = new THREE.Group();
    root.add(tilt);
    const plate = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.45, roughness: 0.45 });
    const trim = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.5, roughness: 0.5 });
    const thrust = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0xffffff, emissiveIntensity: 1.5 });
    this.mesh(tilt, geos.dark, this.dark);
    this.mesh(tilt, geos.plate, plate);
    this.mesh(tilt, geos.trim, trim);
    this.mesh(tilt, geos.seat!, this.seat, false);
    this.mesh(tilt, geos.hazard, this.hazard, false);
    this.mesh(tilt, geos.lamp, this.lamp, false);
    this.mesh(tilt, geos.thrust, thrust, false);
    const view: BikeView = { root, tilt, plate, trim, thrust, team: -2, phase: Math.random() * 10 };
    this.paint(view, v.team);
    return view;
  }

  /** The Bastion: nose at -z, the turret behind the middle (where the gun seat is). */
  private buildApc(v: Vehicle): BikeView {
    const T = tuningOf(v);
    const L = T.length;
    const W = T.width;
    const g = T.gun!;
    const geos = (this.apcGeos ??= buildApcGeos());
    const root = new THREE.Group();
    const tilt = new THREE.Group();
    root.add(tilt);
    const plate = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.45, roughness: 0.5 });
    const trim = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.5, roughness: 0.55 });
    const thrust = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0xffffff, emissiveIntensity: 1.2 });
    const beacon = new THREE.MeshStandardMaterial({ color: 0x222222, emissive: 0xffffff, emissiveIntensity: 0.2 });

    // Six wheels, three a side (shared geometries).
    const wheels: THREE.Object3D[] = [];
    for (const s of [-1, 1]) {
      for (const z of [-L * 0.34, 0, L * 0.34]) {
        const wl = new THREE.Group();
        wl.position.set(s * (W / 2 - 0.25), 0.55, z);
        tilt.add(wl);
        this.mesh(wl, geos.wheelTire, this.seat);
        this.mesh(wl, geos.wheelHub, this.dark, false);
        wheels.push(wl);
      }
    }
    // Merged static hull buckets.
    this.mesh(tilt, geos.hull.dark, this.dark);
    this.mesh(tilt, geos.hull.plate, plate);
    this.mesh(tilt, geos.hull.trim, trim);
    this.mesh(tilt, geos.hull.hazard, this.hazard, false);
    this.mesh(tilt, geos.hull.lamp, this.lamp, false);
    this.mesh(tilt, geos.hull.thrust, thrust, false);
    this.mesh(tilt, geos.beacon, beacon, false);
    // Stabiliser legs at the corners (drop when deployed).
    const legs: THREE.Object3D[] = [];
    for (const s of [-1, 1]) {
      for (const z of [-L * 0.45, L * 0.45]) {
        const leg = this.mesh(tilt, geos.leg, this.hazard, false);
        leg.position.set(s * (W / 2 - 0.1), 0.55, z);
        legs.push(leg);
      }
    }
    // Turret and merged twin-barrel autocannon.
    const turret = new THREE.Group();
    turret.position.set(0, 1.8, g.seatBack);
    tilt.add(turret);
    this.mesh(turret, geos.turretDark, this.dark);
    this.mesh(turret, geos.turretTrim, trim);
    const barrel = new THREE.Group();
    barrel.position.set(0, g.muzzleUp - 1.8, -0.4);
    turret.add(barrel);
    this.mesh(barrel, geos.barrelDark, this.dark);
    const view: BikeView = { root, tilt, plate, trim, thrust, team: -2, phase: Math.random() * 10, turret, barrel, legs, beacon, wheels, legT: v.deployed ? 1 : 0, recoil: 0 };
    this.paint(view, v.team);
    return view;
  }
}
