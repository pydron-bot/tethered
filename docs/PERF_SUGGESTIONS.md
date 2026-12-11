# Performance suggestions

From a performance review on 2026-12-11 against `0.25.0`. The goal was to
cut CPU simulation cost, GPU fragment/pass/draw-call overhead, memory leaks,
DOM/audio overhead, boot/bundle size, and CI time while keeping the look and
gameplay faithful.

## How it was measured

- **Simulation (Node v24.22.2):** 60 s headless 8v8 all-bot matches (seed 1,
  normal) on `terminal`, `deepcut`, and `basin` (`makeMap`, `buildNav`,
  total 60 s sim ms, µs/tick, max single-tick ms), plus the full Vitest suite
  (`npm test`, 22 files / 253 tests).
- **Bundle & PWA:** `npm run build` output sizes for `index.html` eager
  chunks vs. lazy chunks, and `dist/sw.js` install-time precache file count
  and bytes.
- **Browser / WebGL:** Headless Chromium on SwiftShader via `tools/smoke.mjs`
  and multi-map (`terminal`, `basin`) × quality (`high`, `medium`, `low`)
  checks verifying zero WebGL/shader/console errors and `gl.info` memory
  stats. (SwiftShader GPU timings are relative only; confirm real-GPU frame
  times on target hardware.)

## Done

### 1. Simulation CPU hot paths (`src/sim/`)

- **2D Grid DDA + unrolled `rayBox` / `rayBoxT` (`math.ts`, `physics.ts`,
  `terrain.ts`):** unrolled `rayBox` (eliminating `['x','y','z']` array
  allocations per box test), replaced `Collider.cells` `Map<number, number[]>`
  with a flat dense 2D grid of `Int32Array` buckets, implemented 2D
  Amanatides-Woo grid DDA in `Collider.ray` and dedicated early-exit boolean
  `Collider.clear`, added no-bisection `terrainBlocks()`, and eliminated
  `bodyBox`/`near`/`['x','z']` allocations in `Collider.move`/`overlaps`/
  `groundBelow`/`wallNear`.
