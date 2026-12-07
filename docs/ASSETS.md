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
- Metalness was kept at or below 0.55 and emissive strength at or below 3 (KHR_materials_emissive_strength) while the game had no environment map. Since 0.14.0 the scene has one (`src/client/sky.ts` `buildEnvironment`), so higher metalness now reflects the night sky and floodlights instead of going black; check new values in the game, not only Cycles. Emission above about 1.1 crosses the bloom threshold (`src/client/post.ts` `LOOK`): keep big glowing areas modest or they bloom into a white smear.
- Textures: a near-white worn-paint `wear` map is multiplied by the material colour, so `material.color` still sets the livery. `hazard` is a striped map. Decals (`decal_*`, banners and signs) are alpha-blended one-sided quads.

## Inventory and node contract

| File | Tris | Nodes the game uses | Materials of note |
|---|---|---|---|
| `frame_union.glb`, `frame_company.glb` | ~4.5k | `frame` > `body` > `hipL`>`kneeL`, `hipR`>`kneeR`, `chest` > (`armL`>`elbowL`, `armR`>`elbowR`>`muzzleR`, `head`, `spineLight`) | `plate`, `trim` (flash on hit), `visor`, `light` (team glow), `worklight` |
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

Positions in frame space; every pivot rests at zero rotation and `src/client/frameanim.ts` poses them all.
- `hipL` / `hipR` at (±0.2, 0.88, 0): rotate `.x` to swing a leg. `kneeL` / `kneeR` 0.47 below: shin and foot (bend = negative `.x`).
- `chest` at (0, 1.05, 0), the waist: torso, arms, head and `spineLight` ride on it (lean, twist, flinch). The pelvis stays on `body`.
- `armL` / `armR` at (±0.48, 1.5, 0): the arms hang straight down at rest, so `rotation.x ≈ 1.5 + pitch` aims them. `elbowL` / `elbowR` 0.39 below: forearm, cannon / claw, `muzzleR`. `armR` carries an arm cannon and `armL` a mining claw.
- `head` at (0, 1.64, 0).
- `spineLight` is a mesh with its own `light` material: pulse its `emissiveIntensity`.
- No shield bubble is included: keep the code's additive sphere.
- Liveries differ in geometry as well as colour. The Union frame has welded patches, a cable bundle, a bolted-on lamp and a hand-painted "9". The Company frame has a clean dorsal panel, a status strip, a head beacon and "CO" logos.

### In the game (`src/client/assets.ts`)

- `loadArt()` fetches every file in `ART_FILES` once (about 3 MB). The Renderer builds with the grey-box stand-ins from `models.ts` straight away, then swaps the art in when it lands (`refreshArt`: level, frames, viewmodels). A file that fails to load keeps its stand-in. `?art=box` keeps all the stand-ins (comparisons, slow devices).
- `art(name, ownMaterials)` clones a loaded scene. Geometry and textures are shared; pass `ownMaterials` to get materials you can flash, tint or pulse for that copy (frames, viewmodels, jump pads). `materialsNamed(root, name)` finds them.
- **Frames:** `frameanim.ts` drives every pivot (gait, lean, stances, recoil/flinch springs); tune it in the animation lab (`anim.html`). A GLB missing any joint falls back to the box stand-in. `plate` + `trim` flash on a hit, `spineLight` pulses, `muzzleR` is where third-person tracers start. Only `plate`, `dark` and `metal` cast shadows (the rest is ~20 extra shadow draws per frame for nothing visible). The Arc Blade and the overshield bubble are still code-built.
- **Viewmodels:** carbine, scatter, Hydra (`load0..2` light per loaded missile), Coil Pistol (`glow_teal` dims with the magazine, dark while reloading), Arc Blade (`glow_arc` hums and flares on a lunge), Flechette SMG (`glow_lime` brightens during ricochet darts), Rail Rifle (`charge0..3` fill as it charges, pulse at full; `glow_violet` grows with charge; the viewmodel hides while scoped), Arc Mortar (`sticky` lights while a sticky charge is out). The pistol and blade use the stand-ins' placement (`VM_ART` in models.ts).
- **Throwables:** `buildThrowable(kind)` in models.ts: `grenade_*` tumble in flight with `light` blinking faster as the fuse runs down (`pin` removed); held in the left hand while cooking; `tripmine` planted with local +Y on the surface normal, `light` blinks (fast until armed), wire-mode laser drawn in the owner's team colour. Grenade pickups use the grenade itself scaled ×3 (there is no `pickup_<grenade>` GLB).
- **Pickups:** `pickup_<kind>`, `glow` tinted to `PICKUP_GLOW`; the renderer keeps the glowing floor ring under each one.
- **Dressing** (`Renderer.buildDressing`, no collision): `prop_jump_pad` on every pad (its `glow` pulses), a tether pod on every spawn point (frames re-tether inside them), two banners or company signs and two floodlights against each base's back wall (only on open, flat ground with headroom, found with collision rays), and ore carts fitted exactly over every `hauler` box (which then isn't drawn as a box). Static props are merged into one mesh per material.

