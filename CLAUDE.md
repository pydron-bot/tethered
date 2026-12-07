# TETHER

Browser FPS (UT99 speed + Planetside bases/squads later). Design: `docs/DESIGN.md`. Live at deeek.org/tethered/ — **every push to `main` deploys** (`.github/workflows/pages.yml`).

## Layout
- `src/sim/` — the authoritative simulation. **No three.js, no DOM.** Runs in the browser, in Node (tests, `tools/botmatch.ts`) and later on a server.
  - `world.ts` World: fixed 60 Hz tick, driven only by one `Input` per player per tick; emits `events` per tick.
  - `physics.ts` movement + collision (axis-aligned boxes only), `map.ts` the grey-box arena, `weapons.ts` all tuning numbers.
  - `nav.ts` bot nav graph: links exist only if `walkTest` (the real movement code) arrives — don't add hand-made links.
  - `bot.ts` bot brains: produce `Input`s like a human; perception = FOV + line of sight + hearing. Better bots decide better, never aim-bot.
  - `match.ts` World + bots.
- `src/client/` — three.js renderer, DOM HUD, Web Audio synth sfx, keyboard/mouse input. Reads sim state; never mutates it.
- `src/editor/` — the map designer (`editor.html`, a second Vite page). `src/sim/mapio.ts` — map JSON (de)serializer.
- Imports use explicit `.ts` extensions (Node type-stripping runs the sim directly).

## Commands
- `npm run dev` (port 5178; 5173-5177 are the other games), `npm test`, `npm run typecheck`, `npm run build`
- `npm run botmatch -- 180 normal 1` — headless bot match: score, kills by weapon, pickups. Use it after any balance/bot change and check several seeds for team fairness. Add `--tuning tune.json` to run with a dev-panel tune (exported JSON); a map JSON file from the map designer works as the map (`... 1 path/map.json` or `--map path/map.json`).
- `npx -y -p playwright@1.63.0 node tools/smoke.mjs` — browser smoke test (needs dev server).
- `npx -y -p playwright@1.63.0 node tools/editor-smoke.mjs` — map designer smoke test: draw/move/resize a box, validate, bot match, save, Play / Watch, export/import (needs dev server; leaves shots/editor-*.png).
- `npx -y -p playwright@1.63.0 node tools/watch-shot.mjs 25` — phone (touch, landscape) screenshots of the menu and watch mode.
- `npx -y -p playwright@1.63.0 node tools/shot.mjs shots/x.png "/?autoplay&seed=3" 30` — screenshot a bot's first-person view (SwiftShader, slow).

## Watch mode
Phones/tablets (no fine pointer) get `body.touch`: no deploy buttons, only "Watch the bots". Watch mode spectates an all-bot match (chase cam or eyes, ◀ ▶ cycle, Auto = director follows whoever is fighting), auto-restarts 10 s after a match ends. `?autoplay` starts it in first person (screenshots).

