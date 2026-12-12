// three.js view of a World. Reads sim state and per-tick events; never changes the sim.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { GameMap, MapBox } from '../sim/map.ts';
import { OBJECTIVES } from '../sim/assault.ts';
import { lerp } from '../sim/math.ts';
import { ADS, PISTOL, T, THROW, W, WEAPONS } from '../sim/weapons.ts';
import { ROLE_TUNING } from '../sim/roles.ts';
import { CROUCH_HEIGHT, HEIGHT } from '../sim/physics.ts';
import type { GameEvent, Player, World } from '../sim/world.ts';
import { dressMap } from '../kit/dress.ts';
import { art, artReady, loadArt, mapKit, materialsNamed, type ArtName } from './assets.ts';
import { animateFrame, animFire, animHit, animReset } from './frameanim.ts';
import { buildFrame, buildPickup, buildThrowable, buildViewWeapons, PICKUP_GLOW, TEAM_COLORS, type FrameModel, type ViewWeapon } from './models.ts';
import { concrete, container, grating, ground, hazard, softDot, steelPanels } from './textures.ts';
import { heightAt, terrainMax, type Terrain } from '../sim/terrain.ts';
import { Post, type Quality } from './post.ts';
import { HDR, Marks, Shockwaves, Sparks } from './fx.ts';
import { RoleFx } from './rolefx.ts';
import { HOVER, VehicleFx } from './vehiclefx.ts';
import { muzzleOf, tuningOf } from '../sim/vehicles.ts';
import { buildEnvironment, buildSky, fogColor, Skyline } from './sky.ts';

export interface ViewSpec {
  /** 'first': through a frame's eyes. 'chase': behind a frame. 'orbit': slow fly-around (menus). 'free': dev free camera at `pos`. */
  mode: 'first' | 'chase' | 'orbit' | 'free';
  id: number;
  yaw: number;
  pitch: number;
  pos?: { x: number; y: number; z: number };
}

interface Particle {
  sprite: THREE.Sprite;
  mat: THREE.SpriteMaterial;
  vel: THREE.Vector3;
  life: number;
  max: number;
  s0: number;
  s1: number;
  gravity: number;
  drag: number;
  alpha: number;
}

interface Beam {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  life: number;
  max: number;
}

interface Debris {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  spin: THREE.Vector3;
  life: number;
  floor: number;
  sx: number;
  sy: number;
  sz: number;
}

const tmpV = new THREE.Vector3();
const tmpP1 = new THREE.Vector3();
const tmpP2 = new THREE.Vector3();
const tmpUp = new THREE.Vector3(0, 1, 0);
const tmpZero = new THREE.Vector3();

/** Smoothstep on the sim's linear ADS blend. */
const easeAds = (t: number): number => t * t * (3 - 2 * t);

/** Current view magnification from aiming down sights (1 = hip). */
function adsZoom(p: Player): number {
  const z = (ADS as Record<string, unknown>)[WEAPONS[p.weapon].id] as { zoom?: number } | undefined;
  return lerp(1, z?.zoom ?? 1, easeAds(p.ads));
}

/**
 * View kick per shot: viewmodel recoil, camera pitch punch (rad) and random yaw
 * wobble. Presentation only (the sim aim and the crosshair stay true); it springs
 * back within a few hundredths of a second.
 */
function kickFor(weapon: number, alt: boolean): { vm: number; pitch: number; yaw: number } {
  switch (weapon) {
    case W.Carbine:
      return alt ? { vm: 0.8, pitch: 0.02, yaw: 0 } : { vm: 0.35, pitch: 0.006, yaw: 0.004 };
    case W.Scatter:
      return alt ? { vm: 1.2, pitch: 0.06, yaw: 0.008 } : { vm: 1, pitch: 0.045, yaw: 0.012 };
    case W.Hydra:
      return alt ? { vm: 1.2, pitch: 0.045, yaw: 0.006 } : { vm: 0.9, pitch: 0.03, yaw: 0.004 };
    case W.Pistol:
      return alt ? { vm: 0.55, pitch: 0.012, yaw: 0.02 } : { vm: 0.75, pitch: 0.018, yaw: 0.005 };
    case W.Smg:
      return alt ? { vm: 0.3, pitch: 0, yaw: 0 } : { vm: 0.25, pitch: 0.004, yaw: 0.006 };
    case W.Rail:
      return alt ? { vm: 1.5, pitch: 0.07, yaw: 0.006 } : { vm: 1.1, pitch: 0.045, yaw: 0.004 };
    case W.Mortar:
      return alt ? { vm: 0.7, pitch: 0.025, yaw: 0.004 } : { vm: 1, pitch: 0.035, yaw: 0.006 };
    default:
      return { vm: 0, pitch: alt ? -0.015 : 0, yaw: alt ? 0 : 0.012 };
  }
}
/** Image-based fill from the env map, and the hemisphere light that tops it up (they share the ambient budget). */
const ENV_INTENSITY = 0.6;
const HEMI_INTENSITY = 0.45;
/** Phones/tablets: go a bit easier on the GPU. */
const TOUCH = typeof matchMedia !== 'undefined' && !matchMedia('(pointer: fine)').matches;