## Map kit (in the game since v0.5.0)

Maps are arbitrary boxes, including ones drawn in the map designer, so the kit skins boxes of any size instead of using fixed-size modules.

- **Surface sets**, `public/assets/tex/<name>_{albedo,normal,orm}.jpg`, about 6 MB in total. Each is baked in Blender (`blender/lib/surfaces.py`) from a periodic high-detail tile: the geometry is rendered top-down for the normal, height, material-id and AO passes, and numpy composes the maps with wear. All of them tile seamlessly.
  - The sets are `concrete` (4 m slabs), `cladding` (ribbed wall sheet, 4 m), `tread` (diamond plate, 2 m), `grating` (1 m), `plate` (riveted 2 x 1 m plates, 4 m), `corrugated` (container, 2 m) and `tank` (welded courses, 2 m).
  - `tex/surfaces.json` gives each set's tile size: set `texture.repeat = 1 / tile`, because box UVs are in metres. It also says whether the set is near-white and meant to be tinted with `material.color`.
  - ORM packs ambient occlusion in R, roughness in G and metalness in B, read through three.js's `aoMap`, `roughnessMap` and `metalnessMap`. `metalness` around 0.35 was tuned before the environment map existed; it can go higher now (check in game).
  - Rebake one set with `blender ... build.py -- --only surfaces --surface tread,plate` (about 35 s per surface).
- **Trim pieces**, `kit.glb` (one mesh per piece) plus `kit.json` (module length, stretch axis, notes): `edge_cap`, `railing`/`railing_post`, `stair_nosing`, `wall_column`/`column_base`, `wall_base`, `wall_pipes`, `wall_light`, `door_jamb`/`door_header`, `crate_rail`/`crate_corner` and `vent`.
  - Every piece runs along local +X from its origin on the edge, faces outward along +Z, with +Y up.
  - `stretch` pieces scale along that axis. Repeating pieces fit a whole number of modules to the edge.
- **`src/kit/dress.ts`**: `dressMap(map, await loadKit())` returns a Group.
  - It skins the boxes with merged meshes, one per surface and tint, using the same metre UVs as `boxGeometry()`. The kind-to-surface table is `LOOKS`; team decks, steps and catwalk sides take the team tint.
  - It places trims as InstancedMeshes, but only on exposed edges. Each module is collision-tested against the other boxes, so there are no caps where a deck meets a wall, and no columns on the outside of perimeter walls.
  - On both maps it comes to about 25-31 draw calls and 700-2,000 instances, built in about 0.1 s.
- **Demo**: `kit-demo.html?map=terminal|yard|custom:<id>` (`?kit=0` shows the plain boxes, V cycles the views). `npx -y -p playwright@1.63.0 node tools/kit-shot.mjs shots/kit/x "?map=yard" 0,1,5` takes screenshots.
- **In the game**: `assets.ts` loads the kit with the other art (half-resolution textures on touch devices, `?kit=0` to compare with the old box textures). `Renderer.buildMap` adds the `dressMap` group (hauler boxes are skipped, because the ore carts replace them) and falls back to the old per-kind materials until the kit loads.
  - `railing` isn't placed on purpose: the sim has no railing collision, so a visual rail you can walk through would mislead players.
  - Macro variation: `addMacroVariation` adds two octaves of world-space noise (about 9 m and 31 m) to the albedo tone and roughness, so tiles don't repeat visibly.
  - Roofs get vents on a ~9 m grid plus one hatch; tanks get a hatch, a valve and a ladder on an open side.

## Next up (art backlog)

- Third-person weapons: the frame's built-in arm cannon stands in for every gun for now. If players should be able to see what an enemy is holding, add a per-weapon arm attachment at `muzzleR`.
- Base-ownership variants: Company floodlights and signage versus Union banners, graffiti and rigged work lights.
- Frame damage states and LINK SEVERED wreck pieces.
- Vehicles (Milestone 3).
