// Role visuals (roles.ts): Engineers' Sentry turrets and the Infiltrator's
// cloak. The renderer calls `update` once per drawn frame; one-off effects
// (pulse rings, Bulwark flashes, sentry tracers) are in render.ts `consume`.

import * as THREE from 'three';
import { SENTRY_HEAD, type Sentry, type World } from '../sim/world.ts';
import { TEAM_COLORS, type FrameModel } from './models.ts';

interface SentryView {
  root: THREE.Group;
  head: THREE.Group;
  light: THREE.MeshStandardMaterial;
  born: number;
}

export class RoleFx {
  private sentries = new Map<number, SentryView>();
  private alive = new Set<number>();
  private dark = new THREE.MeshStandardMaterial({ color: 0x2b2e33, metalness: 0.5, roughness: 0.55 });
  private hazard = new THREE.MeshStandardMaterial({ color: 0xd9a400, metalness: 0.3, roughness: 0.6 });
  private barrel = new THREE.MeshStandardMaterial({ color: 0x15171a, metalness: 0.7, roughness: 0.35 });
  private teamPlates = TEAM_COLORS.map((c) => new THREE.MeshStandardMaterial({ color: c.plate, metalness: 0.45, roughness: 0.5 }));
  // Shared sentry geometries (zero allocation / zero leak across deployments).
  private legGeo = new THREE.BoxGeometry(0.08, 0.75, 0.08);
  private postGeo = new THREE.CylinderGeometry(0.09, 0.12, SENTRY_HEAD - 0.2, 10);
  private bodyGeo = new THREE.BoxGeometry(0.46, 0.3, 0.5);
  private cheekGeo = new THREE.BoxGeometry(0.05, 0.22, 0.38);
  private barrelGeo = new THREE.CylinderGeometry(0.035, 0.04, 0.55, 8);
  private eyeGeo = new THREE.BoxGeometry(0.28, 0.06, 0.02);
  /** Cloak: predatory Fresnel grazing optical-camo shimmer (Render Lab) — nearly clear head-on, crisp refractive rim at silhouette edges. */
  private cloakMat = [0.30, 0.09].map((op, idx) => {
    const m = new THREE.MeshStandardMaterial({ color: 0x0a0e16, metalness: 1, roughness: idx === 0 ? 0.08 : 0.04, transparent: true, opacity: op, depthWrite: false, envMapIntensity: 2.2 });
    m.onBeforeCompile = (sh) => {
      sh.fragmentShader = sh.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
float clkNdv = clamp(dot(normalize(vNormal), normalize(vViewPosition)), 0.0, 1.0);
float clkFres = pow(1.0 - clkNdv, 3.0);
totalEmissiveRadiance += vec3(0.45, 0.78, 1.0) * clkFres * ${idx === 0 ? '0.85' : '0.45'};`,
      );
    };
    m.customProgramCacheKey = () => `tether-optical-cloak-${idx}`;
    return m;
  });
  private cloaked = new WeakMap<FrameModel, number>();

  constructor(private scene: THREE.Scene) {}

  /** New match: drop every turret. */
  clear(): void {
    for (const v of this.sentries.values()) {
      this.scene.remove(v.root);
      v.light.dispose();
    }
    this.sentries.clear();
  }

  /** `viewTeam`: the watching player's team (-1 spectating). */
  update(world: World, frames: (FrameModel | undefined)[], viewTeam: number, time: number, thermal = false): void {
    // Turrets: add new ones, drop dead ones, aim the heads.
    const alive = this.alive;
    alive.clear();
    for (const s of world.sentries) {
      alive.add(s.id);
      let v = this.sentries.get(s.id);
      if (!v) {
        v = this.build(s, world.time);
        this.sentries.set(s.id, v);
        this.scene.add(v.root);
      }
      v.head.rotation.set(s.pitch, s.yaw, 0, 'YXZ');
      // Unfolds over its first half second, then the light pulses (faster while tracking).
      const k = Math.min(1, (world.time - v.born) / 0.5);
      v.root.scale.set(1, 0.3 + 0.7 * k, 1);
      v.light.emissiveIntensity = s.target >= 0 ? 2.5 + Math.sin(time * 20) * 1.2 : 1.4 + Math.sin(time * 3) * 0.5;
    }
    for (const [id, v] of this.sentries) {
      if (alive.has(id)) continue;
      this.scene.remove(v.root);
      v.light.dispose();
      this.sentries.delete(id);
    }

    // Cloak: swap every mesh of a cloaked frame onto the glass skin (and back).
    for (const p of world.players) {
      const f = frames[p.id];
      if (!f) continue;
      const friend = viewTeam < 0 || viewTeam === p.team;
      const mode = p.alive && p.cloakT > 0 && !(thermal && !friend) ? (friend ? 1 : 2) : 0;
      if ((this.cloaked.get(f) ?? 0) === mode) continue;
      this.cloaked.set(f, mode);
      f.root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        if (mode === 0) {
          if (m.userData.uncloaked) {
            m.material = m.userData.uncloaked;
            m.castShadow = m.userData.castShadow;
            delete m.userData.uncloaked;
          }
        } else {
          if (!m.userData.uncloaked) {
            m.userData.uncloaked = m.material;
            m.userData.castShadow = m.castShadow;
          }
          m.material = this.cloakMat[mode - 1];
          m.castShadow = false;
        }
      });
    }
  }

  private build(s: Sentry, now: number): SentryView {
    const team = TEAM_COLORS[s.team] ?? TEAM_COLORS[0];
    const plate = this.teamPlates[s.team] ?? this.teamPlates[0];
    const root = new THREE.Group();
    root.position.set(s.pos.x, s.pos.y, s.pos.z);
    // Tripod legs and a post.
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      const leg = new THREE.Mesh(this.legGeo, this.dark);
      leg.position.set(Math.sin(a) * 0.32, 0.3, Math.cos(a) * 0.32);
      leg.rotation.set(Math.cos(a) * 0.5, 0, -Math.sin(a) * 0.5);
      root.add(leg);
    }
    const post = new THREE.Mesh(this.postGeo, this.dark);
    post.position.y = (SENTRY_HEAD - 0.2) / 2;
    root.add(post);
    // The head: an armoured box with hazard cheeks, twin barrels and a team light.
    const head = new THREE.Group();
    head.position.y = SENTRY_HEAD;
    head.rotation.order = 'YXZ';
    const body = new THREE.Mesh(this.bodyGeo, plate);
    head.add(body);
    for (const x of [-0.25, 0.25]) {
      const cheek = new THREE.Mesh(this.cheekGeo, this.hazard);
      cheek.position.x = x;
      head.add(cheek);
      const b = new THREE.Mesh(this.barrelGeo, this.barrel);
      b.rotation.x = Math.PI / 2;
      b.position.set(x * 0.35, -0.02, -0.45);
      head.add(b);
    }
    const light = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: team.light, emissiveIntensity: 2 });
    const eye = new THREE.Mesh(this.eyeGeo, light);
    eye.position.set(0, 0.06, -0.26);
    head.add(eye);
    root.add(head);
    root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.castShadow = true;
    });
    return { root, head, light, born: now };
  }
}