export class Renderer {
  readonly gl: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private vmScene = new THREE.Scene();
  private vmCam: THREE.PerspectiveCamera;
  private world: World;
  private frames: FrameModel[] = [];
  /** Map meshes, dressing and pickups: rebuilt once when the GLB art arrives. */
  private levelObjs: THREE.Object3D[] = [];
  /** Lights that depend on the map (rebuilt when the map changes). */
  private lightObjs: THREE.Object3D[] = [];
  /** Attack/defend props that change with the match state (built with the level). */
  private objs: {
    gates: THREE.Mesh[];
    cores: { stage: number; mesh: THREE.Mesh; light: THREE.PointLight; c: THREE.Vector3 }[];
    screens: { stage: number; mesh: THREE.Mesh }[];
    ring: THREE.Mesh | null;
    /** Base systems (Assault.systems order): a status light per tube / turret, the turret's gun head. */
    systems: { light: THREE.MeshStandardMaterial; head: THREE.Group | null; c: THREE.Vector3 }[];
  } = { gates: [], cores: [], screens: [], ring: null, systems: [] };
  /** Team whose colours dress each end of an attack/defend map (rebuilt when sides swap). */
  private dressedFor = -1;
  /** Jump-pad glow materials (pulsed). */
  private padGlows: THREE.MeshStandardMaterial[] = [];
  private pickups: { item: THREE.Group; ring: THREE.Mesh; base: number }[] = [];
  private projMeshes = new Map<number, THREE.Object3D>();
  /** Planted Tripmines (laser = the wire's beam, or null in proximity mode). */
  private mineMeshes = new Map<number, { root: THREE.Object3D; light: THREE.MeshStandardMaterial | null; laser: THREE.Mesh | null }>();
  /** Haze clouds: a clump of soft sprites each. */
  private cloudMeshes = new Map<number, { group: THREE.Group; puffs: THREE.Sprite[] }>();
  /** First person: the grenade in hand while cooking (rebuilt when the kind changes). */
  private vmNade: { kind: number; root: THREE.Object3D; light: THREE.MeshStandardMaterial | null } | null = null;
  private particles: Particle[] = [];
  private freeParticles: Particle[] = [];
  private particleGroup = new THREE.Group();
  private beams: Beam[] = [];
  private debris: Debris[] = [];
  private flashLights: { light: THREE.PointLight; life: number; max: number; peak: number }[] = [];
  private dot = softDot();
  // Shared geometries & materials for dynamic FX (zero per-shot/per-kill GPU leaks).
  private unitBox = new THREE.BoxGeometry(1, 1, 1);
  private pickupRingGeo = new THREE.CylinderGeometry(0.65, 0.7, 0.08, 20);
  private debrisMats = [
    new THREE.MeshStandardMaterial({ color: TEAM_COLORS[0].plate, roughness: 0.5, metalness: 0.4 }),
    new THREE.MeshStandardMaterial({ color: TEAM_COLORS[1].plate, roughness: 0.5, metalness: 0.4 }),
    new THREE.MeshStandardMaterial({ color: 0x2c2e31, roughness: 0.5, metalness: 0.7 }),
  ];
  private rocketGeo = new THREE.CylinderGeometry(0.06, 0.06, 0.45, 8);
  private rocketMat = new THREE.MeshStandardMaterial({ color: 0x8a8d90, metalness: 0.7, roughness: 0.4 });
  private rocketGlowMat = new THREE.SpriteMaterial({ map: this.dot, color: 0xffb050, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
  private empGeo = new THREE.SphereGeometry(0.1, 10, 8);
  private empMat = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0x6fb8ff, emissiveIntensity: 2 });
  private empGlowMat = new THREE.SpriteMaterial({ map: this.dot, color: 0x6fb8ff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
  private mortarGeo = new THREE.IcosahedronGeometry(0.1, 0);
  private stickyGeo = new THREE.IcosahedronGeometry(0.12, 0);
  private mortarMat = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0x3aa0ff, emissiveIntensity: 2 });
  private stickyMat = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0x3aa0ff, emissiveIntensity: 1.2 });
  private mortarGlowMat = new THREE.SpriteMaterial({ map: this.dot, color: 0x3aa0ff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
  private liveProj = new Set<number>();
  private liveMines = new Set<number>();
  private liveClouds = new Set<number>();
  private viewWeapons: ViewWeapon[];
  private vmRoot = new THREE.Group();
  private muzzleFlash: THREE.Sprite;
  private muzzleT = 0;
  private recoil = 0;
  private kickPitch = 0;
  private kickYaw = 0;
  private swingT = 9;
  private swingAlt = false;
  private swingSide = 1;
  private bobPhase = 0;
  private shake = 0;
  private landDip = 0;
  private eyeH = HEIGHT - 0.2;
  private time = 0;
  private orbitA = 0;
  private chaseYaw = 0;
  private chasePitch = 0;
  private chaseInit = false;
  private chaseId = -1;
  private lastWeapon = -1;
  private spineBlink = 0;
  /** Killcam: zoom towards the killer while the link is severed (0..1). */
  private killZoom = 0;
  private post: Post | null = null;
  /** Motion blur strength 0 (off) … 1 (menu setting; needs Medium or High graphics). */
  private blur = 0;
  /** The last view (mode + who): a change is a camera cut for the motion blur. */
  private viewKey = '';
  private marks: Marks;
  private sparks: Sparks;
  private waves: Shockwaves;
  private roleFx: RoleFx;
  private vehicleFx: VehicleFx;
  /** The chase camera's distance behind a vehicle (eased in when a wall is close). */
  private rideCamD = 6;
  private skyline: Skyline | null = null;
  private envMap: THREE.Texture;
  private sunLight: THREE.DirectionalLight | null = null;
  private sunFollowOpen = false;
  private readonly sunDirOffset = new THREE.Vector3(-30, 45, -40);
  private size = { w: 1280, h: 720 };
  fov = 75;
  /** Look-speed scale for the current ADS zoom (1 at the hip; main.ts hands it to the input). */
  aimScale = 1;

  constructor(canvas: HTMLCanvasElement, world: World) {
    this.world = world;
    this.gl = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.gl.setPixelRatio(Math.min(window.devicePixelRatio, TOUCH ? 1.5 : 2));
    this.gl.shadowMap.enabled = true;
    this.gl.shadowMap.type = THREE.PCFSoftShadowMap;
    this.gl.toneMapping = THREE.AgXToneMapping;
    this.gl.toneMappingExposure = 1.05;
    this.gl.autoClear = false;
    this.camera = new THREE.PerspectiveCamera(this.fov, 16 / 9, 0.05, 900);
    this.camera.rotation.order = 'YXZ';
    this.vmCam = new THREE.PerspectiveCamera(55, 16 / 9, 0.01, 10);

    // Reflections and soft fill from the night sky + the works' floodlights.
    this.envMap = buildEnvironment(this.gl);
    this.scene.environment = this.envMap;
    this.scene.environmentIntensity = ENV_INTENSITY;
    this.vmScene.environment = this.envMap;
    this.vmScene.environmentIntensity = 0.9;
    buildSky(this.scene);
    this.fitFog();
    this.buildLights();
    this.buildLevel();
    for (const p of world.players) this.addFrame(p);

    this.viewWeapons = [];
    this.buildViewmodels();
    this.vmRoot.scale.setScalar(0.55);
    this.vmScene.add(this.vmRoot);
    this.vmScene.add(new THREE.HemisphereLight(0xc8d4ff, 0x40352a, 0.9));
    const vmSun = new THREE.DirectionalLight(0xffe2c0, 2.2);
    vmSun.position.set(-1, 2, 1);
    this.vmScene.add(vmSun);
    this.muzzleFlash = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: this.dot, color: new THREE.Color(0xffd27a).multiplyScalar(HDR), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }),
    );
    this.muzzleFlash.scale.setScalar(0.25);
    this.muzzleFlash.visible = false;
    this.vmScene.add(this.muzzleFlash);

    this.marks = new Marks(this.scene, this.dot, TOUCH);
    this.sparks = new Sparks(this.scene, TOUCH ? 200 : 500);
    this.waves = new Shockwaves(this.scene);
    this.roleFx = new RoleFx(this.scene);
    this.vehicleFx = new VehicleFx(this.scene);
    this.scene.add(this.particleGroup);
    // Keep 2 pooled blast/muzzle flash lights (every PointLight in the scene adds a forward PBR loop).
    for (let i = 0; i < 2; i++) {
      const light = new THREE.PointLight(0xffa040, 0, 18, 1.5);
      this.scene.add(light);
      this.flashLights.push({ light, life: 0, max: 1, peak: 0 });
    }
    // The GLB art streams in after the first frames: swap it in when it lands.
    if (!artReady()) void loadArt().then(() => this.refreshArt());
  }

  /** Rebuild everything that has GLB art (the level, frames, viewmodels). */
  private refreshArt(): void {
    if (this.gl.getContext().isContextLost()) return; // a renderer that was thrown away (map designer preview)
    this.buildLevel();
    for (const f of this.frames) if (f) this.scene.remove(f.root);
    this.frames = [];
    for (const p of this.world.players) this.addFrame(p);
    this.buildViewmodels();
  }

  private buildViewmodels(): void {
    for (const vw of this.viewWeapons) this.vmRoot.remove(vw.group);
    this.viewWeapons = buildViewWeapons();
    for (const vw of this.viewWeapons) {
      vw.group.visible = false;
      this.vmRoot.add(vw.group);
    }
    this.lastWeapon = -1;
  }

  private addLevel(o: THREE.Object3D): void {
    this.scene.add(o);
    this.levelObjs.push(o);
  }

  /** The map's meshes, decor and pickups (replacing any built before). */
  private buildLevel(): void {
    for (const o of this.levelObjs) {
      this.scene.remove(o);
      // Free what this renderer made; GLB geometry and textures are shared, so leave those.
      o.traverse((c) => {
        const m = c as THREE.Mesh;
        if (!m.isMesh || m.userData.art) return;
        if (!m.userData.sharedGeo) m.geometry.dispose();
        if (m.userData.sharedMaterial) return;
        for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
          if (!m.userData.sharedTexture) (mat as THREE.MeshStandardMaterial).map?.dispose();
          mat.dispose();
        }
      });
    }
    this.levelObjs = [];
    this.pickups = [];
    this.padGlows = [];
    this.buildMap();
    this.buildDressing();
    this.buildPickups();
    this.buildObjectives();
    this.dressedFor = this.world.assault?.attackers ?? -1;
  }

  /**
   * Attack/defend: shield gates (translucent, in the defenders' colour), the
   * generator's glowing core, the console's screen and its hack zone ring.
   * State-driven: updateObjectives() shows / colours them every frame.
   */
  private buildObjectives(): void {
    this.objs = { gates: [], cores: [], screens: [], ring: null, systems: [] };
    const a = this.world.assault;
    if (!a) return;
    for (const g of a.gates) {
      const m = new THREE.Mesh(
        new THREE.BoxGeometry(g.max.x - g.min.x + 0.02, g.max.y - g.min.y, g.max.z - g.min.z + 0.02),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.25, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
      );
      m.position.set((g.min.x + g.max.x) / 2, (g.min.y + g.max.y) / 2, (g.min.z + g.max.z) / 2);
      this.objs.gates.push(m);
      this.addLevel(m);
    }
    a.def.stages.forEach((st, stage) => {
      const b = st.objective.box;
      const c = new THREE.Vector3((b.min.x + b.max.x) / 2, b.max.y, (b.min.z + b.max.z) / 2);
      if (st.objective.kind === 'generator') {
        const r = Math.min(b.max.x - b.min.x, b.max.z - b.min.z) * 0.32;
        const core = new THREE.Mesh(
          new THREE.CylinderGeometry(r, r, 1.6, 20),
          new THREE.MeshStandardMaterial({ color: 0x101418, emissive: 0x3fe0ff, emissiveIntensity: 1.3, metalness: 0.3, roughness: 0.4 }),
        );
        core.position.set(c.x, c.y + 0.8, c.z);
        const light = new THREE.PointLight(0x3fe0ff, 14, 14, 1.8);
        light.position.set(c.x, c.y + 1.0, c.z);
        this.addLevel(core);
        this.addLevel(light);
        this.objs.cores.push({ stage, mesh: core, light, c: new THREE.Vector3(c.x, c.y + 0.8, c.z) });
      } else {
        const screen = new THREE.Mesh(
          new THREE.BoxGeometry(b.max.x - b.min.x + 0.04, 0.7, (b.max.z - b.min.z) * 0.8),
          new THREE.MeshStandardMaterial({ color: 0x101418, emissive: 0xffb347, emissiveIntensity: 1.5 }),
        );
        screen.position.set(c.x, c.y + 0.35, c.z);
        this.addLevel(screen);
        this.objs.screens.push({ stage, mesh: screen });
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(OBJECTIVES.hackRadius - 0.12, OBJECTIVES.hackRadius, 48),
          new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
        );
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(st.objective.pos.x, st.objective.pos.y + 0.04, st.objective.pos.z);
        this.objs.ring = ring;
        this.addLevel(ring);
      }
    });
    // Base systems: spawn tubes get a glowing band and cap, turrets a gun head that tracks its target, relays coils and a crown.
    const dark = new THREE.MeshStandardMaterial({ color: 0x2b2e33, metalness: 0.5, roughness: 0.55 });
    const barrel = new THREE.MeshStandardMaterial({ color: 0x15171a, metalness: 0.7, roughness: 0.35 });
    for (const sys of a.systems) {
      const b = sys.box;
      const w = b.max.x - b.min.x;
      const d = b.max.z - b.min.z;
      const c = new THREE.Vector3((b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, (b.min.z + b.max.z) / 2);
      const light = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0x3fe0ff, emissiveIntensity: 1.5 });
      if (sys.kind === 'tube') {
        const band = new THREE.Mesh(new THREE.BoxGeometry(w + 0.06, 0.22, d + 0.06), light);
        band.position.set(c.x, b.min.y + 1.2, c.z);
        const cap = new THREE.Mesh(new THREE.CylinderGeometry(Math.min(w, d) * 0.3, Math.min(w, d) * 0.36, 0.25, 16), light);
        cap.position.set(c.x, b.max.y + 0.12, c.z);
        band.userData.noAO = cap.userData.noAO = true;
        this.addLevel(band);
        this.addLevel(cap);
        this.objs.systems.push({ light, head: null, c });
      } else if (sys.kind === 'relay') {
        // A power relay: glowing coil strips down its faces, an insulator stack and a lit crown on top.
        const parts: THREE.Mesh[] = [];
        for (const [dx, dz, sw, sd] of [
          [0, d / 2 + 0.03, 0.18, 0.06],
          [0, -d / 2 - 0.03, 0.18, 0.06],
          [w / 2 + 0.03, 0, 0.06, 0.18],
          [-w / 2 - 0.03, 0, 0.06, 0.18],
        ]) {
          for (const off of [-0.5, 0.5]) {
            const strip = new THREE.Mesh(new THREE.BoxGeometry(sw, (b.max.y - b.min.y) * 0.7, sd), light);
            strip.position.set(c.x + dx + (dz !== 0 ? off * w * 0.5 : 0), b.min.y + (b.max.y - b.min.y) * 0.45, c.z + dz + (dx !== 0 ? off * d * 0.5 : 0));
            parts.push(strip);
          }
        }
        for (let k = 0; k < 3; k++) {
          const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.32 - k * 0.05, 0.36 - k * 0.05, 0.16, 14), dark);
          disc.position.set(c.x, b.max.y + 0.1 + k * 0.24, c.z);
          disc.castShadow = true;
          parts.push(disc);
        }
        const crown = new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.06, 8, 20), light);
        crown.rotation.x = Math.PI / 2;
        crown.position.set(c.x, b.max.y + 0.82, c.z);
        parts.push(crown);
        for (const m of parts) {
          if (m.material === light) m.userData.noAO = true;
          this.addLevel(m);
        }
        this.objs.systems.push({ light, head: null, c: new THREE.Vector3(c.x, b.max.y + 0.8, c.z) });
      } else {
        const head = new THREE.Group();
        head.position.set(sys.head.x, sys.head.y, sys.head.z);
        head.rotation.order = 'YXZ';
        const plate = new THREE.MeshStandardMaterial({ color: TEAM_COLORS[a.defenders].plate, metalness: 0.45, roughness: 0.5 });
        const body = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.42, 0.8), plate);
        head.add(body);
        const yoke = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.3, 10), dark);
        yoke.position.y = -0.3;
        head.add(yoke);
        for (const x of [-0.18, 0.18]) {
          const br = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 0.9, 8), barrel);
          br.rotation.x = Math.PI / 2;
          br.position.set(x, -0.03, -0.75);
          head.add(br);
        }
        const eye = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.08, 0.02), light);
        eye.position.set(0, 0.08, -0.41);
        head.add(eye);
        const back = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.06, 0.02), light);
        back.position.set(0, 0.08, 0.41);
        head.add(back);
        head.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) o.castShadow = true;
        });
        this.addLevel(head);
        this.objs.systems.push({ light, head, c });
      }
    }
  }

  /** Per frame: gates up or down, the generator's health, the console's hack state. */
  private updateObjectives(): void {
    const a = this.world.assault;
    if (!a) return;
    if (this.dressedFor !== a.attackers) this.buildLevel();
    const def = TEAM_COLORS[a.defenders].light;
    const att = TEAM_COLORS[a.attackers].light;
    a.gates.forEach((g, i) => {
      const m = this.objs.gates[i];
      if (!m) return;
      m.visible = g.closed;
      const mat = m.material as THREE.MeshBasicMaterial;
      mat.color.setHex(def);
      mat.opacity = 0.18 + Math.sin(this.time * 3 + i) * 0.05 + (Math.random() < 0.02 ? 0.15 : 0);
    });
    for (const k of this.objs.cores) {
      const mat = k.mesh.material as THREE.MeshStandardMaterial;
      // The generator powering the base now: the objective, or a fallen one being rebuilt (dark until power's back).
      const power = k.stage === a.powerStage && a.phase !== 'intermission';
      const live = power && (k.stage === a.stage || a.powerOn);
      const dead = k.stage < a.stage && !live;
      const hp = live ? a.genHealth / Math.max(1, a.genMax) : dead ? 0 : 1;
      const hit = live && this.world.time - a.genHitT < 0.15;
      mat.emissive.setHex(hit ? 0xffffff : hp < 0.35 ? 0xff5030 : 0x3fe0ff);
      mat.emissiveIntensity = dead ? 0 : (0.6 + hp * 1.8) * (hp < 0.35 ? 0.7 + Math.sin(this.time * 12) * 0.3 : 1);
      k.light.intensity = dead ? 0 : 4 + hp * 14;
      k.mesh.rotation.y += 0.02 * hp;
      // A dead generator smoulders.
      if (dead && Math.random() < 0.15) this.smoke(k.c, 1, 0.6, 2.2, 0x2a2a2a);
    }
    for (const sc of this.objs.screens) {
      const mat = sc.mesh.material as THREE.MeshStandardMaterial;
      const live = sc.stage === a.stage && a.phase !== 'intermission';
      const done = sc.stage < a.stage;
      mat.emissive.setHex(done ? att : live && a.hackers > 0 ? (a.contesters > 0 ? 0xffffff : att) : 0xffb347);
      mat.emissiveIntensity = done ? 1.2 : live && a.hackers > 0 ? 1.2 + Math.sin(this.time * 10) * 0.6 : 1.3;
    }
    // Base systems: lit in the defenders' colour while working; dim without power or out of their stage; dark and smoking when shot out.
    a.systems.forEach((sys, i) => {
      const v = this.objs.systems[i];
      if (!v) return;
      const active = a.systemActive(sys);
      const hit = this.world.time - sys.hitT < 0.15;
      v.light.emissive.setHex(hit ? 0xffffff : sys.down ? 0x401008 : def);
      v.light.emissiveIntensity = sys.down ? 0.3 : active ? (sys.kind === 'turret' && sys.target >= 0 ? 2.6 + Math.sin(this.time * 20) * 1.2 : 1.6 + Math.sin(this.time * 3 + i) * 0.4) : 0.12;
      if (v.head) {
        // A dead turret slumps; an idle one rests facing out.
        v.head.rotation.set(sys.down ? -0.5 : sys.pitch, sys.yaw, sys.down ? 0.3 : 0);
      }
      if (sys.down && Math.random() < 0.08) this.smoke(v.head ? v.head.position : v.c, 1, 0.5, 1.8, 0x2a2a2a);
    });
    const ring = this.objs.ring;
    if (ring) {
      const live = a.objective.kind === 'console' && a.phase === 'play' && a.stage < a.def.stages.length;
      ring.visible = live;
      const mat = ring.material as THREE.MeshBasicMaterial;
      const contested = a.hackers > 0 && a.contesters > 0;
      mat.color.setHex(contested ? (Math.sin(this.time * 14) > 0 ? 0xffffff : att) : a.hackers > 0 ? att : a.contesters > 0 ? def : 0xd9d4c8);
      mat.opacity = 0.35 + a.hack * 0.5;
    }
  }

  /** A GLB prop (null if not loaded), flagged so buildLevel doesn't dispose its shared data. */
  private prop(name: ArtName, ownMaterials = false): THREE.Object3D | null {
    const m = art(name, ownMaterials);
    m?.traverse((c) => (c.userData.art = true));
    return m;
  }

  /** Height of the first surface below (x, y, z), or null. */
  private groundBelow(x: number, y: number, z: number): number | null {
    const hit = this.world.col.ray({ x, y, z }, { x: 0, y: -1, z: 0 }, 60);
    return hit ? y - hit.t : null;
  }

  /** Open, flat ground of at least `w` × `d` with `h` of headroom at (x, z), searched from y downward. */
  private clearSpot(x: number, y: number, z: number, w: number, d: number, h: number): number | null {
    const g = this.groundBelow(x, y, z);
    if (g === null) return null;
    for (const [dx, dz] of [
      [-w / 2, -d / 2],
      [w / 2, -d / 2],
      [-w / 2, d / 2],
      [w / 2, d / 2],
    ]) {
      const gg = this.groundBelow(x + dx, y, z + dz);
      if (gg === null || Math.abs(gg - g) > 0.05) return null;
    }
    const up = this.world.col.ray({ x, y: g + 0.05, z }, { x: 0, y: 1, z: 0 }, h);
    return up ? null : g;
  }

  /**
   * Non-colliding set dressing from the GLB art: jump pads, a tether pod on
   * every spawn, base banners / company signs and floodlights along the back
   * walls, ore carts for the hauler blocks. Placed only where it can't
   * mislead (open flat ground, or exactly over a collision box).
   */
  private buildDressing(): void {
    const map = this.world.map;
    // Props that never move are merged into one mesh per material at the end (draw calls).
    const still = new THREE.Group();
    for (const pd of map.pads) {
      const cx = (pd.zone.min.x + pd.zone.max.x) / 2;
      const cz = (pd.zone.min.z + pd.zone.max.z) / 2;
      const y = pd.zone.min.y + 0.1;
      const model = this.prop('prop_jump_pad', true);
      if (model) {
        model.position.set(cx, y, cz);
        model.traverse((c) => (c.castShadow = false));
        this.padGlows.push(...materialsNamed(model, 'glow'));
        this.addLevel(model);
      } else {
        const ring = new THREE.Mesh(
          new THREE.CylinderGeometry(1.1, 1.2, 0.12, 24),
          new THREE.MeshStandardMaterial({ color: 0x222428, emissive: 0x3fe0ff, emissiveIntensity: 0.5, metalness: 0.6, roughness: 0.4 }),
        );
        ring.position.set(cx, y - 0.04, cz);
        ring.receiveShadow = true;
        this.addLevel(ring);
      }
      const glow = new THREE.Mesh(
        new THREE.CylinderGeometry(0.9, 0.9, 2.5, 24, 1, true),
        new THREE.MeshBasicMaterial({ color: 0x3fe0ff, transparent: true, opacity: 0.12, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
      );
      glow.position.set(cx, y + 1.25, cz);
      this.addLevel(glow);
    }

    // Tether pods: frames re-tether inside them.
    map.spawns.forEach((list, team) => {
      for (const sp of list) {
        const pod = this.prop(this.endTeam(team) === 0 ? 'prop_tether_pod_union' : 'prop_tether_pod_company');
        if (!pod) return;
        pod.position.set(sp.pos.x, sp.pos.y, sp.pos.z);
        pod.rotation.y = sp.yaw;
        still.add(pod);
      }
    });

    // Back walls: faction banners / signs either side of the big wall sign, floodlights further out.
    const mb = mapBounds(map);
    const top = mb.top - 0.3;
    for (const end of map.terrain ? [] : [0, 1]) {
      const team = this.endTeam(end);
      const inward = end === 0 ? 1 : -1;
      const wallX = end === 0 ? mb.minX : mb.maxX;
      const yaw = -inward * (Math.PI / 2); // model -z faces into the base
      const place = (name: ArtName, depth: number, width: number, height: number, zs: number[], max: number) => {
        let n = 0;
        for (const z of zs) {
          if (n >= max) break;
          const x = wallX + inward * (depth / 2 + 0.15);
          const g = this.clearSpot(x, top, z, depth, width, height);
          if (g === null) continue;
          const m = this.prop(name);
          if (!m) return;
          m.position.set(x, g, z);
          m.rotation.y = yaw;
          still.add(m);
          n++;
        }
      };
      const side = (from: number, to: number) => {
        const out: number[] = [];
        for (let d = from; d <= to; d += 1) out.push(d, -d);
        return out;
      };
      place(team === 0 ? 'prop_banner_union' : 'prop_sign_company', 0.4, 3.8, 3.6, side(9.5, 20), 2);
      place('prop_floodlight', 0.8, 1.4, 5.2, side(14, 30), 2);
    }

    // Ore haulers: rail cars fitted exactly over their collision boxes.
    for (const b of map.boxes) {
      if (b.kind !== 'hauler') continue;
      const alongX = b.max.x - b.min.x >= b.max.z - b.min.z;
      const len = alongX ? b.max.x - b.min.x : b.max.z - b.min.z;
      const n = Math.max(1, Math.round(len / 4.6));
      for (let i = 0; i < n; i++) {
        const m = this.prop('prop_ore_cart');
        if (!m) break;
        const a = (len * i) / n;
        const c = (len * (i + 1)) / n;
        const min = alongX ? { x: b.min.x + a, y: b.min.y, z: b.min.z } : { x: b.min.x, y: b.min.y, z: b.min.z + a };
        const max = alongX ? { x: b.min.x + c, y: b.max.y, z: b.max.z } : { x: b.max.x, y: b.max.y, z: b.min.z + c };
        still.add(fitInto(m, min, max, alongX ? Math.PI / 2 : 0));
      }
    }
    for (const m of mergeByMaterial(still)) this.addLevel(m);
  }

  /** Point at a new World (new match) without rebuilding the static scene. */
  setWorld(world: World): void {
    for (const f of this.frames) this.scene.remove(f.root);
    this.frames = [];
    for (const m of this.projMeshes.values()) this.scene.remove(m);
    this.projMeshes.clear();
    for (const d of this.debris) this.scene.remove(d.mesh);
    this.debris = [];
    this.marks.clear();
    this.roleFx.clear();
    this.vehicleFx.clear();
    const mapChanged = world.map !== this.world.map;
    this.world = world;
    if (mapChanged) {
      // Another map: its own lights, fog depth and level.
      for (const o of this.lightObjs) this.scene.remove(o);
      this.lightObjs = [];
      this.buildLights();
      this.fitFog();
      this.buildLevel();
    } else if (world.assault && this.dressedFor !== world.assault.attackers) this.buildLevel();
    for (const p of world.players) this.addFrame(p);
  }

  /**
   * Which team dresses each end of the map: Local 9 at -x, Cassius Ore at +x; on
   * an attack/defend map the attackers at -x and the defenders (who own the base) at +x.
   */
  private endTeam(end: number): number {
    const a = this.world.assault;
    return a ? (end === 0 ? a.attackers : a.defenders) : end;
  }

  /** WebGL is running on a software rasteriser (SwiftShader, llvmpipe): no GPU. */
  get software(): boolean {
    const ctx = this.gl.getContext();
    const ext = ctx.getExtension('WEBGL_debug_renderer_info');
    const name = String(ext ? ctx.getParameter(ext.UNMASKED_RENDERER_WEBGL) : ctx.getParameter(ctx.RENDERER));
    return /swiftshader|llvmpipe|software/i.test(name);
  }

  /** Graphics quality (post-processing pipeline); 'low' draws straight to the screen. */
  setQuality(q: Quality): void {
    if (this.post?.quality === q) return;
    this.post?.dispose();
    // Low quality disables shadows and caps DPR at 1 for genuinely fast rendering on weak GPUs.
    const wantPr = q === 'low' ? 1 : Math.min(window.devicePixelRatio, TOUCH ? 1.5 : 2);
    if (this.gl.getPixelRatio() !== wantPr) {
      this.gl.setPixelRatio(wantPr);
      this.gl.setSize(this.size.w, this.size.h, false);
    }
    this.gl.shadowMap.enabled = q !== 'low';
    this.post = new Post(this.gl, this.scene, this.camera, this.vmScene, this.vmCam, q);
    this.post.motionBlur = this.blur;
    this.post.movers = () => this.movers();
  }

  /** Motion blur strength, 0 (off) … 1. */
  setMotionBlur(s: number): void {
    this.blur = Math.max(0, Math.min(1, s));
    if (this.post) this.post.motionBlur = this.blur;
  }

  /** What moves by itself (frames, bikes, projectiles): the motion blur tracks each one's own motion. */
  private *movers(): Iterable<THREE.Object3D> {
    for (const f of this.frames) if (f) yield f.root;
    yield* this.vehicleFx.roots();
    yield* this.projMeshes.values();
  }

  resize(w: number, h: number): void {
    this.size = { w, h };
    this.gl.setSize(w, h, false);
    this.post?.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.vmCam.aspect = w / h;
    this.vmCam.updateProjectionMatrix();
  }

  // ------------------------------------------------------------- static scene

  /** Fog depth and the refinery skyline, sized to the map. */
  private fitFog(): void {
    const mb = mapBounds(this.world.map);
    const diag = Math.hypot(mb.maxX - mb.minX, mb.maxZ - mb.minZ);
    this.scene.fog = new THREE.Fog(fogColor(), 55, Math.max(190, diag * 1.4));
    if (this.skyline) {
      this.scene.remove(this.skyline.group);
      this.skyline.dispose();
    }
    this.skyline = new Skyline(this.dot, diag / 2 + 45, TOUCH);
    this.scene.add(this.skyline.group);
  }

  private addLight(...o: THREE.Object3D[]): void {
    this.scene.add(...o);
    this.lightObjs.push(...o);
  }

  private buildLights(): void {
    this.addLight(new THREE.HemisphereLight(0x8c9cc8, 0x3a3027, HEMI_INTENSITY));
    // Light from the gas giant's direction, warm.
    const sun = new THREE.DirectionalLight(0xffdcb4, 2.4);
    const mb = mapBounds(this.world.map);
    const cx = (mb.minX + mb.maxX) / 2;
    const cz = (mb.minZ + mb.maxZ) / 2;
    const mapSpan = Math.max(mb.maxX - mb.minX, mb.maxZ - mb.minZ);
    sun.position.set(cx - 30, 45, cz - 40);
    sun.target.position.set(cx, 0, cz);
    sun.castShadow = true;
    sun.shadow.mapSize.set(TOUCH ? 1024 : 2048, TOUCH ? 1024 : 2048);
    // On open valleys (> 110 m like Tailings Basin), use a camera-following texel-snapped shadow frustum (~5 cm/texel)
    // instead of stretching one map over 380 m (~18 cm/texel). Tight arenas stay fitted around the whole map.
    this.sunLight = sun;
    this.sunFollowOpen = mapSpan > 110;
    const c = sun.shadow.camera;
    if (this.sunFollowOpen) {
      const half = 56;
      c.left = -half;
      c.right = half;
      c.bottom = -half;
      c.top = half;
      c.near = 5;
      c.far = 210;
      c.updateProjectionMatrix();
    } else {
      c.position.copy(sun.position);
      c.lookAt(sun.target.position);
      c.updateMatrixWorld();
      const lo = new THREE.Vector3(Infinity, Infinity, Infinity);
      const hi = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
      for (const x of [mb.minX, mb.maxX])
        for (const y of [mb.bottom, mb.top])
          for (const z of [mb.minZ, mb.maxZ]) {
            tmpV.set(x, y, z).applyMatrix4(c.matrixWorldInverse);
            lo.min(tmpV);
            hi.max(tmpV);
          }
      c.left = lo.x - 1;
      c.right = hi.x + 1;
      c.bottom = lo.y - 1;
      c.top = hi.y + 1;
      c.near = Math.max(0.5, -hi.z - 5);
      c.far = -lo.z + 5;
      c.updateProjectionMatrix();
    }
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.03;
    this.addLight(sun, sun.target);
    // Base lights in team colours (recoloured with the level: see buildMap).
    for (const end of [0, 1]) {
      const x = end === 0 ? mb.minX + 5 : mb.maxX - 5;
      const l = new THREE.PointLight(TEAM_COLORS[end].light, 32, 40, 1.6);
      l.position.set(x, 7, 0);
      l.userData.end = end;
      this.addLight(l);
    }
    // Sodium work lights.
    for (const p of this.world.map.lamps) {
      const l = new THREE.PointLight(0xffb060, 35, 26, 1.6);
      l.position.set(p.x, p.y, p.z);
      this.addLight(l);
    }
  }

  private buildMap(): void {
    const carts = artReady() && art('prop_ore_cart') !== null;
    // With the map kit loaded, every box is skinned by dressMap (baked surfaces +
    // edge trims, docs/ASSETS.md) and the grey-box procedural textures are skipped entirely.
    const kit = mapKit();
    if (kit) {
      const dressed = dressMap(this.world.map, kit, { skip: (b) => (b.kind === 'hauler' && carts) || isTerrainEdge(this.world.map, b), teamOf: (t) => this.endTeam(t) });
      dressed.traverse((c) => {
        // Trim geometry and every kit texture are shared: don't let buildLevel dispose them.
        if ((c as THREE.InstancedMesh).isInstancedMesh) c.userData.art = true;
        else c.userData.sharedMaterial = true;
      });
      this.addLevel(dressed);
    } else {
      const concTex = concrete();
      const conc = new THREE.MeshStandardMaterial({ map: concTex, roughness: 0.92, metalness: 0.05 });
      const wallMat = new THREE.MeshStandardMaterial({ map: steelPanels('#4a4e54', 3), roughness: 0.7, metalness: 0.55 });
      const towerMat = new THREE.MeshStandardMaterial({ map: steelPanels('#5a5650', 4), roughness: 0.7, metalness: 0.5 });
      const teamSteel = [
        new THREE.MeshStandardMaterial({ map: steelPanels('#2c4670', 5), roughness: 0.65, metalness: 0.5 }),
        new THREE.MeshStandardMaterial({ map: steelPanels('#9c9a94', 6), roughness: 0.65, metalness: 0.45 }),
      ];
      const haz = new THREE.MeshStandardMaterial({ map: hazard(), roughness: 0.7, metalness: 0.2 });
      const grate = new THREE.MeshStandardMaterial({ map: grating(), roughness: 0.6, metalness: 0.7 });
      const crates = ['#9c4a24', '#2f6b6b', '#a8861e', '#5b6b2a'].map(
        (c, i) => new THREE.MeshStandardMaterial({ map: container(c, 9 + i), roughness: 0.75, metalness: 0.35 }),
      );
      const pillarMat = new THREE.MeshStandardMaterial({ map: steelPanels('#3a3d42', 8), roughness: 0.6, metalness: 0.7 });
      const haulerMat = new THREE.MeshStandardMaterial({ map: steelPanels('#7a4e26', 12), roughness: 0.8, metalness: 0.4 });
      const oreMat = new THREE.MeshStandardMaterial({ map: concTex, color: 0x5a4c40, roughness: 1, metalness: 0 });
      const tankMat = new THREE.MeshStandardMaterial({ map: steelPanels('#6c7074', 13), roughness: 0.55, metalness: 0.65 });
      const rockMat = new THREE.MeshStandardMaterial({ map: concTex, color: 0x7a6656, roughness: 1, metalness: 0 });
      let crateI = 0;
      // Static boxes are merged into one mesh per material (a few draw calls instead of hundreds).
      const buckets = new Map<string, { mat: THREE.Material; cast: boolean; parts: THREE.BufferGeometry[] }>();

      for (const b of this.world.map.boxes) {
        if (b.kind === 'hauler' && carts) continue; // drawn as ore carts (buildDressing)
        if (b.kind === 'slag') continue; // drawn as a glowing pool below
        if (isTerrainEdge(this.world.map, b)) continue; // the terrain skirt is the visible boundary
        let mats: THREE.Material | THREE.Material[];
        const side = (top: THREE.Material, sides: THREE.Material, bottom = sides) => [sides, sides, top, bottom, sides, sides];
        const team = b.team >= 0 ? teamSteel[b.team] : towerMat;
        switch (b.kind) {
          case 'floor':
            mats = conc;
            break;
          case 'wall':
            mats = wallMat;
            break;
          case 'deck':
            mats = side(grate, team);
            break;
          case 'step':
            mats = side(grate, team);
            break;
          case 'tower':
            mats = side(conc, towerMat);
            break;
          case 'catwalk':
            mats = side(grate, haz, team);
            break;
          case 'crate':
            mats = crates[crateI++ % crates.length];
            break;
          case 'pillar':
            mats = pillarMat;
            break;
          case 'cover':
            mats = side(haz, conc);
            break;
          case 'hauler':
            mats = side(oreMat, haulerMat);
            break;
          case 'tank':
            mats = side(towerMat, tankMat);
            break;
          case 'roof':
            mats = side(towerMat, wallMat);
            break;
          case 'door':
            mats = haz;
            break;
          case 'rock':
            mats = rockMat;
            break;
          case 'generator':
          case 'console':
          case 'tube':
          case 'turret':
          case 'relay':
            // Drawn as live objective props (buildObjectives); the collision box stays plain underneath.
            mats = side(haz, pillarMat);
            break;
        }
        const cast = b.kind !== 'floor' && b.kind !== 'wall';
        const raw = boxGeometry(b);
        const geo = raw.toNonIndexed();
        raw.dispose();
        for (const g of geo.groups) {
          const mat = Array.isArray(mats) ? mats[g.materialIndex ?? 0] : mats;
          const k = `${mat.uuid}:${cast}`;
          let bucket = buckets.get(k);
          if (!bucket) buckets.set(k, (bucket = { mat, cast, parts: [] }));
          bucket.parts.push(sliceGeometry(geo, g.start, g.count));
        }
        geo.dispose();
      }
      for (const bk of buckets.values()) {
        const mesh = new THREE.Mesh(mergeParts(bk.parts), bk.mat);
        for (const p of bk.parts) p.dispose();
        mesh.castShadow = bk.cast;
        mesh.receiveShadow = true;
        mesh.userData.sharedTexture = true;
        this.addLevel(mesh);
      }
      // Dispose any unused grey-box materials created above that didn't enter a bucket.
      const usedMats = new Set([...buckets.values()].map((b) => b.mat));
      for (const m of [conc, wallMat, towerMat, ...teamSteel, haz, grate, ...crates, pillarMat, haulerMat, oreMat, tankMat, rockMat]) {
        if (!usedMats.has(m)) m.dispose();
      }
    }

    if (this.world.map.terrain) {
      const tm = terrainMesh(this.world.map.terrain);
      tm.userData.sharedTexture = true;
      this.addLevel(tm);
    }

    // Decor (no collision): light strips along the walls, merged by colour.
    const stripBuckets = new Map<number, THREE.BufferGeometry[]>();
    const strip = (color: number, x0: number, y: number, z0: number, x1: number, z1: number, t = 0.25) => {
      const raw = new THREE.BoxGeometry(Math.max(t, Math.abs(x1 - x0)), t, Math.max(t, Math.abs(z1 - z0)));
      raw.translate((x0 + x1) / 2, y, (z0 + z1) / 2);
      const g = raw.toNonIndexed();
      raw.dispose();
      let list = stripBuckets.get(color);
      if (!list) stripBuckets.set(color, (list = []));
      list.push(g);
    };
    // Slag pits: a molten pool (bright enough to bloom), a darker crust skin on the
    // pit walls just above it and a warm light, so the drop reads as deadly.
    for (const b of this.world.map.boxes) {
      if (b.kind !== 'slag') continue;
      const w = b.max.x - b.min.x;
      const d = b.max.z - b.min.z;
      const pool = new THREE.Mesh(
        new THREE.BoxGeometry(w, b.max.y - b.min.y, d),
        new THREE.MeshStandardMaterial({ color: 0x1a0800, emissive: 0xff5a10, emissiveIntensity: 2.2, roughness: 0.6 }),
      );
      pool.position.set((b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, (b.min.z + b.max.z) / 2);
      pool.userData.noAO = true;
      pool.userData.slag = true;
      this.addLevel(pool);
      const glow = new THREE.PointLight(0xff6a20, 60, Math.max(w, d) * 1.4, 1.6);
      glow.position.set(pool.position.x, b.max.y + 2.5, pool.position.z);
      this.addLevel(glow);
    }
    const mb = mapBounds(this.world.map);
    if (!this.world.map.terrain) {
      // Arena walls get light strips; open terrain has no walls to put them on.
      const sx = (mb.maxX - mb.minX) * 0.28;
      strip(0xff9a40, -sx, 7, mb.minZ + 0.1, sx, mb.minZ + 0.1);
      strip(0xff9a40, -sx, 7, mb.maxZ - 0.1, sx, mb.maxZ - 0.1);
      const sz = (mb.maxZ - mb.minZ) * 0.41;
      strip(TEAM_COLORS[this.endTeam(0)].light, mb.minX + 0.1, mb.top - 1, -sz, mb.minX + 0.1, sz);
      strip(TEAM_COLORS[this.endTeam(1)].light, mb.maxX - 0.1, mb.top - 1, -sz, mb.maxX - 0.1, sz);
    }
    for (const o of this.lightObjs) if (o.userData.end !== undefined) (o as THREE.PointLight).color.setHex(TEAM_COLORS[this.endTeam(o.userData.end)].light);
    for (const b of this.world.map.boxes) {
      // Team-lit front edge on base decks, hazard-yellow edges on towers.
      if (b.kind === 'deck' && b.team >= 0) {
        const x = Math.abs(b.min.x) < Math.abs(b.max.x) ? b.min.x : b.max.x;
        strip(TEAM_COLORS[b.team].light, x, b.max.y + 0.05, b.min.z, x, b.max.z, 0.12);
      } else if (b.kind === 'tower' && b.min.y === 0) {
        strip(0xd9a400, b.min.x, b.max.y + 0.05, b.min.z, b.min.x, b.max.z, 0.12);
        strip(0xd9a400, b.max.x, b.max.y + 0.05, b.min.z, b.max.x, b.max.z, 0.12);
      }
    }
    for (const [color, parts] of stripBuckets) {
      const mesh = new THREE.Mesh(mergeParts(parts), new THREE.MeshStandardMaterial({ color: 0x111111, emissive: color, emissiveIntensity: 2.2 }));
      for (const p of parts) p.dispose();
      this.addLevel(mesh);
    }

    const sign = (end: number) =>
      this.endTeam(end) === 0 ? this.addSign(0, 'LOCAL 9', 'WE KEEP IT RUNNING', end) : this.addSign(1, 'CASSIUS ORE', 'SAFETY · OUTPUT · COMPLIANCE', end);
    // Team signs at each end (not on the Firing Range: nobody's base).
    if (!this.world.map.practice && !this.world.map.terrain) {
      sign(0);
      sign(1);
    }
  }

  private addSign(team: number, title: string, sub: string, end = team): void {
    const c = document.createElement('canvas');
    c.width = 1024;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    const tc = TEAM_COLORS[team];
    ctx.fillStyle = team === 0 ? '#1d3561' : '#e9e7e1';
    ctx.fillRect(0, 0, 1024, 256);
    ctx.fillStyle = team === 0 ? '#ffb347' : '#b3242b';
    ctx.fillRect(0, 0, 1024, 18);
    ctx.fillRect(0, 238, 1024, 18);
    ctx.font = team === 0 ? 'bold 130px Impact, "Arial Black", sans-serif' : 'bold 120px "Arial Black", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = team === 0 ? '#f2efe6' : '#1d1d1f';
    ctx.fillText(title, 512, 118);
    ctx.font = 'bold 34px Arial, sans-serif';
    ctx.fillStyle = team === 0 ? '#ffb347' : '#b3242b';
    ctx.fillText(sub, 512, 205);
    if (team === 0) {
      // Hand-painted look: scuffs.
      for (let i = 0; i < 200; i++) {
        ctx.fillStyle = `rgba(0,0,0,${Math.random() * 0.15})`;
        ctx.fillRect(Math.random() * 1024, Math.random() * 256, Math.random() * 30, Math.random() * 4);
      }
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(14, 3.5),
      new THREE.MeshStandardMaterial({ map: t, emissive: 0xffffff, emissiveMap: t, emissiveIntensity: 0.35, roughness: 0.8 }),
    );
    const mb = mapBounds(this.world.map);
    const x = end === 0 ? mb.minX + 0.05 : mb.maxX - 0.05;
    m.position.set(x, mb.top - 3.8, 0);
    m.rotation.y = end === 0 ? Math.PI / 2 : -Math.PI / 2;
    this.addLevel(m);
    void tc;
  }

  private buildPickups(): void {
    for (const pk of this.world.pickups) {
      const item = buildPickup(pk.def.kind);
      item.traverse((o) => (o.castShadow = false)); // small and floating: not worth a shadow draw each
      const base = pk.def.pos.y;
      item.position.set(pk.def.pos.x, base + 0.7, pk.def.pos.z);
      this.addLevel(item);
      const ring = new THREE.Mesh(
        this.pickupRingGeo,
        new THREE.MeshStandardMaterial({ color: 0x1c1d20, emissive: PICKUP_GLOW[pk.def.kind], emissiveIntensity: 1, metalness: 0.6, roughness: 0.4 }),
      );
      ring.userData.sharedGeo = true;
      ring.position.set(pk.def.pos.x, base + 0.04, pk.def.pos.z);
      ring.receiveShadow = true;
      this.addLevel(ring);
      this.pickups.push({ item, ring, base });
    }
  }

  private addFrame(p: Player): void {
    const f = buildFrame(p.team);
    this.scene.add(f.root);
    this.frames[p.id] = f;
  }

  // ------------------------------------------------------------------ effects

  private particle(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    color: number,
    life: number,
    s0: number,
    s1: number,
    opts: { gravity?: number; drag?: number; alpha?: number; additive?: boolean } = {},
  ): void {
    let p = this.freeParticles.pop();
    if (!p) {
      if (this.particles.length > 600) return;
      const mat = new THREE.SpriteMaterial({ map: this.dot, transparent: true, depthWrite: false });
      const sprite = new THREE.Sprite(mat);
      this.particleGroup.add(sprite);
      p = { sprite, mat, vel: new THREE.Vector3(), life: 0, max: 1, s0: 1, s1: 1, gravity: 0, drag: 0, alpha: 1 };
    }
    p.sprite.position.copy(pos);
    p.vel.copy(vel);
    p.life = p.max = life;
    p.s0 = s0;
    p.s1 = s1;
    p.gravity = opts.gravity ?? 0;
    p.drag = opts.drag ?? 0;
    p.alpha = opts.alpha ?? 1;
    p.mat.color.setHex(color);
    // Additive sparks and flashes go over the bloom threshold; smoke stays matte.
    if (opts.additive !== false) p.mat.color.multiplyScalar(HDR);
    p.mat.blending = opts.additive === false ? THREE.NormalBlending : THREE.AdditiveBlending;
    p.mat.opacity = p.alpha;
    p.sprite.scale.setScalar(s0);
    p.sprite.visible = true;
    this.particles.push(p);
  }

  private burst(pos: THREE.Vector3, n: number, color: number, speed: number, life: number, size: number, gravity = 0, additive = true): void {
    for (let i = 0; i < n; i++) {
      tmpP1.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1).normalize().multiplyScalar(speed * (0.3 + Math.random() * 0.7));
      this.particle(pos, tmpP1, color, life * (0.6 + Math.random() * 0.6), size, size * 0.3, { gravity, drag: 1.5, additive });
    }
  }

  private smoke(pos: THREE.Vector3, n: number, size: number, life: number, color = 0x3a3836): void {
    for (let i = 0; i < n; i++) {
      tmpP1.set(Math.random() - 0.5, Math.random() * 0.8 + 0.2, Math.random() - 0.5).multiplyScalar(2);
      this.particle(pos, tmpP1, color, life * (0.7 + Math.random() * 0.6), size * 0.6, size * 1.8, { drag: 1, alpha: 0.5, additive: false });
    }
  }

  /** A blast's lasting marks: scorch on the floor below, a shockwave ring along it, shrapnel sparks. */
  private blastMarks(pos: THREE.Vector3, radius: number, color: number, shrapnel: boolean): void {
    const g = this.groundBelow(pos.x, pos.y + 0.2, pos.z);
    if (g !== null && pos.y - g < radius * 0.7) {
      tmpP1.set(pos.x, g, pos.z);
      this.marks.scorch(tmpP1, tmpUp, Math.min(4.5, radius * 0.9));
      this.waves.emit(tmpP1.setY(g + 0.08), radius * 1.1, color);
    }
    // A white-hot core that pops and fades before the fireball sprites take over.
    this.particle(pos, tmpZero, 0xffe0b0, 0.1, radius * 0.3, radius * 0.65, { alpha: 0.9 });
    if (shrapnel) this.sparks.emit(pos, tmpP2.set(0, 0.4, 0), 26, 22, 0xffc070, 1.6, 0.55, 0.025);
  }

  private beam(from: THREE.Vector3, to: THREE.Vector3, color: number, width: number, life: number): void {
    let b = this.beams.find((x) => x.life <= 0);
    if (!b) {
      const mat = new THREE.MeshBasicMaterial({ color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
      const mesh = new THREE.Mesh(this.unitBox, mat);
      this.scene.add(mesh);
      b = { mesh, mat, life: 0, max: 1 };
      this.beams.push(b);
    }
    const len = from.distanceTo(to);
    b.mesh.position.copy(from).add(to).multiplyScalar(0.5);
    b.mesh.lookAt(to);
    b.mesh.scale.set(width, width, len);
    b.mat.color.setHex(color).multiplyScalar(HDR);
    b.mat.opacity = 1;
    b.mesh.visible = true;
    b.life = b.max = life;
  }

  private flash(pos: THREE.Vector3, color: number, peak: number, life: number): void {
    const f = this.flashLights.reduce((a, b) => (a.life < b.life ? a : b));
    f.light.position.copy(pos);
    f.light.color.setHex(color);
    f.peak = peak;
    f.life = f.max = life;
  }

  private spawnDebris(p: Player): void {
    const teamMat = this.debrisMats[p.team] ?? this.debrisMats[0];
    const darkMat = this.debrisMats[2];
    for (let i = 0; i < 9; i++) {
      const s = 0.15 + Math.random() * 0.25;
      const sx = s;
      const sy = s * 0.8;
      const sz = s * 1.2;
      const mesh = new THREE.Mesh(this.unitBox, i % 2 === 0 ? teamMat : darkMat);
      mesh.scale.set(sx, sy, sz);
      mesh.position.set(p.pos.x + (Math.random() - 0.5) * 0.6, p.pos.y + 0.4 + Math.random() * 1.3, p.pos.z + (Math.random() - 0.5) * 0.6);
      this.scene.add(mesh);
      this.debris.push({
        mesh,
        vel: new THREE.Vector3((Math.random() - 0.5) * 7 + p.vel.x * 0.4, 3 + Math.random() * 5, (Math.random() - 0.5) * 7 + p.vel.z * 0.4),
        spin: new THREE.Vector3(Math.random() * 10, Math.random() * 10, Math.random() * 10),
        life: 4 + Math.random() * 2,
        floor: p.pos.y,
        sx,
        sy,
        sz,
      });
    }
  }

  private gunTip(p: Player): THREE.Vector3 {
    // The GLB frame's arm-cannon muzzle, as posed in the last rendered frame.
    const f = this.frames[p.id];
    if (f?.muzzle && f.root.visible) return f.muzzle.getWorldPosition(new THREE.Vector3());
    const sy = Math.sin(p.yaw);
    const cy = Math.cos(p.yaw);
    const eyeY = p.pos.y + p.height - 0.35;
    return new THREE.Vector3(p.pos.x - sy * 0.9 + cy * 0.45, eyeY - 0.1 + Math.sin(p.pitch) * 0.9, p.pos.z - cy * 0.9 - sy * 0.45);
  }

  /** React to one tick's events. `viewId` = whose eyes we're looking through (-1 none). */
  consume(events: GameEvent[], viewId: number): void {
    const w = this.world;
    for (const e of events) {
      switch (e.type) {
        case 'fire': {
          const p = w.players[e.p];
          const pf = this.frames[e.p];
          if (pf) animFire(pf.anim, e.weapon, e.alt);
          if (e.weapon === W.Blade) {
            if (e.p === viewId) {
              this.swingT = 0;
              this.swingAlt = e.alt;
              this.swingSide = -this.swingSide;
              const k = kickFor(e.weapon, e.alt);
              this.kickPitch += k.pitch;
              this.kickYaw += k.yaw * this.swingSide;
            }
            break;
          }
          if (e.p === viewId) {
            this.muzzleT = 0.05;
            const k = kickFor(e.weapon, e.alt);
            this.recoil = Math.max(this.recoil, k.vm);
            this.kickPitch += k.pitch;
            this.kickYaw += (Math.random() - 0.5) * 2 * k.yaw;
          } else {
            const tip = this.gunTip(p);
            this.particle(tip, new THREE.Vector3(), 0xffc870, 0.06, 0.5, 0.2);
          }
          const fc = e.weapon === W.Pistol ? 0x7fdcff : e.weapon === W.Rail ? 0xb070ff : e.weapon === W.Smg ? 0xb8ff70 : e.weapon === W.Mortar ? 0x6fb8ff : 0xffb060;
          if ((e.weapon !== W.Carbine && e.weapon !== W.Smg) || e.alt) this.flash(e.p === viewId ? this.camera.position : this.gunTip(p), fc, e.weapon === W.Pistol ? 4 : e.weapon === W.Rail ? 10 : 6, 0.08);
          break;
        }
        case 'tracer': {
          const p = w.players[e.p];
          let from: THREE.Vector3;
          if (e.p === viewId) {
            const vw = this.viewWeapons[p.weapon];
            vw.muzzle.getWorldPosition(tmpV);
            // Muzzle is in viewmodel space: map it to world through the main camera.
            from = tmpV.clone().applyMatrix4(this.vmCam.matrixWorldInverse).applyMatrix4(this.camera.matrixWorld);
          } else {
            from = this.gunTip(p);
          }
          const to = new THREE.Vector3(e.to.x, e.to.y, e.to.z);
          // A ricochet dart's second leg starts at the wall it bounced off, not the gun.
          if (e.weapon === W.Smg && e.alt && Math.hypot(e.from.x - p.pos.x, e.from.z - p.pos.z) > 1.5) from = new THREE.Vector3(e.from.x, e.from.y, e.from.z);
          if (e.weapon === W.Carbine) this.beam(from, to, p.team === 0 ? 0x4fc8ff : 0xff5a3a, 0.035, 0.07);
          else if (e.weapon === W.Smg) this.beam(from, to, e.alt ? 0xe8ff60 : 0xa8ff50, 0.018, e.alt ? 0.1 : 0.05);
          else if (e.weapon === W.Rail) this.railTrail(from, to, e.alt);
          else if (e.weapon === W.Pistol) this.beam(from, to, 0x9fe8ff, e.alt ? 0.025 : 0.03, e.alt ? 0.06 : 0.12);
          else if (e.alt) this.beam(from, to, 0xfff0b0, 0.09, 0.25);
          else this.beam(from, to, 0xffa040, 0.02, 0.06);
          break;
        }
        case 'vehicleShot': {
          // The Bastion's autocannon: a heavy tracer, a muzzle flash, a puff where it lands.
          const v = w.vehicleById(e.id);
          const from = new THREE.Vector3(e.from.x, e.from.y, e.from.z);
          const to = new THREE.Vector3(e.to.x, e.to.y, e.to.z);
          this.beam(from, to, v?.team === 1 ? 0xffb070 : 0xa0e0ff, 0.05, 0.08);
          this.particle(from, new THREE.Vector3(), 0xffe0a0, 0.25, 0.6, 0.06);
          this.particle(to, new THREE.Vector3(0, 1.5, 0), 0xffc070, 0.25, 0.3, 0.15);
          this.flash(from, 0xffc070, 10, 0.06);
          this.vehicleFx.recoil(e.id);
          break;
        }
        case 'sentryShot': {
          const s = w.sentries.find((x) => x.id === e.id);
          const from = new THREE.Vector3(e.from.x, e.from.y, e.from.z);
          this.beam(from, new THREE.Vector3(e.to.x, e.to.y, e.to.z), s?.team === 1 ? 0xff7a50 : 0x70c8ff, 0.02, 0.05);
          this.particle(from, new THREE.Vector3(), 0xffd090, 0.08, 0.4, 0.05);
          break;
        }
        case 'turretShot': {
          const from = new THREE.Vector3(e.from.x, e.from.y, e.from.z);
          const a = w.assault;
          this.beam(from, new THREE.Vector3(e.to.x, e.to.y, e.to.z), a && a.defenders === 1 ? 0xff7a50 : 0x70c8ff, 0.03, 0.06);
          this.particle(from, new THREE.Vector3(), 0xffd090, 0.14, 0.4, 0.05);
          break;
        }
        case 'sentryDown': {
          const pos = new THREE.Vector3(e.pos.x, e.pos.y + 0.8, e.pos.z);
          this.burst(pos, 24, 0xffc070, 8, 0.5, 0.12, 12);
          this.smoke(pos, 6, 1.2, 1.6);
          this.flash(pos, 0xffa050, 20, 0.25);
          break;
        }
        case 'ability': {
          const p = w.players[e.p];
          const c = new THREE.Vector3(p.pos.x, p.pos.y + 1, p.pos.z);
          const team = TEAM_COLORS[p.team]?.light ?? 0xffffff;
          if (e.kind === 'pulse') {
            // Nanite pulse: a green ring along the ground out to its reach, motes rising off everyone in it.
            this.waves.emit(new THREE.Vector3(p.pos.x, p.pos.y + 0.08, p.pos.z), ROLE_TUNING.pulse.radius, 0x60ff9a, 0.6);
            this.burst(c, 30, 0x70ffa8, 3, 0.8, 0.08, -2);
            this.flash(c, 0x60ff9a, 10, 0.3);
          } else if (e.kind === 'bulwark') {
            this.burst(c, 26, team, 4, 0.4, 0.08);
            this.flash(c, team, 12, 0.25);
          } else if (e.kind === 'cloak') {
            this.burst(c, 18, 0xbfd8ff, 2, 0.5, 0.06);
          } else if (e.kind === 'sentry') {
            this.waves.emit(new THREE.Vector3(p.pos.x, p.pos.y + 0.08, p.pos.z), 1.6, team, 0.4);
          }
          break;
        }
        case 'objHit': {
          const pos = new THREE.Vector3(e.pos.x, e.pos.y, e.pos.z);
          this.burst(pos, 3, 0x7fe8ff, 6, 0.3, 0.1, 10);
          break;
        }
        case 'assault': {
          // The generator blows. `stage` is the stage that fell (events fire before it advances).
          // A base system shot out: a smaller blast.
          const sv = e.what === 'sysDown' ? this.objs.systems[e.sys] : undefined;
          if (sv) {
            const pos = sv.head ? sv.head.position.clone() : sv.c.clone();
            this.burst(pos, 36, 0xffc070, 10, 0.6, 0.14, 12);
            this.smoke(pos, 10, 1.6, 2.2);
            this.flash(pos, 0xffa050, 30, 0.3);
          }
          const k = e.what === 'objectiveDown' ? this.objs.cores.find((c) => c.stage === e.stage) : undefined;
          if (k) {
            this.burst(k.c, 60, 0x7fe8ff, 16, 0.8, 0.2, 8);
            this.burst(k.c, 30, 0xffd080, 10, 0.6, 0.18, 12);
            this.smoke(k.c, 20, 2.4, 3);
            this.flash(k.c, 0x7fe8ff, 80, 0.6);
            const d = this.camera.position.distanceTo(k.c);
            this.shake = Math.max(this.shake, 0.8 * Math.max(0, 1 - d / 40));
          }
          break;
        }
        case 'impact': {
          const pos = new THREE.Vector3(e.pos.x, e.pos.y, e.pos.z);
          const n = new THREE.Vector3(e.normal.x, e.normal.y, e.normal.z);
          const rail = e.weapon === W.Rail;
          const small = e.weapon === W.Scatter || e.weapon === W.Smg;
          // Streaking sparks thrown off the surface, a hot pit that cools to soot, a puff of grit.
          this.sparks.emit(pos, n, rail ? 14 : small ? 3 : 6, rail ? 9 : 7, rail ? 0xc890ff : 0xffb060, 0.9, rail ? 0.5 : 0.3);
          this.particle(pos.clone().addScaledVector(n, 0.05), new THREE.Vector3(), rail ? 0xd0a0ff : 0xffd090, 0.07, rail ? 0.6 : 0.3, 0.1);
          this.marks.pit(pos, n, rail ? 0.32 : e.weapon === W.Pistol ? 0.2 : small ? 0.12 : 0.16, rail ? 1 : small ? 0.5 : 0.8);
          if (Math.random() < (small ? 0.25 : 0.5)) this.smoke(pos.clone().addScaledVector(n, 0.1), 1, 0.35, 0.7, 0x5a5550);
          break;
        }
        case 'explode': {
          const pos = new THREE.Vector3(e.pos.x, e.pos.y, e.pos.z);
          if (e.kind === 'haze') {
            // The cloud itself is drawn from world.clouds; this is the canister popping.
            this.smoke(pos, 8, 1.4, 1.2, 0x8a9098);
            this.burst(pos, 6, 0xd0d8e0, 3, 0.3, 0.1);
            break;
          }
          if (e.kind === 'overload') {
            this.particle(pos, new THREE.Vector3(), 0xffffff, 0.25, 1, 9, { alpha: 1 });
            this.burst(pos, 40, 0xe8f4ff, 14, 0.35, 0.12, 6);
            this.flash(pos, 0xffffff, 120, 0.4);
            break;
          }
          if (e.kind === 'mortar' || e.kind === 'sticky') {
            this.particle(pos, new THREE.Vector3(), 0x8fd0ff, 0.3, 0.6, e.radius * 1.8, { alpha: 0.85 });
            this.burst(pos, 26, 0x9fd8ff, 12, 0.45, 0.14, 6);
            this.burst(pos, 10, 0xffc070, 8, 0.5, 0.18, 10);
            this.smoke(pos, 6, 1.3, 1.3);
            this.flash(pos, 0x6fb8ff, 35, 0.3);
          } else if (e.kind === 'shard' || e.kind === 'mine') {
            for (let i = 0; i < 24; i++) {
              const v = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.8 - 0.2, Math.random() - 0.5).normalize().multiplyScalar(10 + Math.random() * 12);
              this.particle(pos, v, e.kind === 'mine' ? 0xff6050 : 0xffd0a0, 0.3 + Math.random() * 0.2, 0.12, 0.04, { gravity: 10, drag: 1 });
            }
            this.burst(pos, 14, 0xffb060, 10, 0.4, 0.15, 10);
            this.smoke(pos, 9, 1.5, 1.6);
            this.flash(pos, 0xff9040, 40, 0.3);
          } else if (e.kind === 'wreck' || e.kind === 'bigwreck') {
            // A vehicle going up: fireball, burning debris, a pall of smoke.
            for (let i = 0; i < 22; i++) {
              const v = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.9 + 0.1, Math.random() - 0.5).normalize().multiplyScalar(6 + Math.random() * 10);
              this.particle(pos, v, i % 2 ? 0xff8a30 : 0x3a3430, 0.7 + Math.random() * 0.6, 0.35, 0.1, { gravity: 14, drag: 0.6, additive: i % 2 === 1 });
            }
            this.particle(pos, new THREE.Vector3(), 0xffb050, 0.4, 1.2, e.radius * 2, { alpha: 0.9 });
            this.burst(pos, 30, 0xffd080, 16, 0.6, 0.2, 10);
            this.smoke(pos, 18, 2.4, 3, 0x2a2826);
            this.flash(pos, 0xff8030, 80, 0.5);
          } else if (e.kind === 'rocket') {
            for (let i = 0; i < 14; i++) {
              const v = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.3, Math.random() - 0.5).normalize().multiplyScalar(4 + Math.random() * 4);
              this.particle(pos, v, i % 3 === 0 ? 0xffe0a0 : 0xff7a20, 0.35 + Math.random() * 0.25, 1.4, 0.4, { drag: 3 });
            }
            this.burst(pos, 18, 0xffd080, 14, 0.5, 0.15, 14);
            this.smoke(pos, 10, 1.6, 1.6);
            this.flash(pos, 0xff9040, 40, 0.35);
          } else {
            this.particle(pos, new THREE.Vector3(), 0x6fb8ff, 0.35, 0.5, e.radius * 2.2, { alpha: 0.8 });
            this.burst(pos, 24, 0x9fd8ff, 10, 0.4, 0.12, 4);
            this.flash(pos, 0x6fb8ff, 30, 0.3);
          }
          if (e.kind !== 'emp') this.blastMarks(pos, e.radius, e.kind === 'mortar' || e.kind === 'sticky' ? 0x8fd0ff : 0xffa050, e.kind === 'shard' || e.kind === 'mine' || e.kind === 'rocket');
          const d = this.camera.position.distanceTo(pos);
          const big = e.kind === 'rocket' || e.kind === 'wreck' || e.kind === 'bigwreck' || e.kind === 'shard' || e.kind === 'mine' || e.kind === 'sticky' || e.kind === 'mortar';
          this.shake = Math.max(this.shake, (big ? 0.5 : 0.25) * Math.max(0, 1 - d / 14));
          break;
        }
        case 'hit': {
          const v = w.players[e.victim];
          const f = this.frames[e.victim];
          if (f) {
            f.flash = 1;
            animHit(f.anim, e.damage, e.head);
          }
          if (e.victim !== viewId) {
            const c = w.center(v);
            this.burst(new THREE.Vector3(c.x, c.y + (e.head ? 0.7 : 0), c.z), e.head ? 8 : 3, e.head ? 0xffffff : 0xffb050, 4, 0.25, 0.1, 10);
          } else {
            this.shake = Math.max(this.shake, Math.min(0.3, e.damage / 120));
          }
          break;
        }
        case 'kill': {
          const v = w.players[e.victim];
          this.spawnDebris(v);
          const c = new THREE.Vector3(v.pos.x, v.pos.y + 1, v.pos.z);
          this.burst(c, 30, 0xffc060, 9, 0.6, 0.14, 12);
          this.burst(c, 10, TEAM_COLORS[v.team].light, 5, 0.5, 0.25, 0);
          this.smoke(c, 6, 1.2, 1.4, 0x2a2a2a);
          this.flash(c, 0xffa050, 20, 0.25);
          break;
        }
        case 'pickup': {
          const pos = new THREE.Vector3(e.pos.x, e.pos.y + 0.8, e.pos.z);
          this.burst(pos, 14, PICKUP_GLOW[e.kind], 3, 0.4, 0.18, -2);
          break;
        }
        case 'respawnPickup': {
          const pos = new THREE.Vector3(e.pos.x, e.pos.y + 0.6, e.pos.z);
          this.burst(pos, 10, PICKUP_GLOW[e.kind], 2, 0.5, 0.2, -3);
          break;
        }
        case 'spawn': {
          const p = w.players[e.p];
          const sf = this.frames[e.p];
          if (sf) animReset(sf.anim);
          for (let i = 0; i < 16; i++) {
            const pos = new THREE.Vector3(p.pos.x + (Math.random() - 0.5) * 0.8, p.pos.y + Math.random() * 2, p.pos.z + (Math.random() - 0.5) * 0.8);
            this.particle(pos, new THREE.Vector3(0, 2, 0), TEAM_COLORS[p.team].light, 0.5 + Math.random() * 0.4, 0.25, 0.05);
          }
          break;
        }
        case 'pad': {
          const p = w.players[e.p];
          for (let i = 0; i < 12; i++) {
            const pos = new THREE.Vector3(p.pos.x + (Math.random() - 0.5), p.pos.y + 0.1, p.pos.z + (Math.random() - 0.5));
            this.particle(pos, new THREE.Vector3(0, 8 + Math.random() * 4, 0), 0x3fe0ff, 0.35, 0.3, 0.05, { drag: 2 });
          }
          break;
        }
        case 'dodge':
        case 'land': {
          const p = w.players[e.p];
          this.smoke(new THREE.Vector3(p.pos.x, p.pos.y + 0.1, p.pos.z), 3, 0.4, 0.5, 0x6a6660);
          if (e.type === 'land' && e.p === viewId) this.landDip = Math.min(0.25, e.speed / 60);
          break;
        }
        case 'bounce': {
          this.burst(new THREE.Vector3(e.pos.x, e.pos.y, e.pos.z), 4, 0x9fd8ff, 3, 0.2, 0.08);
          break;
        }
        case 'stick': {
          this.burst(new THREE.Vector3(e.pos.x, e.pos.y, e.pos.z), 8, 0x6fb8ff, 3, 0.25, 0.1);
          break;
        }
        case 'plant': {
          this.burst(new THREE.Vector3(e.pos.x, e.pos.y, e.pos.z), 6, 0xff5040, 2, 0.3, 0.08);
          break;
        }
        default:
          break;
      }
    }
  }

  // ------------------------------------------------------------------- render

  private projV = new THREE.Vector3();
  /** World point → CSS px on the canvas, or null if behind the camera (HUD markers). */
  project(p: { x: number; y: number; z: number }): { x: number; y: number } | null {
    const v = this.projV.set(p.x, p.y, p.z).project(this.camera);
    if (v.z > 1 || v.z < -1) return null;
    // Use cached viewport size instead of reading clientWidth/clientHeight (avoids forced layout reflows).
    const w = this.size.w || innerWidth;
    const h = this.size.h || innerHeight;
    // Clamp to the edges so an off-screen objective still points the way.
    const x = Math.min(Math.max((v.x * 0.5 + 0.5) * w, 40), w - 40);
    const y = Math.min(Math.max((-v.y * 0.5 + 0.5) * h, 60), h - 60);
    return { x, y };
  }

  render(alpha: number, view: ViewSpec, dt: number): void {
    this.time += dt;
    const w = this.world;
    const me = view.mode === 'first' ? w.players[view.id] : null;

    // Frames.
    for (const p of w.players) {
      const f = this.frames[p.id];
      if (!f) continue;
      // Riding: you see your own frame from the chase camera.
      const ride = p.vehicle >= 0 ? w.vehicleById(p.vehicle) : null;
      // (Inside an armoured hull: not seen at all.)
      const show = p.alive && !(me && p.id === me.id && p.vehicle < 0) && !(ride && tuningOf(ride).enclosed);
      f.root.visible = show;
      if (!show) continue;
      if (ride) {
        // Sat on the bike: follows its smoothed pose, faces its nose, crouched over the bars.
        const q = this.vehicleFx.pose(ride, alpha);
        f.root.position.set(q.x, q.y + HOVER + 0.28, q.z);
        f.root.rotation.y = q.yaw;
      } else {
        f.root.position.set(lerp(p.prevPos.x, p.pos.x, alpha), lerp(p.prevPos.y, p.pos.y, alpha), lerp(p.prevPos.z, p.pos.z, alpha));
        f.root.rotation.y = p.yaw;
      }
      animateFrame(
        f,
        {
          vel: ride ? { x: 0, y: 0, z: 0 } : p.vel,
          yaw: ride ? ride.yaw : p.yaw,
          pitch: ride ? 0 : p.pitch,
          onGround: ride ? true : p.onGround,
          crouch: ride ? 1 : (HEIGHT - p.height) / (HEIGHT - CROUCH_HEIGHT),
          sliding: p.slideT > 0,
          lunging: p.lungeT > 0,
        },
        dt,
      );
      f.blade.visible = p.weapon === W.Blade;
      f.shield.visible = p.shield > 0;
      if (f.shield.visible) (f.shield.material as THREE.MeshBasicMaterial).opacity = 0.1 + 0.08 * Math.sin(this.time * 6) + p.shield / 900;
      f.flash = Math.max(0, f.flash - dt * 6);
      for (const m of f.mats) {
        m.emissive.setRGB(f.flash, f.flash * 0.9, f.flash * 0.8);
        m.emissiveIntensity = f.flash > 0 ? 1 : 0;
      }
      (f.spineLight.material as THREE.MeshStandardMaterial).emissiveIntensity = 1 + Math.sin(this.time * 5 + p.id) * 0.8;
      if (me && me.alive && me.weapon === W.Rail && me.ads > 0.5 && p.team !== me.team) {
        for (const m of f.mats) {
          m.emissive.setRGB(1, 0.45, 0.12);
          m.emissiveIntensity = 1.6;
        }
      }
    }
    this.spineBlink += dt;

    // Sentries and cloaked frames (roles).
    // Rail optics' thermal shows cloaked enemies too.
    this.roleFx.update(w, this.frames, me ? me.team : -1, this.time, !!me && me.alive && me.weapon === W.Rail && me.ads > 0.5);
    this.vehicleFx.update(w, alpha, this.time, (x, y, z, vx, vz) =>
      this.particle(tmpP1.set(x, y, z), tmpP2.set(vx + (Math.random() - 0.5), 0.6 + Math.random(), vz + (Math.random() - 0.5)), 0x9a8064, 0.9, 0.5, 1.6, { alpha: 0.35, additive: false, drag: 1.5 }),
    );

    // Projectiles.
    const live = this.liveProj;
    live.clear();
    for (const pr of w.projectiles) {
      live.add(pr.id);
      let m = this.projMeshes.get(pr.id);
      if (!m) {
        m = this.projectileMesh(pr.kind);
        this.scene.add(m);
        this.projMeshes.set(pr.id, m);
      }
      m.position.set(lerp(pr.prev.x, pr.pos.x, alpha), lerp(pr.prev.y, pr.pos.y, alpha), lerp(pr.prev.z, pr.pos.z, alpha));
      if (pr.kind === 'shard' || pr.kind === 'overload' || pr.kind === 'haze') {
        // Tumbling grenade, its light blinking faster as the fuse runs down.
        const sp = Math.hypot(pr.vel.x, pr.vel.y, pr.vel.z);
        m.rotation.x += dt * sp * 1.5;
        m.rotation.z += dt * sp * 0.7;
        const light = m.userData.light as THREE.MeshStandardMaterial | null;
        if (light) light.emissiveIntensity = Math.sin(this.time * (8 + 30 * Math.min(1, pr.age / Math.max(0.1, pr.fuse)))) > 0 ? 3 : 0.2;
        if (pr.kind === 'haze' && Math.random() < 0.3) this.particle(m.position, tmpP1.set(0, 0.5, 0), 0x9aa0a8, 0.6, 0.1, 0.5, { alpha: 0.4, additive: false });
      } else if (pr.kind === 'mortar' || pr.kind === 'sticky') {
        m.scale.setScalar(1 + Math.sin(this.time * (pr.kind === 'sticky' ? 12 : 30)) * 0.2);
        if (pr.stuckTo === undefined && Math.random() < 0.6) this.particle(m.position, tmpZero, 0x6fb8ff, 0.25, 0.25, 0.05);
      } else if (pr.kind === 'rocket') {
        tmpV.set(pr.vel.x, pr.vel.y, pr.vel.z).normalize().add(m.position);
        m.lookAt(tmpV);
        if (Math.random() < 0.9) this.particle(m.position, tmpP1.set((Math.random() - 0.5) * 0.4, 0.3, (Math.random() - 0.5) * 0.4), 0x8a8680, 0.7, 0.2, 0.7, { alpha: 0.45, additive: false, drag: 1 });
        this.particle(m.position, tmpZero, 0xffa040, 0.05, 0.45, 0.2);
      } else {
        m.scale.setScalar(1 + Math.sin(this.time * 30) * 0.2);
      }
    }
    for (const [id, m] of this.projMeshes) {
      if (!live.has(id)) {
        this.scene.remove(m);
        if (m.userData.ownMat) (m.userData.light as THREE.Material | null)?.dispose();
        this.projMeshes.delete(id);
      }
    }
    this.updateMines();
    // Thermal optics: a zoomed Rail Rifle sees frames through Haze.
    const thermal = !!me && me.alive && me.weapon === W.Rail && me.ads > 0.5;
    this.updateClouds(thermal);

    // Pickups.
    w.pickups.forEach((pk, i) => {
      const v = this.pickups[i];
      v.item.visible = pk.available;
      v.item.rotation.y = this.time * 1.4 + i;
      v.item.position.y = v.base + 0.7 + Math.sin(this.time * 2 + i) * 0.08;
      (v.ring.material as THREE.MeshStandardMaterial).emissiveIntensity = pk.available ? 0.65 : 0.1;
    });

    for (const g of this.padGlows) g.emissiveIntensity = 1.6 + Math.sin(this.time * 4) * 0.6;
    this.updateObjectives();
    this.stepEffects(dt);

    // Camera.
    const cam = this.camera;
    const myRide = me && me.alive && me.vehicle >= 0 ? w.vehicleById(me.vehicle) : null;
    if (me && myRide) {
      // Riding: a chase camera behind and above, aimed where you look (that's where it steers).
      // On a Bastion's gun: just over the turret, looking down the gun line (the crosshair is the aim).
      const q = this.vehicleFx.pose(myRide, alpha);
      const gunner = me.seat === 1 && !!tuningOf(myRide).gun;
      const apc = myRide.kind === 'apc';
      let target = { x: q.x, y: q.y + (apc ? 3.4 : 2.3), z: q.z };
      if (gunner) {
        const mz = muzzleOf(myRide);
        target = { x: mz.x + (q.x - myRide.pos.x), y: mz.y + (q.y - myRide.pos.y) + 0.75, z: mz.z + (q.z - myRide.pos.z) };
      }
      const pitch = Math.max(gunner ? -0.45 : -0.6, Math.min(gunner ? 0.7 : 0.5, view.pitch));
      const fx = -Math.sin(view.yaw) * Math.cos(pitch);
      const fy = Math.sin(pitch);
      const fz = -Math.cos(view.yaw) * Math.cos(pitch);
      const back = { x: -fx, y: -fy + (gunner ? 0.12 : 0.42), z: -fz };
      const bl = Math.hypot(back.x, back.y, back.z);
      const bd = { x: back.x / bl, y: back.y / bl, z: back.z / bl };
      const far = gunner ? 3.2 : apc ? 10 : 6.5;
      const hit = w.col.ray(target, bd, far);
      const want = hit ? Math.max(1.2, hit.t - 0.4) : far;
      this.rideCamD += (want - this.rideCamD) * Math.min(1, dt * (want < this.rideCamD ? 20 : 3));
      cam.position.set(target.x + bd.x * this.rideCamD, target.y + bd.y * this.rideCamD, target.z + bd.z * this.rideCamD);
      cam.rotation.set(pitch - (gunner ? 0.03 : 0.16), view.yaw, 0);
      this.eyeH = me.height - 0.2;
    } else if (me) {
      const x = lerp(me.prevPos.x, me.pos.x, alpha);
      const y = lerp(me.prevPos.y, me.pos.y, alpha);
      const z = lerp(me.prevPos.z, me.pos.z, alpha);
      if (me.alive) {
        const target = me.height - 0.2;
        this.eyeH += (target - this.eyeH) * Math.min(1, dt * 14);
        this.landDip = Math.max(0, this.landDip - dt * 1.2);
        cam.position.set(x, y + this.eyeH - this.landDip, z);
        // View kick springs back towards true aim.
        const back = Math.min(1, dt * 14);
        this.kickPitch -= this.kickPitch * back;
        this.kickYaw -= this.kickYaw * back;
        cam.rotation.set(view.pitch + this.kickPitch, view.yaw + this.kickYaw, -this.kickYaw * 0.5);
      } else {
        // Link severed: the dead frame's last feed, drifting, looking at the killer.
        cam.position.y += dt * 0.15;
        const k = me.lastAttacker >= 0 ? w.players[me.lastAttacker] : null;
        if (k && k.alive && k.id !== me.id) {
          tmpV.set(k.pos.x, k.pos.y + 1.2, k.pos.z);
          const dir = tmpV.sub(cam.position).normalize();
          const yaw = Math.atan2(-dir.x, -dir.z);
          const pitch = Math.asin(dir.y);
          cam.rotation.y += wrapA(yaw - cam.rotation.y) * Math.min(1, dt * 3);
          cam.rotation.x += (pitch - cam.rotation.x) * Math.min(1, dt * 3);
          this.killZoom = Math.min(1, this.killZoom + dt * 1.2);
        }
        cam.rotation.z = Math.min(0.35, cam.rotation.z + dt * 0.3);
      }
    } else if (view.mode === 'chase') {
      const p = w.players[view.id];
      if (this.chaseId !== view.id || !p.alive) {
        this.chaseInit = false;
        this.chaseYaw = p.yaw;
      }
      this.chaseId = p.alive ? view.id : -1;
      if (p.alive) {
        const x = lerp(p.prevPos.x, p.pos.x, alpha);
        const y = lerp(p.prevPos.y, p.pos.y, alpha) + p.height - 0.1;
        const z = lerp(p.prevPos.z, p.pos.z, alpha);
        // Smooth the chase angle so the camera doesn't snap with every bot flick.
        this.chaseYaw += wrapA(p.yaw - this.chaseYaw) * Math.min(1, dt * 5);
        this.chasePitch += (p.pitch * 0.5 - 0.18 - this.chasePitch) * Math.min(1, dt * 5);
        const fx = -Math.sin(this.chaseYaw) * Math.cos(this.chasePitch);
        const fy = Math.sin(this.chasePitch);
        const fz = -Math.cos(this.chaseYaw) * Math.cos(this.chasePitch);
        // Over a shoulder, 4.5 m back and a little up, but never through a wall:
        // try a few angles and take the first with a clear view.
        const rx = Math.cos(this.chaseYaw);
        const rz = -Math.sin(this.chaseYaw);
        const options = [
          { b: 4.5, r: 1.1, u: 0.7 },
          { b: 4.5, r: -1.1, u: 0.7 },
          { b: 3, r: 0.6, u: 2.6 },
          { b: 1.5, r: 0, u: 4 },
        ];
        let best = { x, y: y + 3, z, d: 0 };
        for (const o of options) {
          const want = { x: -fx * o.b + rx * o.r, y: -fy * o.b + o.u, z: -fz * o.b + rz * o.r };
          const wl = Math.hypot(want.x, want.y, want.z);
          const bd = { x: want.x / wl, y: want.y / wl, z: want.z / wl };
          const hit = w.col.ray({ x, y, z }, bd, wl);
          const d = hit ? Math.max(0.3, hit.t - 0.3) : wl;
          if (d > best.d) best = { x: x + bd.x * d, y: y + bd.y * d, z: z + bd.z * d, d };
          if (d >= 2.8) break;
        }
        // Ease the camera between spots so switching angles isn't a jump cut.
        const k = this.chaseInit ? Math.min(1, dt * 8) : 1;
        this.chaseInit = true;
        cam.position.set(
          cam.position.x + (best.x - cam.position.x) * k,
          cam.position.y + (best.y - cam.position.y) * k,
          cam.position.z + (best.z - cam.position.z) * k,
        );
        const f = this.frames[p.id];
        if (f) f.root.visible = cam.position.distanceTo(tmpV.set(x, y - 0.6, z)) > 1.3;
        cam.lookAt(x + fx * 8 + rx * 0.8, y + fy * 8 + 0.3, z + fz * 8 + rz * 0.8);
      } else {
        cam.position.y += dt * 0.3;
      }
    } else if (view.mode === 'free' && view.pos) {
      cam.position.set(view.pos.x, view.pos.y, view.pos.z);
      cam.rotation.set(view.pitch, view.yaw, 0);
    } else {
      this.orbitA += dt * 0.06;
      const mb = mapBounds(w.map);
      const rx = mb.maxX * 1.05;
      cam.position.set(Math.sin(this.orbitA) * rx, 16 + (rx - 38) * 0.25 + Math.sin(this.orbitA * 0.7) * 3, Math.cos(this.orbitA) * mb.maxZ * 1.18);
      cam.lookAt(0, 2, 0);
    }
    if (this.shake > 0) {
      cam.position.x += (Math.random() - 0.5) * this.shake * 0.3;
      cam.position.y += (Math.random() - 0.5) * this.shake * 0.3;
      cam.rotation.z += (Math.random() - 0.5) * this.shake * 0.05;
      this.shake = Math.max(0, this.shake - dt * 2.5);
    }
    if (!me || me.alive) this.killZoom = 0;
    // Aim down sights: narrow the view by the weapon's zoom (on the tangent, so the
    // centre magnifies by exactly `zoom`), and slow the look speed to match.
    const zoom = me && me.alive ? adsZoom(me) : 1;
    this.aimScale = 1 / zoom;
    const baseFov = this.fov * (1 - 0.4 * this.killZoom * this.killZoom);
    const fov = zoom === 1 ? baseFov : (2 * Math.atan(Math.tan((baseFov * Math.PI) / 360) / zoom) * 180) / Math.PI;
    if (cam.fov !== fov) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();

    // Camera-following texel-snapped directional shadow frustum on open terrain maps (zero shadow swimming!)
    if (this.sunFollowOpen && this.sunLight && this.gl.shadowMap.enabled) {
      const texel = 112 / (TOUCH ? 1024 : 2048);
      const sx = Math.round(cam.position.x / texel) * texel;
      const sz = Math.round(cam.position.z / texel) * texel;
      this.sunLight.target.position.set(sx, 0, sz);
      this.sunLight.position.set(sx + this.sunDirOffset.x, this.sunDirOffset.y, sz + this.sunDirOffset.z);
      this.sunLight.target.updateMatrixWorld();
      this.sunLight.updateMatrixWorld();
    }

    this.skyline?.update(dt, this.time);
    // Rail Rifle optics: through the scope, no gun in the way.
    const gun = !!me && me.alive && me.vehicle < 0 && !(me.weapon === W.Rail && me.ads > 0.6);
    if (gun) this.updateViewmodel(me!, dt);
    if (this.post?.active) {
      const key = `${view.mode}:${view.id}`;
      if (key !== this.viewKey) this.post.cut();
      this.viewKey = key;
      this.post.render(dt, gun, this.aimScale);
      return;
    }
    this.gl.clear();
    this.gl.render(this.scene, cam);
    if (gun) {
      this.gl.clearDepth();
      this.gl.render(this.vmScene, this.vmCam);
    }
  }

  private updateViewmodel(me: Player, dt: number): void {
    if (me.weapon !== this.lastWeapon) {
      this.viewWeapons.forEach((v, i) => (v.group.visible = i === me.weapon));
      this.lastWeapon = me.weapon;
    }
    const vw = this.viewWeapons[me.weapon];
    const sp = Math.hypot(me.vel.x, me.vel.z);
    if (me.onGround) this.bobPhase += dt * sp * 1.1;
    // Aiming pulls the gun in to the centre line and steadies the bob.
    const ads = easeAds(me.ads);
    const bob = (me.onGround ? Math.min(1, sp / 9) : 0) * (1 - 0.85 * ads);
    this.recoil = Math.max(0, this.recoil - dt * 6);
    const switching = Math.max(0, me.switchT) / 0.22;
    const scramble = me.scrambleT > 0 ? (Math.random() - 0.5) * 0.02 : 0;
    // Pistol reload: dip the gun out of view and back.
    const reload = me.weapon === W.Pistol && me.reloadT > 0 ? Math.sin((1 - me.reloadT / PISTOL.reload) * Math.PI) : 0;
    // Blade: a quick slash across (alternating sides), or a straight thrust for the lunge.
    this.swingT += dt;
    let sx = 0;
    let sy = 0;
    let sz = 0;
    let rx = 0;
    let rz = 0;
    if (me.weapon === W.Blade && this.swingT < 0.3) {
      const u = this.swingT / 0.3;
      const arc = Math.sin(u * Math.PI);
      if (this.swingAlt) {
        sz = -0.22 * arc;
        sy = 0.04 * arc;
        rx = -0.25 * arc;
      } else {
        sx = -0.22 * this.swingSide * (u - 0.5) * 2;
        sy = 0.05 * arc;
        rz = 0.9 * this.swingSide * (u - 0.5);
        rx = -0.3 * arc;
      }
    }
    this.vmRoot.position.set(
      lerp(0.17, 0.0, ads) + Math.sin(this.bobPhase) * 0.012 * bob + scramble + sx,
      lerp(-0.17, -0.115, ads) + Math.abs(Math.cos(this.bobPhase)) * 0.012 * bob - switching * 0.3 - (me.onGround ? 0 : 0.02) + this.landDip * 0.2 - reload * 0.12 + sy,
      lerp(-0.36, -0.3, ads) + this.recoil * 0.06 * (1 - 0.5 * ads) + sz,
    );
    this.vmRoot.rotation.set(this.recoil * 0.12 + reload * 0.6 + rx, 0, rz);
    if (vw.glow && me.weapon === W.Pistol) {
      vw.glow.forEach((r, i) => ((r.material as THREE.MeshStandardMaterial).emissiveIntensity = me.reloadT > 0 ? 0.15 : i < Math.ceil((me.ammo[W.Pistol] / PISTOL.mag) * 4) ? 1.4 : 0.15));
    } else if (vw.glow) {
      vw.glow[0].scale.y = 1 + (me.lungeT > 0 ? 0.6 : 0) + Math.sin(this.time * 40) * 0.08;
    } else if (vw.glowMat) {
      // GLB art: one glow material. Pistol: dims with the magazine, dark while reloading. Blade: hums, flares on a lunge.
      const base = vw.glowBase ?? 1;
      vw.glowMat.emissiveIntensity =
        me.weapon === W.Pistol
          ? me.reloadT > 0
            ? base * 0.1
            : base * (0.25 + 0.75 * (me.ammo[W.Pistol] / PISTOL.mag))
          : Math.min(3, base * ((me.lungeT > 0 ? 1.8 : 1) + Math.sin(this.time * 40) * 0.1));
    }
    if (vw.loadLights) vw.loadLights.forEach((l, i) => ((l.material as THREE.MeshStandardMaterial).emissiveIntensity = i < me.load ? 3 : 0.1));
    // Rail Rifle: the charge lights fill up; full charge pulses. Mortar: sticky light on while one is out. SMG: ricochet brightens the glow.
    if (vw.chargeMats) vw.chargeMats.forEach((m, i) => (m.emissiveIntensity = me.railCharge * 4 > i + 0.5 ? (me.railCharge >= 1 ? 2.2 + Math.sin(this.time * 20) * 0.8 : 2.5) : 0.1));
    if (vw.stickyMat) vw.stickyMat.emissiveIntensity = this.world.projectiles.some((pr) => pr.kind === 'sticky' && pr.owner === me.id) ? 2.5 + Math.sin(this.time * 12) : 0.1;
    if (vw.glowMat && me.weapon === W.Smg) vw.glowMat.emissiveIntensity = (vw.glowBase ?? 1) * (me.ricochetT > 0 ? 2 : 1);
    if (vw.glowMat && me.weapon === W.Rail) vw.glowMat.emissiveIntensity = Math.min(3, (vw.glowBase ?? 1) * (1 + me.railCharge * 1.5));
    this.updateVmNade(me);
    this.muzzleT -= dt;
    this.muzzleFlash.visible = this.muzzleT > 0;
    if (this.muzzleFlash.visible) {
      vw.muzzle.getWorldPosition(this.muzzleFlash.position);
      this.muzzleFlash.material.rotation = Math.random() * Math.PI;
      this.muzzleFlash.scale.setScalar(me.weapon === W.Carbine ? 0.18 : me.weapon === W.Pistol || me.weapon === W.Smg ? 0.2 : 0.35);
    }
  }

  /** Rail trail: a bright core that lingers and a violet spiral of motes (gives the shooter away). */
  private railTrail(from: THREE.Vector3, to: THREE.Vector3, full: boolean): void {
    this.beam(from, to, 0xd8b0ff, full ? 0.07 : 0.05, full ? 1.4 : 1);
    const len = from.distanceTo(to);
    const dir = to.clone().sub(from).normalize();
    const side = new THREE.Vector3(0, 1, 0).cross(dir).normalize();
    if (side.lengthSq() < 0.01) side.set(1, 0, 0);
    const up = dir.clone().cross(side);
    const n = Math.min(90, Math.floor(len * 1.5));
    for (let i = 0; i < n; i++) {
      const t = (i / n) * len;
      const a = t * 2.2;
      const pos = from.clone().addScaledVector(dir, t).addScaledVector(side, Math.cos(a) * 0.12).addScaledVector(up, Math.sin(a) * 0.12);
      this.particle(pos, new THREE.Vector3(0, 0.15, 0), 0xa060ff, 1.2 + Math.random() * 0.6, 0.12, 0.3, { alpha: 0.6, drag: 0.5 });
    }
    this.flash(to, 0xb070ff, 12, 0.15);
  }

  private projectileMesh(kind: string): THREE.Object3D {
    if (kind === 'rocket') return this.rocketMesh();
    if (kind === 'emp') return this.empMesh();
    if (kind === 'shard' || kind === 'overload' || kind === 'haze') {
      const t = buildThrowable(kind === 'shard' ? T.Shard : kind === 'overload' ? T.Overload : T.Haze);
      t.root.scale.setScalar(1.4);
      const g = new THREE.Group();
      g.add(t.root);
      g.userData.light = t.light;
      return g;
    }
    // Arc Mortar charges: an electric-blue ball (stickies a little bigger, with a dark core).
    const g = new THREE.Group();
    const sticky = kind === 'sticky';
    g.add(new THREE.Mesh(sticky ? this.stickyGeo : this.mortarGeo, sticky ? this.stickyMat : this.mortarMat));
    const glow = new THREE.Sprite(this.mortarGlowMat);
    glow.scale.setScalar(sticky ? 0.5 : 0.7);
    g.add(glow);
    return g;
  }

  /** Planted Tripmines: the GLB (local +Y along the surface normal), blinking light, and the wire's laser. */
  private updateMines(): void {
    const live = this.liveMines;
    live.clear();
    for (const m of this.world.mines) {
      live.add(m.id);
      let v = this.mineMeshes.get(m.id);
      if (!v) {
        const t = buildThrowable(T.Mine);
        t.root.position.set(m.pos.x, m.pos.y, m.pos.z);
        t.root.quaternion.setFromUnitVectors(tmpUp, tmpP1.set(m.normal.x, m.normal.y, m.normal.z));
        t.root.scale.setScalar(1.3);
        this.scene.add(t.root);
        let laser: THREE.Mesh | null = null;
        if (m.wire) {
          tmpP1.set(m.pos.x, m.pos.y, m.pos.z);
          tmpP2.set(m.end.x, m.end.y, m.end.z);
          laser = new THREE.Mesh(
            this.unitBox,
            new THREE.MeshBasicMaterial({ color: TEAM_COLORS[m.team].light, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }),
          );
          laser.position.copy(tmpP1).add(tmpP2).multiplyScalar(0.5);
          laser.lookAt(tmpP2);
          laser.scale.set(0.012, 0.012, Math.max(0.01, tmpP1.distanceTo(tmpP2)));
          this.scene.add(laser);
        }
        v = { root: t.root, light: t.light, laser };
        this.mineMeshes.set(m.id, v);
      }
      const armed = this.world.time >= m.armAt;
      if (v.light) v.light.emissiveIntensity = armed ? (Math.sin(this.time * 6 + m.id) > 0.6 ? 3 : 0.3) : Math.sin(this.time * 25) > 0 ? 2 : 0.2;
      if (v.laser) (v.laser.material as THREE.MeshBasicMaterial).opacity = armed ? 0.55 + Math.sin(this.time * 9 + m.id) * 0.15 : 0.12;
    }
    for (const [id, v] of this.mineMeshes) {
      if (live.has(id)) continue;
      this.scene.remove(v.root);
      if (v.laser) {
        this.scene.remove(v.laser);
        (v.laser.material as THREE.Material).dispose();
      }
      this.mineMeshes.delete(id);
    }
  }

  /** Haze clouds: soft grey puffs that swell in, churn, and thin out at the end. Thermal optics see through them. */
  private updateClouds(thermal: boolean): void {
    const w = this.world;
    const live = this.liveClouds;
    live.clear();
    for (const c of w.clouds) {
      live.add(c.id);
      let v = this.cloudMeshes.get(c.id);
      if (!v) {
        const group = new THREE.Group();
        group.position.set(c.pos.x, c.pos.y, c.pos.z);
        const puffs: THREE.Sprite[] = [];
        const n = TOUCH ? 10 : 18;
        for (let i = 0; i < n; i++) {
          const mat = new THREE.SpriteMaterial({ map: this.dot, color: c.chaff ? 0x9aa4b8 : 0xa0a4a8, transparent: true, depthWrite: false, opacity: 0 });
          const s = new THREE.Sprite(mat);
          const a = Math.random() * Math.PI * 2;
          const r = Math.sqrt(Math.random()) * c.radius * 0.7;
          s.position.set(Math.cos(a) * r, 0.4 + Math.random() * c.radius * 0.8, Math.sin(a) * r);
          s.userData.base = s.position.clone();
          s.userData.size = c.radius * (0.9 + Math.random() * 0.6);
          group.add(s);
          puffs.push(s);
        }
        this.scene.add(group);
        v = { group, puffs };
        this.cloudMeshes.set(c.id, v);
      }
      const age = w.time - c.born;
      const left = c.until - w.time;
      const k = Math.min(1, age / 0.6) * Math.min(1, left / 1.5);
      v.puffs.forEach((s, i) => {
        const b = s.userData.base as THREE.Vector3;
        s.position.set(b.x + Math.sin(this.time * 0.4 + i) * 0.4, b.y + Math.sin(this.time * 0.3 + i * 2) * 0.2, b.z + Math.cos(this.time * 0.35 + i) * 0.4);
        s.scale.setScalar((s.userData.size as number) * (0.5 + 0.5 * Math.min(1, age / 0.8)));
        (s.material as THREE.SpriteMaterial).opacity = k * (thermal ? 0.08 : 0.82);
      });
      if (c.chaff && Math.random() < 0.5) {
        const p = new THREE.Vector3(c.pos.x + (Math.random() - 0.5) * c.radius * 1.4, c.pos.y + Math.random() * c.radius, c.pos.z + (Math.random() - 0.5) * c.radius * 1.4);
        this.particle(p, new THREE.Vector3(0, -0.3, 0), 0xd8e8ff, 0.3, 0.06, 0.02);
      }
    }
    for (const [id, v] of this.cloudMeshes) {
      if (live.has(id)) continue;
      this.scene.remove(v.group);
      for (const s of v.puffs) s.material.dispose();
      this.cloudMeshes.delete(id);
    }
  }

  /** The grenade in your left hand while you cook it. */
  private updateVmNade(me: Player): void {
    const cooking = me.cookT >= 0 && me.nade >= 0;
    if (cooking && (!this.vmNade || this.vmNade.kind !== me.nade)) {
      if (this.vmNade) this.vmRoot.remove(this.vmNade.root);
      const t = buildThrowable(me.nade);
      t.root.scale.setScalar(me.nade === T.Mine ? 0.9 : 1.1);
      this.vmNade = { kind: me.nade, root: t.root, light: t.light };
      this.vmRoot.add(t.root);
    }
    if (!this.vmNade) return;
    this.vmNade.root.visible = cooking;
    if (!cooking) return;
    // Low on the left, rising into view as you wind up (vmRoot sits right of centre).
    this.vmNade.root.position.set(-0.6, -0.16 + Math.min(1, me.cookT * 6) * 0.08, -0.08);
    const fuse = me.nade === T.Shard ? THROW.shard.fuse : me.nade === T.Overload ? THROW.overload.fuse : 0;
    const urgency = fuse > 0 ? Math.min(1, me.cookT / fuse) : 0;
    if (this.vmNade.light) this.vmNade.light.emissiveIntensity = Math.sin(this.time * (8 + urgency * 40)) > 0 ? 3 : 0.2;
  }

  private rocketMesh(): THREE.Object3D {
    const g = new THREE.Group();
    const body = new THREE.Mesh(this.rocketGeo, this.rocketMat);
    body.rotation.x = Math.PI / 2;
    g.add(body);
    const glow = new THREE.Sprite(this.rocketGlowMat);
    glow.scale.setScalar(0.6);
    glow.position.z = 0.3;
    g.add(glow);
    return g;
  }

  private empMesh(): THREE.Object3D {
    const g = new THREE.Group();
    g.add(new THREE.Mesh(this.empGeo, this.empMat));
    const glow = new THREE.Sprite(this.empGlowMat);
    glow.scale.setScalar(0.7);
    g.add(glow);
    return g;
  }

  private stepEffects(dt: number): void {
    this.marks.update(dt);
    this.sparks.update(dt);
    this.waves.update(dt);
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        p.sprite.visible = false;
        this.particles[i] = this.particles[this.particles.length - 1];
        this.particles.pop();
        this.freeParticles.push(p);
        continue;
      }
      const t = 1 - p.life / p.max;
      p.vel.y -= p.gravity * dt;
      p.vel.multiplyScalar(Math.max(0, 1 - p.drag * dt));
      p.sprite.position.addScaledVector(p.vel, dt);
      p.sprite.scale.setScalar(lerp(p.s0, p.s1, t));
      p.mat.opacity = p.alpha * (1 - t);
    }
    for (const b of this.beams) {
      if (b.life <= 0) continue;
      b.life -= dt;
      b.mat.opacity = Math.max(0, b.life / b.max);
      if (b.life <= 0) b.mesh.visible = false;
    }
    for (const f of this.flashLights) {
      f.life = Math.max(0, f.life - dt);
      f.light.intensity = f.peak * (f.life / f.max);
    }
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i];
      d.life -= dt;
      d.vel.y -= 20 * dt;
      d.mesh.position.addScaledVector(d.vel, dt);
      if (d.mesh.position.y < d.floor + 0.08) {
        d.mesh.position.y = d.floor + 0.08;
        d.vel.y = Math.abs(d.vel.y) * 0.3;
        d.vel.x *= 0.6;
        d.vel.z *= 0.6;
        d.spin.multiplyScalar(0.6);
      }
      d.mesh.rotation.x += d.spin.x * dt;
      d.mesh.rotation.y += d.spin.y * dt;
      d.mesh.rotation.z += d.spin.z * dt;
      if (d.life < 1) {
        const s = Math.max(0.01, d.life);
        d.mesh.scale.set(d.sx * s, d.sy * s, d.sz * s);
      }
      if (d.life <= 0) {
        this.scene.remove(d.mesh);
        this.debris.splice(i, 1);
      }
    }
  }
}

