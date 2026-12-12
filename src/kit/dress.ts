// Map dressing with the Blender kit: skins every sim box with baked surface
// sets (albedo + normal + ORM, tiled in metres) and instances trim pieces along
// exposed edges. Visual only; the sim never sees any of it. Works for any map,
// including ones drawn in the map designer, because it reads only box kinds,
// teams and geometry.
//
// Not wired into the game yet: kit-demo.html uses it. To adopt it, the renderer
// can replace its box-building loop with `scene.add(dressMap(map, await loadKit()))`
// (see docs/ASSETS.md).

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BoxKind, GameMap, MapBox } from '../sim/map.ts';

export interface SurfaceInfo {
  tile: number;
  tint: boolean;
}
export interface PieceInfo {
  length: number;
  stretch: 'x' | 'y' | null;
  note: string;
}
export interface Kit {
  surfaces: Record<string, { info: SurfaceInfo; albedo: THREE.Texture; normal: THREE.Texture; orm: THREE.Texture }>;
  pieces: Record<string, { geometry: THREE.BufferGeometry; material: THREE.Material | THREE.Material[]; info: PieceInfo }>;
}

export interface LoadOptions {
  /** Half-resolution surface textures (tex/half/: ~0.8 MB instead of ~2.2 MB), for phones / slow GPUs. */
  half?: boolean;
  base?: string;
}

/** Load surfaces.json + textures and kit.glb (+ kit.json) from public/assets/. */
export async function loadKit(opts: LoadOptions = {}): Promise<Kit> {
  const base = opts.base ?? import.meta.env.BASE_URL + 'assets/';
  const texDir = opts.half ? 'tex/half/' : 'tex/';
  const [surfMeta, pieceMeta, gltf] = await Promise.all([
    fetch(base + 'tex/surfaces.json').then((r) => r.json() as Promise<Record<string, SurfaceInfo>>),
    fetch(base + 'kit.json').then((r) => r.json() as Promise<Record<string, PieceInfo>>),
    new GLTFLoader().loadAsync(base + 'kit.glb'),
  ]);
  const loader = new THREE.TextureLoader();
  const tex = async (name: string, srgb: boolean, tile: number) => {
    const t = await loader.loadAsync(`${base}${texDir}${name}.jpg`);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(1 / tile, 1 / tile);
    t.anisotropy = opts.half ? 2 : 4;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  const surfaces: Kit['surfaces'] = {};
  await Promise.all(
    Object.entries(surfMeta).map(async ([name, info]) => {
      const [albedo, normal, orm] = await Promise.all([
        tex(`${name}_albedo`, true, info.tile),
        tex(`${name}_normal`, false, info.tile),
        tex(`${name}_orm`, false, info.tile),
      ]);
      surfaces[name] = { info, albedo, normal, orm };
    }),
  );
  const pieces: Kit['pieces'] = {};
  gltf.scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && pieceMeta[m.name]) {
      // glTF splits multi-material meshes into a group of primitives: keep the first-level mesh.
      pieces[m.name] = { geometry: m.geometry, material: m.material, info: pieceMeta[m.name] };
    } else if (o.type === 'Group' && pieceMeta[o.name]) {
      const parts = o.children.filter((c) => (c as THREE.Mesh).isMesh) as THREE.Mesh[];
      const geo = mergeGeometries(parts.map((p) => p.geometry.clone().applyMatrix4(p.matrix)), true);
      if (geo) pieces[o.name] = { geometry: geo, material: parts.map((p) => p.material as THREE.Material), info: pieceMeta[o.name] };
    }
  });
  return { surfaces, pieces };
}

// ------------------------------------------------------------------ surfaces

type Face = 'top' | 'side' | 'bottom';
interface Look {
  surface: string;
  tint?: number;
}

