// The Blender-built art (public/assets/*.glb, see docs/ASSETS.md), loaded once
// and cloned per use. Everything that uses it has a grey-box fallback in
// models.ts, so the game runs (and the Renderer builds) before or without it:
// the Renderer swaps the art in when loadArt() resolves.
// `?art=box` keeps the grey-box models (comparisons, very slow devices).

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

/** Every GLB the game uses (file names in public/assets/ without .glb). */
export const ART_FILES = [
  'frame_union',
  'frame_company',
  'vm_pulse_carbine',
  'vm_scatter_cannon',
  'vm_hydra_launcher',
  'vm_coil_pistol',
  'vm_arc_blade',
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
  'prop_barrel',
  'prop_barrel_rusty',
] as const;
export type ArtName = (typeof ART_FILES)[number];

const scenes = new Map<string, THREE.Object3D>();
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
  loading = Promise.all(
    ART_FILES.map((n) =>
      loader.loadAsync(`${base}${n}.glb`).then(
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
  ).then(() => {
    ready = true;
  });
  return loading;
}

/**
 * A fresh copy of a loaded model (null if it isn't loaded). Geometry and
 * textures are shared; materials are shared too unless `ownMaterials`, which
 * gives this copy its own (needed to tint, flash or pulse one instance).
 */
export function art(name: ArtName, ownMaterials = false): THREE.Object3D | null {
  const src = scenes.get(name);
  if (!src) return null;
  const root = src.clone(true);
  if (ownMaterials) {
    const copies = new Map<THREE.Material, THREE.Material>();
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const one = (mat: THREE.Material) => {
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
