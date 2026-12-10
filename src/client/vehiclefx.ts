// Vehicle visuals (vehicles.ts): the Runner hover bike and the Bastion APC
// (six wheels, a sloped armoured hull, a roof turret that follows the gunner's
// aim; deployed, stabiliser legs drop and a beacon pulses). Procedural three.js
// (no GLB yet): hull and side pods in the side's colours, a seat and bars,
// thruster pads underneath that glow with the throttle, a headlight. It floats
// and bobs a little, noses to the ground and leans into turns. The renderer
// calls `update` once per drawn frame; wrecks are drawn from the `explode`
// event (kind 'wreck') in render.ts.

import * as THREE from 'three';
import { lerp } from '../sim/math.ts';
import { tuningOf, type Vehicle } from '../sim/vehicles.ts';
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

const wrapA = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export class VehicleFx {
  private views = new Map<number, BikeView>();
  private dark = new THREE.MeshStandardMaterial({ color: 0x24272c, metalness: 0.6, roughness: 0.45 });
  private seat = new THREE.MeshStandardMaterial({ color: 0x15161a, metalness: 0.1, roughness: 0.85 });
  private hazard = new THREE.MeshStandardMaterial({ color: 0xd9a400, metalness: 0.3, roughness: 0.6 });
  private lamp = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0xfff1d0, emissiveIntensity: 3 });

  constructor(private scene: THREE.Scene) {}

  clear(): void {
    for (const v of this.views.values()) this.scene.remove(v.root);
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
    const alive = new Set<number>();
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
      this.scene.remove(view.root);
      view.root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) m.geometry.dispose();
      });
      view.plate.dispose();
      view.trim.dispose();
      view.thrust.dispose();
      view.beacon?.dispose();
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

  private build(v: Vehicle): BikeView {
    if (v.kind === 'apc') return this.buildApc(v);
    const T = tuningOf(v);
    const L = T.length;
    const root = new THREE.Group();
    const tilt = new THREE.Group();
    root.add(tilt);
    const plate = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.45, roughness: 0.45 });
    const trim = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.5, roughness: 0.5 });
    const thrust = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0xffffff, emissiveIntensity: 1.5 });
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.rotation.set(rx, ry, rz);
      m.castShadow = true;
      m.receiveShadow = true;
      tilt.add(m);
      return m;
    };
    // Spine: a long low hull, nose (-z) tapering down.
    add(new THREE.BoxGeometry(0.5, 0.34, L * 0.72), this.dark, 0, 0.2, 0.05);
    add(new THREE.BoxGeometry(0.62, 0.22, L * 0.5), plate, 0, 0.42, -0.1);
    add(new THREE.BoxGeometry(0.5, 0.18, 0.7), plate, 0, 0.3, -L * 0.42, -0.35);
    // Side pods: the hover drives, long cylinders either side.
    for (const s of [-1, 1]) {
      const pod = add(new THREE.CylinderGeometry(0.17, 0.2, L * 0.85, 12), trim, s * 0.48, 0.12, 0, Math.PI / 2);
      void pod;
      add(new THREE.BoxGeometry(0.06, 0.1, L * 0.6), this.hazard, s * 0.66, 0.15, 0);
      // Thruster pads under each pod, front and back.
      for (const z of [-L * 0.3, L * 0.3]) add(new THREE.CylinderGeometry(0.13, 0.13, 0.03, 12), thrust, s * 0.48, -0.08, z);
      // Rear nozzles.
      add(new THREE.CylinderGeometry(0.12, 0.09, 0.08, 12), thrust, s * 0.48, 0.12, L * 0.43, Math.PI / 2);
    }
    // Seat, tank hump, handlebars, headlight.
    add(new THREE.BoxGeometry(0.42, 0.12, 0.75), this.seat, 0, 0.58, 0.35);
    add(new THREE.BoxGeometry(0.44, 0.2, 0.5), plate, 0, 0.6, -0.3);
    add(new THREE.CylinderGeometry(0.03, 0.03, 0.8, 8), this.dark, 0, 0.78, -0.55, 0, 0, Math.PI / 2);
    for (const s of [-1, 1]) add(new THREE.BoxGeometry(0.05, 0.28, 0.05), this.dark, s * 0.12, 0.66, -0.52, 0.3);
    add(new THREE.BoxGeometry(0.22, 0.08, 0.04), this.lamp, 0, 0.36, -L * 0.5 + 0.02);
    // Fins at the back.
    add(new THREE.BoxGeometry(0.04, 0.3, 0.35), trim, 0, 0.55, L * 0.38, 0.4);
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
    const root = new THREE.Group();
    const tilt = new THREE.Group();
    root.add(tilt);
    const plate = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.45, roughness: 0.5 });
    const trim = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.5, roughness: 0.55 });
    const thrust = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0xffffff, emissiveIntensity: 1.2 });
    const beacon = new THREE.MeshStandardMaterial({ color: 0x222222, emissive: 0xffffff, emissiveIntensity: 0.2 });
    const add = (parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.rotation.set(rx, ry, rz);
      m.castShadow = true;
      m.receiveShadow = true;
      parent.add(m);
      return m;
    };
    // Six wheels, three a side.
    const wheels: THREE.Object3D[] = [];
    for (const s of [-1, 1]) {
      for (const z of [-L * 0.34, 0, L * 0.34]) {
        const wl = new THREE.Group();
        wl.position.set(s * (W / 2 - 0.25), 0.55, z);
        tilt.add(wl);
        add(wl, new THREE.CylinderGeometry(0.55, 0.55, 0.42, 16), this.seat, 0, 0, 0, 0, 0, Math.PI / 2);
        add(wl, new THREE.BoxGeometry(0.44, 0.5, 0.12), this.dark, 0, 0, 0); // hub cross (shows the spin)
        wheels.push(wl);
      }
    }
    // Hull: a low belly, the main box, a sloped glacis at the nose, skirts over the wheels.
    add(tilt, new THREE.BoxGeometry(W - 0.9, 0.5, L * 0.9), this.dark, 0, 0.75, 0);
    add(tilt, new THREE.BoxGeometry(W - 0.1, 0.9, L * 0.62), plate, 0, 1.35, L * 0.12);
    add(tilt, new THREE.BoxGeometry(W - 0.1, 0.5, L * 0.36), plate, 0, 1.15, -L * 0.3, -0.42);
    for (const s of [-1, 1]) {
      add(tilt, new THREE.BoxGeometry(0.12, 0.42, L * 0.92), trim, s * (W / 2 - 0.02), 1.0, 0);
      add(tilt, new THREE.BoxGeometry(0.04, 0.1, L * 0.5), this.hazard, s * (W / 2 + 0.05), 1.25, L * 0.1);
      // Headlights and the vision slit.
      add(tilt, new THREE.BoxGeometry(0.28, 0.12, 0.05), this.lamp, s * 0.85, 1.0, -L * 0.48);
    }
    add(tilt, new THREE.BoxGeometry(W * 0.6, 0.1, 0.06), this.lamp, 0, 1.55, -L * 0.18);
    // Rear: the hatch (the spawn bay) and exhaust glow.
    add(tilt, new THREE.BoxGeometry(W * 0.5, 0.8, 0.06), trim, 0, 1.2, L * 0.43);
    for (const s of [-1, 1]) add(tilt, new THREE.CylinderGeometry(0.1, 0.08, 0.1, 10), thrust, s * 0.95, 1.55, L * 0.44, Math.PI / 2);
    // Beacon mast at the back corner.
    add(tilt, new THREE.CylinderGeometry(0.04, 0.04, 0.6, 6), this.dark, W * 0.35, 2.05, L * 0.36);
    add(tilt, new THREE.SphereGeometry(0.12, 10, 8), beacon, W * 0.35, 2.4, L * 0.36);
    // Stabiliser legs at the corners (drop when deployed).
    const legs: THREE.Object3D[] = [];
    for (const s of [-1, 1]) {
      for (const z of [-L * 0.45, L * 0.45]) {
        const leg = add(tilt, new THREE.BoxGeometry(0.22, 0.9, 0.22), this.hazard, s * (W / 2 - 0.1), 0.55, z);
        legs.push(leg);
      }
    }
    // Turret: a squat ring and housing at the gun seat, and a twin-barrel autocannon.
    const turret = new THREE.Group();
    turret.position.set(0, 1.8, g.seatBack);
    tilt.add(turret);
    add(turret, new THREE.CylinderGeometry(0.75, 0.85, 0.3, 16), this.dark, 0, 0, 0);
    add(turret, new THREE.BoxGeometry(1.2, 0.55, 1.3), trim, 0, 0.4, 0.1);
    const barrel = new THREE.Group();
    barrel.position.set(0, g.muzzleUp - 1.8 - 0.0, -0.4);
    turret.add(barrel);
    for (const s of [-1, 1]) add(barrel, new THREE.CylinderGeometry(0.07, 0.08, 1.7, 10), this.dark, s * 0.14, 0, -0.85, Math.PI / 2);
    add(barrel, new THREE.BoxGeometry(0.5, 0.3, 0.5), this.dark, 0, 0, 0);
    const view: BikeView = { root, tilt, plate, trim, thrust, team: -2, phase: Math.random() * 10, turret, barrel, legs, beacon, wheels, legT: v.deployed ? 1 : 0, recoil: 0 };
    this.paint(view, v.team);
    return view;
  }
}