/** Kind -> surface per face. `team` boxes tint their sides with the team colour. */
const LOOKS: Record<BoxKind, Partial<Record<Face, Look>> & { side: Look }> = {
  floor: { side: { surface: 'concrete' } },
  wall: { side: { surface: 'cladding', tint: 0x8d9094 } },
  deck: { top: { surface: 'tread' }, side: { surface: 'plate', tint: 0x7d8288 } },
  step: { top: { surface: 'tread' }, side: { surface: 'plate', tint: 0x7d8288 } },
  tower: { top: { surface: 'concrete' }, side: { surface: 'plate', tint: 0x9a9890 } },
  catwalk: { top: { surface: 'grating' }, bottom: { surface: 'grating' }, side: { surface: 'plate', tint: 0x7d8288 } },
  crate: { side: { surface: 'corrugated', tint: 0x9c4a24 } },
  pillar: { side: { surface: 'plate', tint: 0x6a6e74 } },
  cover: { side: { surface: 'concrete', tint: 0xb8b4aa } },
  hauler: { top: { surface: 'concrete', tint: 0x5a4c40 }, side: { surface: 'corrugated', tint: 0x7a4e26 } },
  tank: { top: { surface: 'plate', tint: 0x8a8e92 }, side: { surface: 'tank', tint: 0x8a8e92 } },
  roof: { top: { surface: 'tread' }, side: { surface: 'cladding', tint: 0x8d9094 } },
  door: { side: { surface: 'plate', tint: 0x3a3d42 } },
  // Attack/defend: rock shelves and berms, the shield generator housing, the control console.
  rock: { top: { surface: 'concrete', tint: 0x7a6a5a }, side: { surface: 'concrete', tint: 0x5e5046 } },
  generator: { top: { surface: 'plate', tint: 0x4a5058 }, side: { surface: 'tank', tint: 0x5a6068 } },
  console: { top: { surface: 'plate', tint: 0x2e3136 }, side: { surface: 'plate', tint: 0x3a3d42 } },
  tube: { top: { surface: 'plate', tint: 0x4a5058 }, side: { surface: 'tank', tint: 0x6a7078 } },
  turret: { top: { surface: 'plate', tint: 0x3a3d42 }, side: { surface: 'plate', tint: 0x4a5058 } },
  relay: { top: { surface: 'plate', tint: 0x3a3d42 }, side: { surface: 'plate', tint: 0x50565e } },
  // Drawn by the renderer as a glowing pool (render.ts buildSlag); dressMap skips it.
  slag: { side: { surface: 'concrete', tint: 0x302018 } },
};
const CRATE_TINTS = [0x9c4a24, 0x2f6b6b, 0xa8861e, 0x5b6b2a, 0x8a8d90];
/** Team plate tints (Local 9 blue, Cassius Ore white): a bit darker than the frames' plates. */
const TEAM_TINT = [0x5a80c4, 0xd0cdc4];

function surfaceMaterial(kit: Kit, look: Look, cache: Map<string, THREE.MeshStandardMaterial>): THREE.MeshStandardMaterial {
  const key = `${look.surface}:${look.tint ?? 'none'}`;
  let m = cache.get(key);
  if (!m) {
    const s = kit.surfaces[look.surface];
    m = new THREE.MeshStandardMaterial({
      name: key,
      map: s.albedo,
      normalMap: s.normal,
      aoMap: s.orm,
      aoMapIntensity: 0.8,
      roughnessMap: s.orm,
      metalnessMap: s.orm,
      // The ORM channels carry the actual values; these scale them.
      roughness: 1,
      metalness: 0.35,
      color: look.tint !== undefined && s.info.tint ? look.tint : 0xffffff,
    });
    if (look.tint !== undefined && !s.info.tint) m.color.setHex(look.tint).lerp(new THREE.Color(1, 1, 1), 0.4);
    addMacroVariation(m);
    cache.set(key, m);
  }
  return m;
}