function wrapA(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

/**
 * Bake a group of static models into one mesh per material (and shadow
 * setting), in world space. Geometry is copied, so the result owns it.
 */
function mergeByMaterial(group: THREE.Object3D): THREE.Mesh[] {
  group.updateMatrixWorld(true);
  const buckets = new Map<string, { mat: THREE.Material; cast: boolean; geos: THREE.BufferGeometry[] }>();
  group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || Array.isArray(m.material)) return;
    const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
    for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
    if (!g.getAttribute('uv')) return;
    g.applyMatrix4(m.matrixWorld);
    const key = `${m.material.uuid}:${m.castShadow}`;
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = { mat: m.material, cast: m.castShadow, geos: [] }));
    b.geos.push(g);
  });
  const out: THREE.Mesh[] = [];
  for (const b of buckets.values()) {
    const geo = mergeGeometries(b.geos);
    for (const g of b.geos) g.dispose();
    if (!geo) continue;
    const mesh = new THREE.Mesh(geo, b.mat);
    mesh.castShadow = b.cast;
    mesh.receiveShadow = true;
    mesh.userData.sharedMaterial = true; // the GLB's: dispose the merged geometry only
    out.push(mesh);
  }
  return out;
}

/**
 * Wrap a model (turned by `yaw`, a multiple of 90°) in a group scaled and moved
 * so its bounding box fills min..max exactly: dressing that matches a collision box.
 */
