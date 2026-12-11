// The Blender-built art (public/assets/*.glb, see docs/ASSETS.md), loaded once
// and cloned per use. Everything that uses it has a grey-box fallback in
// models.ts, so the game runs (and the Renderer builds) before or without it:
// the Renderer swaps the art in when loadArt() resolves.
// `?art=box` keeps the grey-box models (comparisons, very slow devices).

declare const __VERSION__: string;

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { loadKit, type Kit } from '../kit/dress.ts';

/** Every GLB the game uses (file names in public/assets/ without .glb). */
export const ART_FILES = [
  'frame_union',
  'frame_company',
  'vm_pulse_carbine',
  'vm_scatter_cannon',
  'vm_hydra_launcher',
  'vm_coil_pistol',
  'vm_arc_blade',
  'vm_flechette_smg',
  'vm_rail_rifle',
  'vm_arc_mortar',
  'grenade_shard',
  'grenade_overload',
  'grenade_haze',
  'tripmine',
  'pickup_rail',
  'pickup_mortar',
  'pickup_health',
  'pickup_armour',
  'pickup_plating',
  'pickup_shield',
  'pickup_hydra',
  'pickup_ammo',
  'prop_jump_pad',
  'prop_tether_pod_union',
  'prop_tether_pod_company',
  'prop_banner_union',
  'prop_sign_company',
  'prop_floodlight',
  'prop_ore_cart',
] as const;
export type ArtName = (typeof ART_FILES)[number];

const scenes = new Map<string, THREE.Object3D>();
let kit: Kit | null = null;
let loading: Promise<void> | null = null;
let ready = false;

function disabled(): boolean {
  return typeof location !== 'undefined' && new URLSearchParams(location.search).get('art') === 'box';
}

/** True once loadArt() has finished (whatever loaded; missing files fall back to boxes). */
export function artReady(): boolean {
  return ready;
}

/** Load every GLB once (later calls share the promise). Never rejects. */
export function loadArt(): Promise<void> {
  if (loading) return loading;
  if (disabled()) {
    ready = true;
    return (loading = Promise.resolve());
  }
  const loader = new GLTFLoader();
  const base = `${import.meta.env.BASE_URL}assets/`;
  // The map kit (baked surfaces + edge trims, src/kit/dress.ts): half-resolution
  // textures on touch devices. `?kit=0` keeps the old box textures.
  const kitOff = new URLSearchParams(location.search).get('kit') === '0';
  const coarse = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
  const kitLoad = kitOff
    ? Promise.resolve()
    : loadKit({ half: coarse }).then(
        (k) => void (kit = k),
        (e) => console.warn('art: map kit failed to load, using the box textures', e),
      );
  loading = Promise.all([
    kitLoad,
    ...ART_FILES.map((n) =>
      // ?v= ties the cache to the release: an updated GLB never meets a stale cached copy.
      loader.loadAsync(`${base}${n}.glb?v=${__VERSION__}`).then(
        (g) => {
          g.scene.traverse((o) => {
            const m = o as THREE.Mesh;
            if (!m.isMesh) return;
            m.castShadow = true;
            m.receiveShadow = true;
            // Decals and banners are one-sided quads: keep them out of the shadow map.
            const mat = m.material as THREE.Material;
            if (mat.transparent || /^(decal|banner|sign_face)/.test(mat.name)) m.castShadow = false;
          });
          scenes.set(n, g.scene);
        },
        (e) => console.warn(`art: ${n}.glb failed to load, using the grey-box stand-in`, e),
      ),
    ),
  ]).then(() => {
    ready = true;
  });
  return loading;
}

/** The loaded map kit (null before loadArt() finishes, with `?art=box` / `?kit=0`, or if it failed). */
export function mapKit(): Kit | null {
  return kit;
}

/**
 * A fresh copy of a loaded model (null if it isn't loaded). Geometry and
 * textures are shared; materials are shared too unless `ownMaterials`:
 * `true` clones every material, or pass a list of material names to clone only those.
 */
export function art(name: ArtName, ownMaterials: boolean | readonly string[] = false): THREE.Object3D | null {
  const src = scenes.get(name);
  if (!src) return null;
  const root = src.clone(true);
  if (ownMaterials) {
    const filter = Array.isArray(ownMaterials) ? new Set(ownMaterials) : null;
    const copies = new Map<THREE.Material, THREE.Material>();
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const one = (mat: THREE.Material) => {
        if (filter && !filter.has(mat.name)) return mat;
        let c = copies.get(mat);
        if (!c) copies.set(mat, (c = mat.clone()));
        return c;
      };
      m.material = Array.isArray(m.material) ? m.material.map(one) : one(m.material);
    });
  }
  return root;
}

/** Every material in a model with this name (after `art(..., true)` they belong to that copy). */
export function materialsNamed(root: THREE.Object3D, name: string): THREE.MeshStandardMaterial[] {
  const out = new Set<THREE.MeshStandardMaterial>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) if (mat.name === name) out.add(mat as THREE.MeshStandardMaterial);
  });
  return [...out];
}
