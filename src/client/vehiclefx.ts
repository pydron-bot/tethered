// Vehicle visuals (vehicles.ts): the Runner hover bike. Procedural three.js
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

/** How high the hull rides over the ground (visual: the sim body sits on it). */
export const HOVER = 0.32;

interface BikeView {
  root: THREE.Group;
  /** Pitch and roll (inside the yaw). */
  tilt: THREE.Group;
  plate: THREE.MeshStandardMaterial;
  trim: THREE.MeshStandardMaterial;
  thrust: THREE.MeshStandardMaterial;
  team: number;
  phase: number;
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
      const bob = Math.sin(time * 2.2 + view.phase) * 0.04 * (v.driver >= 0 ? 1 : 0.6);
      view.root.position.set(p.x, p.y + HOVER + bob, p.z);
      view.root.rotation.y = p.yaw;
      view.tilt.rotation.set(v.pitch, 0, v.roll, 'XYZ');
      const sp = Math.hypot(v.vel.x, v.vel.z);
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
      this.views.delete(id);
    }
  }

  private paint(view: BikeView, team: number): void {
    const c = TEAM_COLORS[team];
    view.plate.color.setHex(c ? c.plate : 0x8a8a86);
    view.trim.color.setHex(c ? c.trim : 0x4a4a48);
    view.thrust.emissive.setHex(c ? c.light : 0xffb060);
    view.team = team;
  }

  private build(v: Vehicle): BikeView {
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
}