## Dev panel
`src/dev/`: **F1** or **`** toggles it in play, pause and watch mode; `?dev` opens it at start. Opening it during play frees the mouse (the match keeps running, your frame idles); closing re-locks. A **DEV** marker (top left) shows whenever tuning differs from the defaults or any cheat / time control is on.
- **Tuning:** every `TUNABLES` entry (src/sim/tuning.ts) as slider + number, grouped, filter box, "changed" only, ↺ per value, Reset all. Live next tick; `restart`-badged ones (bots.*, move.gravity/run/jump) apply to a new match ("Restart match with this tuning" also rebuilds the nav graph). Presets: save as / load / delete, export (download, copy JSON), import (file or paste), **Copy as code**.
- **Match:** time scale 0.1×–4× (same ticks, more/fewer per second), pause sim + single step (`.` while paused), restart (same/new seed), new match with map / team size / limits / bots / seed / side (or spectate). Shows seed and tick.
- **Cheats** (your frame only): god, infinite ammo, noclip, bots ignore me, give all, refill, teleport (click a surface or a named spot); world: freeze bots, free camera (WASD/Space/C fly, Shift fast, drag to look with the panel open), kill a bot / all enemies (no score change). Sim side: `Player.cheat` (undefined normally) and `World.dev.freezeBots`.
- Storage: `tethered.tuning` (live overrides, applied at boot before the first match), `tethered.tuning.presets` (named presets).
- **Committing a tune:** Copy as code gives lines like `weapons.ts CARBINE.damage: 10 → 14`; make those edits in src/sim/, verify with `npm run botmatch -- 180 normal 1 --tuning tune.json` before/after, then Reset all.
- Other dev tools add controls with `devPanel.addSection(title, (body, host) => update?, { tab })` (src/dev/panel.ts).

## Map designer
`/editor.html` (desktop; "Map designer" link next to the build line on the game menu, hidden on touch). Opens your last session, `?map=<id>`, or a copy of Ore Terminal.
- **Plan** (main view): true top view (+x right, +z down). Fill = height of the top surface, labels in m ("2.6–3" = floating slab), outline = team colour, dashed = raised. Layer presets `1`–`4` (all / ground / mid 1–5 m / high 5 m+) or a custom y range make stacked catwalks editable; outside the layer = faded and unpickable. **3D preview**: the game's own `Renderer` (rebuilt 0.45 s after edits) with spawn arrows, pad flights and selection; drag orbit, right-drag pan, wheel, double-click (here or on the plan) to look.
- **Tools** V select · B box (drag; sits on the surface below with the kind's default height) · S spawn · P pickup · J jump pad · L lamp. Handles resize boxes/pads; white dot = spawn facing; cyan dot = pad launch (horizontal speed × 0.5 s); pad flights are simulated with `Collider.move` + `MOVE.gravity`. Inspector edits exact min/max/launch/yaw/respawn; multi-select sets kind/team/y for all.
- **Keys**: Ctrl+Z / Ctrl+Shift+Z (Ctrl+Y), Ctrl+C / V (paste at cursor) / X / D, Del, Ctrl+A, Esc, arrows nudge (Shift ×4), PgUp/PgDn y ±0.5 (Shift 0.1), R rotate 90°, F frame, Home fit, G snap 0.5/1/2 (Alt-drag = no snap), M mirror x, N nav graph, H heatmap, Shift+V validate, Shift+T bot match, Ctrl+S save, `?` help.
- **Symmetry**: mirror x (default for symmetric maps, detected on load) stores one half; the other is generated with teams swapped like `mx()` (spawns too: yaw → −yaw). Optional mirror z. Faded = generated; clicking it selects (and dragging moves) its source. Turning mirror off bakes the copies.
- **Validate** (worker, ~1 s on Ore Terminal): `buildNav` + the checks from tests/map.test.ts — traps, walled-off ground, pickups/spawns unreachable from either base, pads that never fire / fall out / land nowhere useful / no bot route, spawns inside boxes / floating / overlapping, pickups buried / floating, asymmetry (when mirror is off). Click an issue to find it; N draws the graph (magenta = trap). **Test** tab: headless bot match in the worker → score, kills by weapon, death heatmap, pickups taken (×N on the plan), stuck bots.
- **Storage**: localStorage `tethered.maps` = `Record<id, GameMap JSON>`, ids `custom:<slug>` (src/editor/storage.ts); the editor's working copy autosaves to `tethered.editor.autosave`. The game calls `registerStoredMaps()` before `setDefaultMap`, so **Play** opens `./?map=custom:<slug>` and **Watch bots** `...&watch` (tab "tether-playtest"); custom maps also show up in the dev panel's map list. Export/Import JSON uses `mapToJSON` / `parseMap` (src/sim/mapio.ts: validates kinds, finite numbers, min<max, two spawn teams; fills defaults).
- **Promote a map into the code**: Copy as TS gives `export function <name>(): GameMap` in map.ts style (`mb`/`box`, `both()` for mirror pairs). Paste it into src/sim/map.ts, add it to `MAPS` (`myid: myMap`), run `npm test` (tests/map.test.ts checks every map in MAPS: mirror, traps, reachability) and `npm run botmatch -- 180 normal 1 myid` on a few seeds.

## Gotchas
- Chrome sends a bogus huge mousemove right as pointer lock engages: input.ts skips it. Don't remove.
- Crouch is C, never Ctrl (Ctrl+W closes the tab).
- No rocket jumping by design: explosions damage their owner (50%) but never push them.