let kitNoiseTex: THREE.DataTexture | null = null;
/** Tileable 64×64 RG8 noise texture (G is R shifted by (17, 37) for 1-fetch 3D smooth value noise). */
function getKitNoiseTexture(): THREE.DataTexture {
  if (kitNoiseTex) return kitNoiseTex;
  const N = 64;
  const r = new Uint8Array(N * N);
  let seed = 0x9e3779b9;
  for (let i = 0; i < N * N; i++) {
    seed = Math.imul(seed ^ (seed >>> 15), 2246822519);
    seed = Math.imul(seed ^ (seed >>> 13), 3266489917);
    r[i] = ((seed ^ (seed >>> 16)) >>> 24) & 255;
  }
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const i = (y * N + x) * 4;
      data[i] = r[y * N + x];
      data[i + 1] = r[((y + 37) & 63) * N + ((x + 17) & 63)];
      data[i + 2] = 0;
      data[i + 3] = 255;
    }
  }
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  kitNoiseTex = t;
  return t;
}

/**
 * Large-scale variation so tiled surfaces don't repeat visibly: slow world-space
 * 3D value noise backed by a 64×64 tileable noise texture (two octaves, ~9 m and ~31 m)
 * darkens and warms the albedo by up to ~20% and roughens grimy patches.
 */