- **Binary-heap A* + spatial `nearestNode` (`nav.ts`):** added a `WeakMap`
  spatial 2D grid + stamped reusable A* scratch buffers on `NavGraph` (zero
  allocations and zero `O(V)` `.fill()` per `findPath`), ring-expanding exact
  `nearestNode` (~100× faster on `basin`'s 15,836 nodes), `forEachNavNear`
  helper, and AABB pre-filtering in `markGates`.
- **Bot & world hot loops (`bot.ts`, `world.ts`):**
  - Gated `Bot.perceive()` LOS raycasts behind `inFov && me.blindT < 0.4` and
    checked `hazeBlocks` before `col.clear` when clouds exist.
  - Removed duplicate `lane(path[pathI])` raycasts and `[0, 1, -1]`/`V3`
    allocations in `Bot.drive()`; cached `Bot.deploySpot()` per match;
    switched `findCover()` and `spotNear()` fallback to `forEachNavNear`;
    cached `aimPoint(tgt)` between `aim()` and `shoot()`; checked teammate
    damage before `col.clear` in Support `pulse`; early-exited `findGenAim()`
    for defenders; eliminated array spreads in `evade()` and sticky checks.
  - Slept stationary settled driverless vehicles in `World.stepVehicles()`,
    indexed `vehicleById()` in a `Map`, added fast axis/squared-distance
    rejection in `World.stepPickups()`, used zero-alloc `rayBoxT` + sphere
    culling in `trace()`/`moveProjectile()`, scalar `hazeBlocks()`, in-place
    `prevPos` updates, and guarded `.filter()` on `projectiles`/`mines`/`clouds`.

**Measured simulation results (60 s 8v8 match, seed 1, Node v24.22.2):**

| Metric | Before | After | Change |
|---|---:|---:|---:|
| `terminal` 60 s sim (avg / max tick) | 3,392.8 ms (942.4 µs / 19.17 ms) | **692.0 ms (192.2 µs / 13.33 ms)** | **4.9× faster (-79.6%)** |
| `deepcut` 60 s sim (avg / max tick) | 2,375.3 ms (659.8 µs / 24.70 ms) | **492.8 ms (136.9 µs / 12.85 ms)** | **4.8× faster (-79.3%)** |
| `basin` 60 s sim (avg / max tick) | 3,744.5 ms (1,040.1 µs / 39.83 ms) | **786.8 ms (218.6 µs / 13.91 ms)** | **4.8× faster (-79.0%)** |
| `buildNav` (`terminal` / `deepcut` / `basin`) | 1,038 / 1,218 / 2,770 ms | **791 / 882 / 1,809 ms** | **-24% to -35%** |
| Full `npm test` (22 files, 253 tests) | 43.56 s (`assault.test.ts` 41.3 s) | **13.96 s (`assault.test.ts` 12.4 s)** | **3.1× faster (-68.0%)** |

### 2. Renderer, shaders, post-processing & GPU leaks (`src/client/`, `src/kit/`)

- **Post-processing (`post.ts`, `motionblur.ts`):**
  - Fixed `UnrealBloomPass` ignoring `resolution` after `composer.setSize()`
    so bloom genuinely runs at half resolution (**4× fewer bloom pixels**).
  - Merged `OutputPass` + `GradeShader` into a single `ToneGradeShader` pass
    (saves 1 full-screen pass + 1 4× MSAA resolve; properly disposed).
  - Ran `SolidGTAOPass` GBuffer/AO/denoise and `MotionBlurPass` `velTarget`
    at half resolution (**4× fewer AO & velocity fragments**), switched
    `velMat` from `DoubleSide` to `FrontSide`, reused `hidden` array, and
    eliminated DPR² over-allocation during `new Post()`.
  - Disabled shadow maps and capped DPR to `1` on `low` quality.
- **Texture-backed map macro noise & kit fixes (`dress.ts`):** replaced the
  16-hash 2-octave 3D `kitNoise` shader with a 64×64 tileable RG8
  `DataTexture` (2 hardware bilinear lookups per fragment), fixed the
  shadow-cast bucket bug, disposed temporary box/slice geometries, and tuned
  anisotropy to `4` desktop / `2` half-res.
- **Draw calls & GPU leaks (`render.ts`, `vehiclefx.ts`, `rolefx.ts`, `fx.ts`,
  `models.ts`, `assets.ts`, `textures.ts`):**
  - Moved the 15 grey-box procedural material/texture creations inside
    `if (!kit)` and cached all procedural textures in `textures.ts` (zero
    wasted canvas ops or leaked textures when the kit is active).
  - Merged static Runner bike and Bastion APC sub-parts into shared per-material
    geometries (19 → 7 meshes/bike, 35 → 22 meshes/APC; zero geometry leaks).
  - Merged static arena light strips by colour; shared pickup ring, sentry,
    beam, laser, debris, rocket, EMP, and mortar geometries/materials; hid
    cooled `Marks` glow meshes (`k <= 0.001`, eliminating up to 190 wasted
    additive draw calls/frame); cloned only the 3 mutable materials (`plate`,
    `trim`, `spineLight`) on character frames instead of all 11; moved
    particles into a dedicated group toggling `.visible`; reused per-frame
    `Set`s and scratch `Vector3`s; reduced pooled `flashLights` from 4 to 2.

### 3. DOM / HUD, audio, boot, code-splitting, PWA & CI

- **DOM & Audio (`hud.ts`, `practicehud.ts`, `render.ts`, `audio.ts`):**
  - Eliminated per-frame forced synchronous reflows by reading cached
    `this.size` in `Renderer.project()` and `innerWidth`/`innerHeight` in
    `PracticeHud.updateNums()`.
  - Dirty-checked HUD fields, cached weapon slot `<i>` refs, stopped rewriting
    score/center/vpanel/board `innerHTML` every frame, and replaced
    `drawStatic()`'s 20,736-pixel `Math.random()` + `putImageData()` loop with
    blits from a pre-baked static tile.
  - Skipped `hud.update()`/`callouts.update()` while on the menu; gated the
    125 Hz gamepad `setInterval` on `gamepadconnected`/`gamepaddisconnected`;
    reused `ownedBuf` instead of `p.has.map()` at 60 Hz.
  - Checked `level < 0.01` before creating `GainNode`/`StereoPannerNode` in
    `Audio.out()`, skipped `StereoPannerNode` for 2D sounds, added `onended`
    disconnects, and dirty-checked `setEngines()`.
- **Boot, code-splitting, SW & CI (`main.ts`, `map.ts`, `assets.ts`,
  `vite.config.ts`, `sw.template.js`, `.github/workflows/pages.yml`):**
  - Added static `MAP_META` so the menu map picker no longer builds all 6 maps
    (including Tailings Basin FBM terrain) on boot; called `resize()` before
    `applySettings()` to avoid double FBO allocation.
  - Dynamically imported `changelog.ts` (28.1 KB), `dev/panel.ts` + `panel.css`
    (17.8 + 4.0 KB), `dev/overlay.ts` (19.0 KB), `editor/storage.ts` (11.2 KB),
    `dev/presets.ts` (2.4 KB), and Firing Range `practice*` (26.3 KB): eager JS
    on `index.html` dropped **1,148.9 → 1,042.4 KB (-106.5 KB)** and `main.js`
    dropped **161.9 → 46.1 KB**.
  - Removed unused `prop_barrel` / `prop_barrel_rusty` from `ART_FILES` (2
    fewer boot fetches / -136 KB); slimmed `dist/sw.js` install precache from
    **105 files (8.3 MB) → 90 files (6.58 MB, -21%)** and reused HTTP cache for
    hashed bundles.
  - Removed duplicate `tsc --noEmit` in `.github/workflows/pages.yml` (`npx
    vite build` after `npm run typecheck`).

## Open suggestions (larger follow-ups)

1. **Collapse character frame draw calls (`blender/`, `models.ts`):**
   `frame_union.glb` (55 primitives) and `frame_company.glb` (56 primitives)
   still account for ~832 draw calls per scene pass in 8v8 (~2,500–3,000 across
   main + shadow + AO + velocity on High). Baking/atlasing the static frame
   materials per limb (55 → ~14 primitives) or exporting as a single
   `SkinnedMesh` (55 → 1–2 draw calls) is the single biggest remaining GPU win.
2. **Deduplicate GLB embedded textures & duplicate weapon/pickup GLBs
   (`blender/`, `public/assets/`):**
   - ~825 KB (74%) of embedded image data across the 33 GLBs is duplicated
     `hazard` and `wear` JPEGs; packing GLBs by category (`weapons.glb`,
     `pickups.glb`, `props.glb`) or referencing shared external textures saves
     ~825 KB on disk/network, cuts ~25 HTTP requests, and avoids ~50 duplicate
     VRAM texture uploads.
   - `pickup_hydra.glb`, `pickup_mortar.glb`, and `pickup_rail.glb` (314 KB
     total) duplicate the exact meshes of `vm_hydra_launcher.glb`,
     `vm_arc_mortar.glb`, and `vm_rail_rifle.glb`; `prop_tether_pod_company`
     and `prop_tether_pod_union` duplicate geometry (67 KB); and
     `prop_banner_union.glb` embeds a 108 KB PNG that could be JPEG/WebP.
   - Converting `public/assets/tex/*.jpg` (2.2 MB) to WebP and enabling
     `KHR_mesh_quantization` / meshopt in the Blender export pipeline would cut
     PWA storage further.
3. **Instanced decals, particles, pickup rings & skyline sprites (`fx.ts`,
   `render.ts`, `sky.ts`):**
   Converting `Marks` (up to 190 meshes), `particles` (up to 600 sprites),
   `Skyline` blinkers/plumes (~70 sprites), and pickup base rings (~41 meshes)
   to `InstancedMesh` / `Points` would shave another ~250–400 main-pass draw
   calls in heavy combat.
4. **Tighter camera-centered shadow frustum on large maps (`render.ts`):**
   On Tailings Basin (~380 m span), fitting `sun.shadow.camera` to the whole
   map lowers shadow texel density and shadows the entire map every frame; a
   camera-following texel-snapped frustum (e.g. 80–100 m) would sharpen
   shadows and cut shadow-pass triangles.
5. **Single-target MSAA on High (`post.ts`):**
   `EffectComposer` currently clones the 4× MSAA HalfFloat `renderTarget1` for
   `renderTarget2`, so post passes that swap targets still resolve MSAA.
   Using a dedicated MSAA target only for `WorldPass` + `vmPass` and resolving
   into a non-MSAA ping-pong pair would cut High FBO VRAM ~50% and eliminate
   redundant MSAA resolves.
6. **Staged `loadArt()` & dynamic map chunks (`assets.ts`, `map.ts`):**
   Splitting `loadArt()` into map kit + frames first (swapping the arena
   immediately) before viewmodels/props, and dynamically importing non-default
   maps (`deepcut`, `smelter`, `railhead`, `basin`) as more maps are added.
7. **Real-GPU profiling:**
   Confirm desktop High (1440p/4K) and phone Medium GPU timings with F3 Perf
   HUD / browser GPU profiler on actual hardware.
