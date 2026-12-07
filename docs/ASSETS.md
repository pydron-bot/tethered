# TETHER art assets

Blender builds every model from code (no hand-edited .blend files). The output is GLBs with embedded textures in `public/assets/`.

```
blender -b --factory-startup -P blender/build.py                  # everything, ~7 s
blender -b --factory-startup -P blender/build.py -- --only frames  # frames | weapons | pickups | props
```

- Deterministic: the seeds are fixed, so the same code always produces the same files. Commit the GLBs; Pages serves them from `public/`.
- Preview in Blender (Cycles, CPU): `blender -b --factory-startup -P blender/preview.py -- shots/x.png public/assets/frame_union.glb [more.glb] --angles 200,340 [--pose aim] [--fpv]`.
  - `--pose aim` swings the arms forward the way the game does.
  - `--fpv` renders a viewmodel from the game's real camera offset.
- Preview in three.js with the game's lighting: open `asset-viewer.html` on the dev server (`http://hive1:5178/asset-viewer.html?only=frame_union,prop_barrel`). It is a dev-only page; `vite build` only bundles `index.html`.
  - Headless screenshot plus a node, material and triangle report: `npx -y -p playwright@1.63.0 node tools/asset-shot.mjs shots/a.png "?only=frame_union&spin=0" 0.6`.

Layout: `blender/lib/kit.py` holds the hard-surface kit: bevelled boxes, cylinders, prisms, box-projected UVs, numpy-painted textures and the PBR materials. There is one module each for `frame`, `weapons`, `pickups` and `props`.

## Conventions

- 1 unit = 1 m. Models face three.js **-Z** (Blender +Y). Y is up.
- Origin sits at the feet or base (frames and props) or at the centre (pickups), and at the stand-in's origin for viewmodels.
- **Materials are looked up by name**, so the code can recolour, flash or pulse them without knowing the mesh layout. Clone materials per instance before changing them.
- Metalness is kept at or below 0.55 and emissive strength at or below 3 (KHR_materials_emissive_strength), because the game has no environment map and uses ACES. Higher metalness renders near-black, and stronger emission blows out to white.
- Textures: a near-white worn-paint `wear` map is multiplied by the material colour, so `material.color` still sets the livery. `hazard` is a striped map. Decals (`decal_*`, banners and signs) are alpha-blended one-sided quads.

## Inventory and node contract

| File | Tris | Nodes the game uses | Materials of note |
|---|---|---|---|
| `frame_union.glb`, `frame_company.glb` | ~4.5k | `frame` > `body` > `hipL` `hipR` `armL` `armR` `head` `spineLight`, plus `muzzleR` under `armR` | `plate`, `trim` (flash on hit), `visor`, `light` (team glow), `worklight` |
| `vm_pulse_carbine.glb`, `vm_scatter_cannon.glb`, `vm_hydra_launcher.glb` | 1.0-1.5k | root, `muzzle`, plus `load0..2` on the Hydra | `glow_cyan`, `glow_orange`, `load0..2` (one material each) |
| `pickup_<health\|armour\|plating\|shield\|hydra\|ammo>.glb` | 0.2-1.5k | `pickup_<kind>` | `glow` (tinted to PICKUP_GLOW); `core` on the shield |
| `prop_jump_pad.glb` | 1.2k | | `glow` (matches the game's 1.1-1.2 m pad) |
| `prop_barrel(_rusty)`, `prop_floodlight`, `prop_pipe_run` (4 m along X), `prop_ore_cart` | 0.5-1k | | `worklight` on the floodlight |
| `prop_tether_pod_union/company.glb` | 0.6k | | `light`, `teamplate` (a spawn pylon, 3.3 m) |
| `prop_banner_union.glb`, `prop_sign_company.glb` | <0.2k | | base-ownership dressing (LOCAL 9 banner, CASSIUS ORE wall sign) |

### Frame pivots (same as `FrameModel` in `src/client/models.ts`)

- `hipL` / `hipR` at (±0.2, 0.88, 0): rotate `.x` to swing a leg.
- `armL` / `armR` at (±0.48, 1.5, 0): the arms hang straight down at rest, so the existing `rotation.x = 1.5 + pitch` aims them. `armR` carries an arm cannon and `armL` a mining claw.
- `head` at (0, 1.64, 0).
- `spineLight` is a mesh with its own `light` material: pulse its `emissiveIntensity`.
- No shield bubble is included: keep the code's additive sphere.
- Liveries differ in geometry as well as colour. The Union frame has welded patches, a cable bundle, a bolted-on lamp and a hand-painted "9". The Company frame has a clean dorsal panel, a status strip, a head beacon and "CO" logos.

### Hooking them up (for the code side)

Sketch only; nothing in `src/` uses these yet.

```ts
const gltf = await new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}assets/frame_union.glb`);
const root = SkeletonUtils.clone(gltf.scene);          // or gltf.scene.clone(true) (no skinning)
root.traverse((o) => { if ((o as THREE.Mesh).isMesh) { const m = o as THREE.Mesh; m.castShadow = true; m.material = (m.material as THREE.Material).clone(); } });
const f = { root, body: root.getObjectByName('body')!, hipL: root.getObjectByName('hipL')!, /* ... */ };
const mats = []; root.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial; if (m && (m.name === 'plate' || m.name === 'trim')) mats.push(m); });
```

## Next up (art backlog)

- Weapons not built yet: Arc Blade, Coil Pistol, Flechette SMG, Rail Rifle, Arc Mortar, grenades and Tripmine. Each needs a viewmodel and a third-person version.
- Modular map kit (wall panels, catwalk grating, stairs, pressure doors, tower shells) sized to the sim's boxes, so the grey-box can be skinned without touching collision.
- Base-ownership variants: Company floodlights and signage versus Union banners, graffiti and rigged work lights.
- Frame damage states and LINK SEVERED wreck pieces.
- Vehicles (Milestone 3).
