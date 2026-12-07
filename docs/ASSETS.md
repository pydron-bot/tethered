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
| `vm_arc_blade.glb` | 0.45k | root, `tip` (lunge/trail origin) | `glow_arc` (blade edge, emitters) |
| `vm_coil_pistol.glb` | 0.8k | root, `muzzle` | `glow_teal` (sights, coil ring), `copper` coils |
| `vm_flechette_smg.glb` | 0.6k | root, `muzzle` | `glow_lime` (dart count window, side strip) |
| `vm_rail_rifle.glb` | 1.0k | root, `muzzle` (0.88 m forward), `charge0..3` lights | `glow_violet` (rails, scope lens), `charge0..3` (one material each: light them as it charges) |
| `vm_arc_mortar.glb` | 1.0k | root, `muzzle`, `sticky` light | `glow_blue` (drum windows), `sticky` (on in sticky mode) |
| `grenade_<shard\|overload\|haze>.glb` | 0.35-0.6k | `grenade_<kind>`, `light` (blink while the fuse runs), `pin` (hide once thrown) | world scale (~0.14 m), centred: scale it up to use as a viewmodel |
| `tripmine.glb` | 0.3k | `tripmine`, `light`, `laser` (beam origin) | origin on the mounting face; align local +Y with the surface normal, the laser fires along +Y |
| `pickup_<health\|armour\|plating\|shield\|hydra\|ammo\|rail\|mortar>.glb` | 0.2-1.5k | `pickup_<kind>` | `glow` (tinted to PICKUP_GLOW); `core` on the shield. `hydra`, `rail` and `mortar` are the viewmodel scaled up |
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

### In the game (`src/client/assets.ts`)

- `loadArt()` fetches every file in `ART_FILES` once (about 3 MB). The Renderer builds with the grey-box stand-ins from `models.ts` straight away, then swaps the art in when it lands (`refreshArt`: level, frames, viewmodels). A file that fails to load keeps its stand-in. `?art=box` keeps all the stand-ins (comparisons, slow devices).
- `art(name, ownMaterials)` clones a loaded scene. Geometry and textures are shared; pass `ownMaterials` to get materials you can flash, tint or pulse for that copy (frames, viewmodels, jump pads). `materialsNamed(root, name)` finds them.
- **Frames:** the pivots drive the walk cycle and aim as before. `plate` + `trim` flash on a hit, `spineLight` pulses, `muzzleR` is where third-person tracers start. Only `plate`, `dark` and `metal` cast shadows (the rest is ~20 extra shadow draws per frame for nothing visible). The Arc Blade and the overshield bubble are still code-built.
- **Viewmodels:** carbine, scatter, Hydra (`load0..2` light per loaded missile), Coil Pistol (`glow_teal` dims with the magazine, dark while reloading), Arc Blade (`glow_arc` hums and flares on a lunge). The pistol and blade use the stand-ins' placement (`VM_ART` in models.ts).
- **Pickups:** `pickup_<kind>`, `glow` tinted to `PICKUP_GLOW`; the renderer keeps the glowing floor ring under each one.
- **Dressing** (`Renderer.buildDressing`, no collision): `prop_jump_pad` on every pad (its `glow` pulses), a tether pod on every spawn point (frames re-tether inside them), two banners or company signs and two floodlights against each base's back wall (only on open, flat ground with headroom, found with collision rays), and ore carts fitted exactly over every `hauler` box (which then isn't drawn as a box). Static props are merged into one mesh per material.

## Next up (art backlog)

- Third-person weapons: the frame's built-in arm cannon stands in for every gun for now. If players should be able to see what an enemy is holding, add a per-weapon arm attachment at `muzzleR`.
- Modular map kit (wall panels, catwalk grating, stairs, pressure doors, tower shells) sized to the sim's boxes, so the grey-box can be skinned without touching collision.
- Base-ownership variants: Company floodlights and signage versus Union banners, graffiti and rigged work lights.
- Frame damage states and LINK SEVERED wreck pieces.
- Vehicles (Milestone 3).