function addMacroVariation(m: THREE.MeshStandardMaterial): void {
  const noiseTex = getKitNoiseTexture();
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uKitNoise = { value: noiseTex };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vKitWorld;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvKitWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform sampler2D uKitNoise;
varying vec3 vKitWorld;
float kitNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  vec2 uv = (i.xy + vec2(17.0, 37.0) * i.z + f.xy + 0.5) / 64.0;
  vec2 rg = texture2D(uKitNoise, uv).rg;
  return mix(rg.r, rg.g, f.z);
}
float kitMacro() { return kitNoise(vKitWorld / 9.0) * 0.6 + kitNoise(vKitWorld / 31.0 + 7.3) * 0.4; }`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
float kitM = kitMacro();
diffuseColor.rgb *= mix(vec3(0.78, 0.76, 0.74), vec3(1.06, 1.05, 1.03), smoothstep(0.2, 0.8, kitM));`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
// Kaplanyan (SIGGRAPH 2016) screen-space geometric curvature Specular AA — kills grazing shimmer on grating & steel!
vec3 kitDndu = dFdx(vNormal);
vec3 kitDndv = dFdy(vNormal);
float kitVar = 0.22 * (dot(kitDndu, kitDndu) + dot(kitDndv, kitDndv));
float kitR = clamp(roughnessFactor + (0.5 - kitM) * 0.15, 0.04, 1.0);
roughnessFactor = sqrt(clamp(kitR * kitR + min(2.0 * kitVar, 0.18), 0.002, 1.0));`,
      );
  };
  m.customProgramCacheKey = () => 'kit-macro-tex';
}

/** Box geometry with world-metre UVs, the same mapping as render.ts boxGeometry(). */
function boxGeo(b: MapBox): THREE.BufferGeometry {
  const sx = b.max.x - b.min.x;
  const sy = b.max.y - b.min.y;
  const sz = b.max.z - b.min.z;
  const g = new THREE.BoxGeometry(sx, sy, sz);
  g.translate((b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, (b.min.z + b.max.z) / 2);
  const pos = g.getAttribute('position');
  const nor = g.getAttribute('normal');
  const uv = g.getAttribute('uv');
  for (let i = 0; i < pos.count; i++) {
    const nx = Math.abs(nor.getX(i));
    const ny = Math.abs(nor.getY(i));
    if (nx > 0.5) uv.setXY(i, pos.getZ(i), pos.getY(i));
    else if (ny > 0.5) uv.setXY(i, pos.getX(i), pos.getZ(i));
    else uv.setXY(i, pos.getX(i), pos.getY(i));
  }
  return g;
}

// ------------------------------------------------------------------ trims

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

class Placer {
  mats = new Map<string, THREE.Matrix4[]>();
  constructor(private boxes: MapBox[]) {}

  /** Inside any box (tiny tolerance so touching faces count as covered). */
  solid(p: THREE.Vector3, ignore?: MapBox): boolean {
    const e = 0.02;
    for (const b of this.boxes) {
      if (b === ignore) continue;
      if (p.x > b.min.x - e && p.x < b.max.x + e && p.y > b.min.y - e && p.y < b.max.y + e && p.z > b.min.z - e && p.z < b.max.z + e) return true;
    }
    return false;
  }

  /** Piece frame: local +X along d, +Z outward n, +Y = n x d; scale (sx, sy) before. */
  put(name: string, origin: THREE.Vector3, d: THREE.Vector3, n: THREE.Vector3, sx = 1, sy = 1): void {
    const y = new THREE.Vector3().crossVectors(n, d);
    const m = new THREE.Matrix4().makeBasis(d, y, n).setPosition(origin);
    if (sx !== 1 || sy !== 1) m.multiply(new THREE.Matrix4().makeScale(sx, sy, 1));
    let list = this.mats.get(name);
    if (!list) this.mats.set(name, (list = []));
    list.push(m);
  }

  /**
   * Repeat a piece of module length `len` along a segment a->b on a face with
   * outward normal n; each module is kept only if `ok(midpoint)`. The last
   * module is scaled to fit (pieces are designed to tolerate that).
   */
  run(name: string, len: number, a: THREE.Vector3, b: THREE.Vector3, n: THREE.Vector3, ok: (p: THREE.Vector3) => boolean): void {
    const total = a.distanceTo(b);
    if (total < 0.3) return;
    const d = b.clone().sub(a).normalize();
    const count = Math.max(1, Math.round(total / len));
    const step = total / count;
    for (let i = 0; i < count; i++) {
      const o = a.clone().addScaledVector(d, i * step);
      if (ok(o.clone().addScaledVector(d, step / 2))) this.put(name, o, d, n, step / len);
    }
  }
}

/** The four horizontal edges of a box at height y, each with its outward normal. */
function rimEdges(b: MapBox, y: number): { a: THREE.Vector3; b: THREE.Vector3; n: THREE.Vector3; len: number }[] {
  const { min, max } = b;
  return [
    { a: V(min.x, y, max.z), b: V(max.x, y, max.z), n: V(0, 0, 1), len: max.x - min.x },
    { a: V(max.x, y, min.z), b: V(min.x, y, min.z), n: V(0, 0, -1), len: max.x - min.x },
    { a: V(max.x, y, max.z), b: V(max.x, y, min.z), n: V(1, 0, 0), len: max.z - min.z },
    { a: V(min.x, y, min.z), b: V(min.x, y, max.z), n: V(-1, 0, 0), len: max.z - min.z },
  ];
}

export interface DressOptions {
  /** Skip trims (surfaces only). */
  trims?: boolean;
  /** Boxes to leave out entirely (e.g. haulers drawn as ore-cart props). They still block trims. */
  skip?: (b: MapBox) => boolean;
  /** Which side's colours a team-owned box wears (attack/defend: the role, so it flips with the side swap). */
  teamOf?: (team: number) => number;
}

/** Build the dressed map: merged surface meshes + instanced trims. */
export function dressMap(map: GameMap, kit: Kit, opts: DressOptions = {}): THREE.Group {
  const group = new THREE.Group();
  group.name = 'dressing';
  const cache = new Map<string, THREE.MeshStandardMaterial>();
  const buckets = new Map<string, { mat: THREE.Material; cast: boolean; parts: THREE.BufferGeometry[] }>();
  let crateI = 0;

  for (const b of map.boxes) {
    if (opts.skip?.(b) || b.kind === 'slag') continue;
    const L = LOOKS[b.kind];
    let side = L.side;
    if (b.kind === 'crate') side = { surface: 'corrugated', tint: CRATE_TINTS[crateI++ % CRATE_TINTS.length] };
    if (b.team >= 0 && (b.kind === 'deck' || b.kind === 'step' || b.kind === 'catwalk')) side = { surface: 'plate', tint: TEAM_TINT[opts.teamOf ? opts.teamOf(b.team) : b.team] };
    // BoxGeometry face order: +x, -x, +y, -y, +z, -z.
    const faceLooks: Look[] = [side, side, L.top ?? side, L.bottom ?? side, side, side];
    const raw = boxGeo(b);
    const g = raw.toNonIndexed();
    raw.dispose();
    const cast = b.kind !== 'floor' && b.kind !== 'wall';
    for (const grp of g.groups) {
      const mat = surfaceMaterial(kit, faceLooks[grp.materialIndex ?? 0], cache);
      const part = new THREE.BufferGeometry();
      for (const name of ['position', 'normal', 'uv'] as const) {
        const src = g.getAttribute(name);
        part.setAttribute(name, new THREE.BufferAttribute((src.array as Float32Array).slice(grp.start * src.itemSize, (grp.start + grp.count) * src.itemSize), src.itemSize));
      }
      const bkKey = `${mat.name}:${cast}`;
      let bk = buckets.get(bkKey);
      if (!bk) buckets.set(bkKey, (bk = { mat, cast, parts: [] }));
      bk.parts.push(part);
    }
    g.dispose();
  }
  for (const bk of buckets.values()) {
    const geo = mergeGeometries(bk.parts);
    for (const p of bk.parts) p.dispose();
    if (!geo) continue;
    const mesh = new THREE.Mesh(geo, bk.mat);
    mesh.castShadow = bk.cast;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  if (opts.trims === false) return group;

  const P = new Placer(map.boxes);
  const open = (p: THREE.Vector3, n: THREE.Vector3, dist = 0.3) => !P.solid(p.clone().addScaledVector(n, dist));

  const up = V(0, 1, 0);
  const ex = V(1, 0, 0);
  for (const b of map.boxes) {
    if (opts.skip?.(b)) continue;
    const top = b.max.y;
    const sx = b.max.x - b.min.x;
    const sz = b.max.z - b.min.z;
    /** Free headroom above a point on this box's top. */
    const clearAbove = (x: number, z: number, h = 1.2) => !P.solid(V(x, top + 0.1, z)) && !P.solid(V(x, top + h, z));
    switch (b.kind) {
      case 'deck':
      case 'tower':
      case 'catwalk':
      case 'roof':
      case 'cover':
        // Edge caps on exposed top edges (not where the edge butts into a wall or another deck).
        for (const e of rimEdges(b, top)) {
          P.run('edge_cap', 2, e.a, e.b, e.n, (m) => open(m.clone().setY(top - 0.1), e.n) && !P.solid(m.clone().setY(top + 0.05), b));
        }
        break;
      case 'step':
        for (const e of rimEdges(b, top)) {
          P.run('stair_nosing', 1, e.a, e.b, e.n, (m) => open(m.clone().setY(top - 0.05), e.n, 0.1) && !P.solid(m.clone().setY(top + 0.05), b));
        }
        break;
      case 'wall': {
        // Inner faces only: the point in front of the face must be open and over the floor.
        for (const e of rimEdges(b, b.min.y)) {
          const inner = (m: THREE.Vector3) => open(m.clone().setY(b.min.y + 1), e.n, 0.6) && P.solid(m.clone().addScaledVector(e.n, 0.6).setY(b.min.y - 0.1));
          const faceA = e.a.clone().addScaledVector(e.n, 0);
          P.run('wall_base', 4, faceA, e.b, e.n, inner);
          const h = b.max.y - b.min.y;
          const cols = Math.floor(e.len / 8);
          const d = e.b.clone().sub(e.a).normalize();
          for (let i = 1; i <= cols; i++) {
            const o = e.a.clone().addScaledVector(d, (i * e.len) / (cols + 1));
            if (!inner(o)) continue;
            P.put('wall_column', o, d, e.n, 1, h);
            P.put('column_base', o, d, e.n);
            if (i % 2 === 0) P.put('wall_light', o.clone().setY(b.min.y + Math.min(4, h - 1)).addScaledVector(e.n, 0.33), d, e.n);
            if (h >= 7 && i < cols) P.put('wall_pipes', o.clone().setY(b.min.y + h * 0.62).addScaledVector(d, 0.2), d, e.n, ((e.len / (cols + 1)) - 0.4) / 4);
          }
        }
        break;
      }
      case 'door': {
        // Jambs either side of the doorway (from the floor up to the lintel), both faces; a light bar under the lintel.
        const h = b.min.y;
        for (const zf of [b.max.z, b.min.z]) {
          const n = V(0, 0, zf === b.max.z ? 1 : -1);
          const along = V(n.z, 0, -n.x);
          const x0 = n.z > 0 ? b.min.x : b.max.x;
          const x1 = n.z > 0 ? b.max.x : b.min.x;
          P.put('door_jamb', V(x0, 0, zf), along, n, 1, h);
          P.put('door_jamb', V(x1, 0, zf), along, n, 1, h);
          P.put('door_header', V(x0, h, zf), along, n, Math.abs(x1 - x0));
        }
        break;
      }
      case 'crate': {
        // Container frame: top rails, vertical corner rails, corner castings.
        for (const e of rimEdges(b, top)) {
          P.put('crate_rail', e.a, e.b.clone().sub(e.a).normalize(), e.n, e.len);
          P.put('crate_corner', e.a, e.b.clone().sub(e.a).normalize(), e.n);
          const diag = e.n.clone().add(V(e.n.z, 0, -e.n.x).negate()).normalize();
          P.put('crate_rail', V(e.a.x, b.min.y, e.a.z), V(0, 1, 0), diag, b.max.y - b.min.y);
        }
        break;
      }
      case 'tank': {
        // Hatch in the middle of the top, a valve stub towards one corner, a ladder up an open side.
        const cx = (b.min.x + b.max.x) / 2;
        const cz = (b.min.z + b.max.z) / 2;
        if (sx >= 2 && sz >= 2 && clearAbove(cx, cz)) P.put('roof_hatch', V(cx - 0.6, top, cz + 0.6), ex, up);
        if (sx >= 3 && sz >= 3 && clearAbove(b.max.x - 0.9, b.min.z + 0.9)) P.put('tank_valve', V(b.max.x - 1.3, top, b.min.z + 1.3), ex, up);
        for (const e of rimEdges(b, b.min.y)) {
          const mid = e.a.clone().lerp(e.b, 0.5).setY(b.min.y + 1);
          if (open(mid, e.n, 0.8) && P.solid(mid.clone().addScaledVector(e.n, 0.8).setY(b.min.y - 0.1))) {
            P.put('ladder', mid.setY(b.min.y), e.b.clone().sub(e.a).normalize(), e.n, 1, b.max.y - b.min.y);
            break;
          }
        }
        break;
      }
    }
    if (b.kind === 'roof' && sx >= 4 && sz >= 4) {
      // Vents on a ~9 m grid (kept off the edges and anything standing on the roof), one hatch.
      const nx = Math.max(1, Math.floor(sx / 9));
      const nz = Math.max(1, Math.floor(sz / 9));
      let hatch = false;
      for (let i = 0; i < nx; i++) {
        for (let j = 0; j < nz; j++) {
          const x = b.min.x + ((i + 0.5) * sx) / nx;
          const z = b.min.z + ((j + 0.5) * sz) / nz;
          if (!clearAbove(x, z) || !clearAbove(x + 0.8, z + 0.8)) continue;
          if (!hatch && (i + j) % 2 === 1) {
            P.put('roof_hatch', V(x - 0.6, top, z + 0.6), ex, up);
            hatch = true;
          } else P.put('vent', V(x - 0.6, top, z + 0.6), ex, up);
        }
      }
    }
  }

  for (const [name, list] of P.mats) {
    const pc = kit.pieces[name];
    if (!pc) continue;
    const inst = new THREE.InstancedMesh(pc.geometry, pc.material, list.length);
    list.forEach((m, i) => inst.setMatrixAt(i, m));
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    inst.castShadow = name !== 'stair_nosing' && name !== 'edge_cap';
    inst.receiveShadow = true;
    inst.name = name;
    group.add(inst);
  }
  return group;
}