function fitInto(model: THREE.Object3D, min: { x: number; y: number; z: number }, max: { x: number; y: number; z: number }, yaw: number): THREE.Group {
  const holder = new THREE.Group();
  model.rotation.y = yaw;
  holder.add(model);
  holder.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(model);
  const size = bb.getSize(new THREE.Vector3());
  holder.scale.set((max.x - min.x) / size.x, (max.y - min.y) / size.y, (max.z - min.z) / size.z);
  holder.position.set(min.x - bb.min.x * holder.scale.x, min.y - bb.min.y * holder.scale.y, min.z - bb.min.z * holder.scale.z);
  return holder;
}

/** Box geometry with UVs in world metres, so textures tile evenly across boxes. */
/** Floor extent and wall top of a map (cached per map). */
type Bounds = { minX: number; maxX: number; minZ: number; maxZ: number; top: number; bottom: number };
const boundsCache = new WeakMap<GameMap, Bounds>();
function mapBounds(map: GameMap): Bounds {
  let r = boundsCache.get(map);
  if (!r) {
    r = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity, top: 0, bottom: 0 };
    const t = map.terrain;
    if (t) {
      // Open ground: the grid is the floor; structures sit on it, so the top is the highest of either.
      r.minX = t.x0;
      r.maxX = t.x0 + (t.nx - 1) * t.cell;
      r.minZ = t.z0;
      r.maxZ = t.z0 + (t.nz - 1) * t.cell;
      r.top = terrainMax(t) + 6;
      r.bottom = Math.min(...t.h);
      for (const b of map.boxes) if (b.kind !== 'wall' || !isTerrainEdge(map, b)) r.top = Math.max(r.top, b.max.y);
      boundsCache.set(map, r);
      return r;
    }
    for (const b of map.boxes) {
      if (b.kind === 'floor') {
        r.minX = Math.min(r.minX, b.min.x);
        r.maxX = Math.max(r.maxX, b.max.x);
        r.minZ = Math.min(r.minZ, b.min.z);
        r.maxZ = Math.max(r.maxZ, b.max.z);
      } else if (b.kind === 'wall') r.top = Math.max(r.top, b.max.y);
    }
    boundsCache.set(map, r);
  }
  return r;
}

/** A boundary wall of a terrain map (at or beyond the grid's edge): collision only, never drawn. */
function isTerrainEdge(map: GameMap, b: MapBox): boolean {
  const t = map.terrain;
  if (!t || b.kind !== 'wall') return false;
  const x1 = t.x0 + (t.nx - 1) * t.cell;
  const z1 = t.z0 + (t.nz - 1) * t.cell;
  return b.max.x <= t.x0 + 0.01 || b.min.x >= x1 - 0.01 || b.max.z <= t.z0 + 0.01 || b.min.z >= z1 - 0.01;
}

/**
 * The ground mesh: one vertex per sample, plus a skirt of rising slopes past the
 * edge so the valley walls hide the (invisible) boundary. Vertex colours tint a
 * grit texture: ochre tailings on the flats, dark wet silt down low, bare rock
 * grey on the steep bits, a paler dust on the crests.
 */
function terrainMesh(t: Terrain): THREE.Mesh {
  const SK = 12; // skirt cells each side
  const nx = t.nx + SK * 2;
  const nz = t.nz + SK * 2;
  const pos = new Float32Array(nx * nz * 3);
  const col = new Float32Array(nx * nz * 3);
  const uv = new Float32Array(nx * nz * 2);
  const x1 = t.x0 + (t.nx - 1) * t.cell;
  const z1 = t.z0 + (t.nz - 1) * t.cell;
  const hash = (a: number, b: number) => {
    const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  for (let iz = 0; iz < nz; iz++)
    for (let ix = 0; ix < nx; ix++) {
      const x = t.x0 + (ix - SK) * t.cell;
      const z = t.z0 + (iz - SK) * t.cell;
      let y = heightAt(t, x, z);
      // Past the edge, climb: a steepening wall of spoil with some lumps.
      const out = Math.hypot(Math.max(0, t.x0 - x, x - x1), Math.max(0, t.z0 - z, z - z1));
      if (out > 0) y += out ** 1.35 * 0.45 + hash(ix, iz) * Math.min(out, 12) * 0.25;
      const i = iz * nx + ix;
      pos[i * 3] = x;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = z;
      uv[i * 2] = x / 8;
      uv[i * 2 + 1] = z / 8;
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  const idx: number[] = [];
  for (let iz = 0; iz < nz - 1; iz++)
    for (let ix = 0; ix < nx - 1; ix++) {
      const a = iz * nx + ix;
      idx.push(a, a + nx, a + 1, a + 1, a + nx, a + nx + 1);
    }
  g.setIndex(idx);
  g.computeVertexNormals();
  const nrm = g.getAttribute('normal') as THREE.BufferAttribute;
  const tail = new THREE.Color(0x9a8064);
  const silt = new THREE.Color(0x4a4038);
  const rock = new THREE.Color(0x6e6862);
  const dust = new THREE.Color(0xb4a68e);
  const c = new THREE.Color();
  const lo = Math.min(...t.h);
  const hi = terrainMax(t);
  for (let i = 0; i < nx * nz; i++) {
    const y = pos[i * 3 + 1];
    const up = nrm.getY(i);
    const n = hash(pos[i * 3] * 0.21, pos[i * 3 + 2] * 0.17);
    c.copy(tail);
    const low = 1 - Math.min(1, Math.max(0, (y - lo) / 3)); // bottom 3 m: wet silt
    c.lerp(silt, low * 0.85);
    const crest = Math.min(1, Math.max(0, (y - (lo + hi) * 0.55) / Math.max(1, hi - lo) * 2));
    c.lerp(dust, crest * 0.6);
    const steep = Math.min(1, Math.max(0, (0.9 - up) / 0.2)); // ~25°+ goes to rock
    c.lerp(rock, steep);
    c.multiplyScalar(0.88 + n * 0.24);
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const tMat = new THREE.MeshStandardMaterial({ map: ground(), vertexColors: true, roughness: 0.94, metalness: 0.04 });
  // Render Lab stochastic 3-tap Hex-Tiling + wet-silt basin puddles & Fresnel sky sheen (eliminates 8 m grid tiling!)
  tMat.onBeforeCompile = (sh) => {
    sh.uniforms.uBasinLo = { value: lo };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTerWorld;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTerWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uBasinLo;
varying vec3 vTerWorld;
vec2 _tHexHash(vec2 p) {
  vec2 q = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
  return fract(sin(q) * 43758.5453);
}
vec4 _tSampleHex(sampler2D tex, vec2 uv) {
  vec2 ddx = dFdx(uv);
  vec2 ddy = dFdy(uv);
  const mat2 skew = mat2(1.0, 0.0, -0.57735027, 1.15470054);
  vec2 s = skew * (uv * 3.4641016);
  vec2 cell = floor(s);
  vec2 f = fract(s);
  vec2 v1, v2, v3;
  vec3 w;
  if (f.x > f.y) { v1 = cell; v2 = cell + vec2(1.0, 0.0); v3 = cell + vec2(1.0, 1.0); w = vec3(1.0 - f.x, f.x - f.y, f.y); }
  else { v1 = cell; v2 = cell + vec2(0.0, 1.0); v3 = cell + vec2(1.0, 1.0); w = vec3(1.0 - f.y, f.y - f.x, f.x); }
  w = pow(w, vec3(7.0));
  w /= max(w.x + w.y + w.z, 1e-5);
  return textureGrad(tex, uv + _tHexHash(v1), ddx, ddy) * w.x
       + textureGrad(tex, uv + _tHexHash(v2), ddx, ddy) * w.y
       + textureGrad(tex, uv + _tHexHash(v3), ddx, ddy) * w.z;
}
float _tWetSilt() {
  float h = clamp(1.0 - (vTerWorld.y - uBasinLo) / 2.8, 0.0, 1.0);
  float p = sin(vTerWorld.x * 0.17 + cos(vTerWorld.z * 0.13) * 1.4) * sin(vTerWorld.z * 0.19 - sin(vTerWorld.x * 0.11));
  return h * smoothstep(0.05, 0.55, p * 0.5 + 0.5);
}`,
      )
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
  vec4 sampledDiffuseColor = _tSampleHex(map, vMapUv);
  float tWet = _tWetSilt();
  sampledDiffuseColor.rgb *= mix(1.0, 0.62, tWet);
  diffuseColor *= sampledDiffuseColor;
#endif`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
float tWetR = _tWetSilt();
vec3 tDndu = dFdx(vNormal);
vec3 tDndv = dFdy(vNormal);
float tSpecAa = min(0.44 * (dot(tDndu, tDndu) + dot(tDndv, tDndv)), 0.18);
float tBaseR = mix(roughnessFactor, 0.14, tWetR);
roughnessFactor = sqrt(clamp(tBaseR * tBaseR + tSpecAa, 0.015, 1.0));`,
      );
  };
  tMat.customProgramCacheKey = () => 'tether-terrain-hex-wet';
  const m = new THREE.Mesh(g, tMat);
  m.receiveShadow = true;
  m.castShadow = true;
  return m;
}

/** Vertices start..start+count of a non-indexed geometry (position, normal, uv). */
function sliceGeometry(g: THREE.BufferGeometry, start: number, count: number): THREE.BufferGeometry {
  const out = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'uv']) {
    const a = g.getAttribute(name) as THREE.BufferAttribute;
    out.setAttribute(name, new THREE.BufferAttribute((a.array as Float32Array).slice(start * a.itemSize, (start + count) * a.itemSize), a.itemSize));
  }
  return out;
}

/** Concatenate non-indexed geometries with position, normal and uv. */
function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const out = new THREE.BufferGeometry();
  for (const [name, size] of [
    ['position', 3],
    ['normal', 3],
    ['uv', 2],
  ] as const) {
    let n = 0;
    for (const p of parts) n += p.getAttribute(name).array.length;
    const arr = new Float32Array(n);
    let o = 0;
    for (const p of parts) {
      const a = p.getAttribute(name).array as Float32Array;
      arr.set(a, o);
      o += a.length;
    }
    out.setAttribute(name, new THREE.BufferAttribute(arr, size));
  }
  out.computeBoundingSphere();
  return out;
}

function boxGeometry(b: MapBox): THREE.BoxGeometry {
  const sx = b.max.x - b.min.x;
  const sy = b.max.y - b.min.y;
  const sz = b.max.z - b.min.z;
  const g = new THREE.BoxGeometry(sx, sy, sz);
  const cx = (b.min.x + b.max.x) / 2;
  const cy = (b.min.y + b.max.y) / 2;
  const cz = (b.min.z + b.max.z) / 2;
  g.translate(cx, cy, cz);
  const pos = g.getAttribute('position');
  const nor = g.getAttribute('normal');
  const uv = g.getAttribute('uv');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const nx = Math.abs(nor.getX(i));
    const ny = Math.abs(nor.getY(i));
    if (nx > 0.5) uv.setXY(i, z, y);
    else if (ny > 0.5) uv.setXY(i, x, z);
    else uv.setXY(i, x, y);
  }
  uv.needsUpdate = true;
  return g;
}
