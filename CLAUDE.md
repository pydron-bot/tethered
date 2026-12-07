# TETHER

Browser FPS (UT99 speed + Planetside bases/squads later). Design: `docs/DESIGN.md`. Live at deeek.org/tethered/ — **every push to `main` deploys** (`.github/workflows/pages.yml`).

## Versions and changelog (every merge to main)
- Each merge or push to `main` is a release: bump `version` in `package.json` (x.y.z: **x** major release, **y** standard release, **z** minor release, e.g. docs or assets-only) and add an entry at the top of `CHANGELOG.md` (`## x.y.z — YYYY-MM-DD — Title` + `- ` bullets written for players, not commit messages).
- The menu's **What's new** panel shows CHANGELOG.md (src/client/changelog.ts); `npm test` fails if the top entry isn't the package.json version, and the Pages deploy runs the tests, so a forgotten bump blocks the deploy.
- Two agents merge to main: `git fetch` first and bump from what's on main, not from your branch.

## Layout
- `src/sim/` — the authoritative simulation. **No three.js, no DOM.** Runs in the browser, in Node (tests, `tools/botmatch.ts`) and later on a server.
  - `world.ts` World: fixed 60 Hz tick, driven only by one `Input` per player per tick; emits `events` per tick.
  - `physics.ts` movement + collision (axis-aligned boxes only), `map.ts` the grey-box arena, `weapons.ts` all tuning numbers.
  - `nav.ts` bot nav graph: links exist only if `walkTest` (the real movement code) arrives — don't add hand-made links.
  - `bot.ts` bot brains: produce `Input`s like a human; perception = FOV + line of sight + hearing. Better bots decide better, never aim-bot.
  - `match.ts` World + bots.
  - `assault.ts` attack/defend (stopwatch, two rounds, sides swap): stages (shield generator → console hack), shield gates (`Collider.gates`: defenders pass, attackers and shots blocked until the stage opens; nav links through them carry `gate`), forward spawns, `OBJECTIVES` tuning (dev panel group `assault`). A map opts in with `GameMap.assault`; `spawns[0]`/`spawns[1]` then hold all attacker/defender spawns. Kills don't score there: team score = objectives taken. Map: Deepcut Station (`deepcut`).
- `src/client/` — three.js renderer, DOM HUD, Web Audio synth sfx, keyboard/mouse input. Reads sim state; never mutates it.
  - `frameanim.ts`: procedural third-person frame animation (gait with knees + planted feet, lean, turn lag, crouch/slide/air poses, landing/recoil/hit springs). Tunables in `ANIM`; render.ts feeds it player state + `fire`/`hit`/`spawn` events.
  - Art: Blender GLBs in `public/assets/` (built by `blender/`, see `docs/ASSETS.md`), loaded by `assets.ts` and swapped in over the grey-box stand-ins in `models.ts` once loaded. `?art=box` keeps the stand-ins.
- `src/editor/` — the map designer (`editor.html`, a second Vite page). `src/sim/mapio.ts` — map JSON (de)serializer.
- Imports use explicit `.ts` extensions (Node type-stripping runs the sim directly).

## Commands
- `npm run dev` (port 5178; 5173-5177 are the other games), `npm test`, `npm run typecheck`, `npm run build`
- `npm run botmatch -- 180 normal 1` — headless bot match: score, kills by weapon, pickups. Use it after any balance/bot change and check several seeds for team fairness. Add `--tuning tune.json` to run with a dev-panel tune (exported JSON); a map JSON file from the map designer works as the map (`... 1 path/map.json` or `--map path/map.json`). `--json` prints the balance lab's report for the match instead (or use the lab for batches).
- `npm run batch -- 12 600 terminal [--diff hard,normal] [--tuning tune.json] [--score-limit N] [--first-seed N]` — the balance lab on the command line: matches in parallel processes, prints win rates, pace, weapon shares, pickup use, match length (on an attack/defend map also how often and when each stage falls, where rounds stop and what decided the match: `npm run batch -- 16 600 deepcut`). Use it (not single botmatches) to judge any balance change: compare before/after on the same seeds, and confirm a fairness worry on fresh seeds before acting on it.
- `npx -y -p playwright@1.63.0 node tools/smoke.mjs` — browser smoke test (needs dev server).
- `npx -y -p playwright@1.63.0 node tools/editor-smoke.mjs` — map designer smoke test: draw/move/resize a box, validate, bot match, save, Play / Watch, export/import (needs dev server; leaves shots/editor-*.png).
- `npx -y -p playwright@1.63.0 node tools/watch-shot.mjs 25` — phone (touch, landscape) screenshots of the menu and watch mode.
- `npx -y -p playwright@1.63.0 node tools/shot.mjs shots/x.png "/?autoplay&seed=3" 30` — screenshot a bot's first-person view (SwiftShader, slow).

## Arsenal
All 8 weapons + 4 throwables are in (see docs/DESIGN.md "Arsenal status"). `W` slots in weapons.ts are append-only (slot = number key − 1); `SPAWN_HAS` / `FALLBACK_ORDER` there. Throwables: `T`, `THROWABLES`, `THROW`; `Player.nade/nades/cookT`; `World.mines`, `World.clouds`, `World.hazeBlocks()` (bot sight). All blasts go through `World.blast(pos, kind, owner)` with numbers from `blastOf(kind)`. Pickup kind → weapon / throwable: `PICKUP_WEAPON` / `PICKUP_THROWABLE` in map.ts.
- `npx -y -p playwright@1.63.0 node tools/arsenal-shot.mjs shots 14` — first-person screenshots of the new viewmodels, rail optics, cooking grenade, Overload white-out, a Haze cloud and Tripmines (pauses the sim and poses the watched frame).

## Menu
Map picker (stored as `map` in `tethered.settings`; `?map=` overrides it) lists every map in `MAPS` including custom ones; the mode note says Team Deathmatch or Attack/Defend.

## Player options
New options are **in-game UI toggles only** (menu settings, saved in `tethered.settings`), never URL parameters. The existing `?map=` / `?autoplay` / `?dev` / `?overlay=` / `?art=` stay, but don't add more.

## PWA (installable, offline)
- `public/manifest.webmanifest` (relative `start_url`/`scope`, so it works under `/tethered/`; fullscreen, landscape) and `public/icons/`: `icon.svg` is the source; `npx -y -p playwright@1.63.0 node tools/icons.mjs` renders `icon-192/512.png`, `maskable-512.png` (mark inside the 80% safe zone), `apple-touch-icon.png` (180) and `favicon.svg`. index.html links them (+ Apple meta tags); the tool pages use the favicon.
- Service worker: `src/sw.template.js` → `dist/sw.js`, written by the `tether-sw` plugin in vite.config.ts with the version and every built file (the whole site, ~8 MB, is precached: installed, the game runs offline). One cache per release (`tether-<version>`, old ones deleted on activate): files are cache-first (`ignoreSearch` for `?v=`, `ignoreVary` because servers send `Vary: Origin` and module scripts carry Origin), pages network-first with the cached copy offline (stored without the query). main.ts registers it in production builds only (the dev server has none) and calls `reg.update()` on start and when the app comes back to the front, so a release installs in the background and the next launch runs it.
- Menu **Install app** (next to What's new) appears when the browser fires `beforeinstallprompt` (Chrome/Edge/Android); iOS = Share → Add to Home Screen. tests/pwa.test.ts checks the manifest, icon sizes and the template.
- Test offline for real by stopping `vite preview` (`TETHER_BASE=/tethered/ npm run build && TETHER_BASE=/tethered/ npx vite preview`): Playwright's `setOffline` also fails service-worker-served script loads.

## Screen wake lock
`src/client/wakelock.ts` `ScreenAwake`: `setState` asks for the Screen Wake Lock while playing or watching (not on the menu or pause screen) and takes it back when the tab is visible again (browsers drop it on hide). Menu setting **Keep screen on** (`keepAwake` in `tethered.settings`, default on; shown on phones too). Unsupported browsers or refusals are ignored.

## Watch mode
Phones/tablets (no fine pointer) get `body.touch`: no deploy buttons, only "Watch the bots". Watch mode spectates an all-bot match (chase cam or eyes, ◀ ▶ cycle, Auto = director follows whoever is fighting), auto-restarts 10 s after a match ends. `?autoplay` starts it in first person (screenshots).

## Animation lab
`/anim.html` (also built for the site): a scripted puppet runs presets (run, stop/start, strafe, backpedal, circle-strafe, turn in place, jump, slide, crouch, shoot, duel, take hits, Arc Blade; Tour cycles them) while `frameanim.ts` poses the frame. Compare with the old animation, slow motion (Space pauses, `.` steps), live `ANIM` sliders + Copy changed values. Contact sheets: `npx -y -p playwright@1.63.0 node tools/anim-shot.mjs shots/run.png run 2,2.08,2.16 -0.7 [1=compare]`.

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
- **Tools** V select · B box (drag; sits on the surface below with the kind's default height) · S spawn · P pickup · J jump pad · L lamp · E shield gate (attack/defend only). Handles resize boxes/pads; white dot = spawn facing; cyan dot = pad launch (horizontal speed × 0.5 s); pad flights are simulated with `Collider.move` + `MOVE.gravity`. Inspector edits exact min/max/launch/yaw/respawn; multi-select sets kind/team/y for all.
- **Keys**: Ctrl+Z / Ctrl+Shift+Z (Ctrl+Y), Ctrl+C / V (paste at cursor) / X / D, Del, Ctrl+A, Esc, arrows nudge (Shift ×4), PgUp/PgDn y ±0.5 (Shift 0.1), R rotate 90°, F frame, Home fit, G snap 0.5/1/2 (Alt-drag = no snap), E gate, M mirror x, N nav graph, H heatmap, Shift+V validate, Shift+T bot match, Ctrl+S save, `?` help.
- **Symmetry**: mirror x (default for symmetric maps, detected on load) stores one half; the other is generated with teams swapped like `mx()` (spawns too: yaw → −yaw). Optional mirror z. Faded = generated; clicking it selects (and dragging moves) its source. Turning mirror off bakes the copies.
- **Validate** (worker, ~1 s on Ore Terminal): `buildNav` + the checks from tests/map.test.ts — traps, walled-off ground, pickups/spawns unreachable from either base, pads that never fire / fall out / land nowhere useful / no bot route, spawns inside boxes / floating / overlapping, pickups buried / floating, asymmetry (when mirror is off). Click an issue to find it; N draws the graph (magenta = trap). **Test** tab: headless bot match in the worker → score, kills by weapon, death heatmap, pickups taken (×N on the plan), stuck bots.
- **Storage**: localStorage `tethered.maps` = `Record<id, GameMap JSON>`, ids `custom:<slug>` (src/editor/storage.ts); the editor's working copy autosaves to `tethered.editor.autosave`. The game calls `registerStoredMaps()` before `setDefaultMap`, so **Play** opens `./?map=custom:<slug>` and **Watch bots** `...&watch` (tab "tether-playtest"); custom maps also show up in the dev panel's map list. Export/Import JSON uses `mapToJSON` / `parseMap` (src/sim/mapio.ts: validates kinds, finite numbers, min<max, two spawn teams; fills defaults).
- **Attack/defend maps** (`GameMap.assault`): the **Stages** tab switches mode (TDM ↔ Attack/Defend; switching to it bakes the mirror, as assault maps are never mirrored, and auto-makes a stage per generator/console box) and lists stages in play order (↑ ↓, Spawns, ✕, Add stage), the clock total and gates. A stage = name, time, objective box (a `generator` or `console` box; the objective kind follows the box), objective name and work spot (gold diamond on the plan, drag it; hack ring / repair range drawn around it). **Show** filters the plan to one stage: other stages' spawns fade and new spawns go into that stage only. Spawn inspector: side (attackers = team 0) and "Used in stages" toggles (multi-select too). **Gate tool (E)** draws shield gates (purple, label = stage it opens at, ⊘ = never); inspector sets "Opens at". The editor doc (src/editor/doc.ts: `mode`, `stages`, `gates`, `ESpawn.stages` = stage uids) builds `assault` with `buildAssault`; `upgradeDoc` converts old autosaves. Validate adds stage checks (`stageChecks`: no objective, wrong kind, shared box, spot far/buried, no spawns for a side, short time, spawns in no stage, gates open at stage 1 or too low) and nav checks (`assaultNavChecks`: work spot off the nav graph, objective unreachable for attackers through the gates or for defenders, gates that cross no link). The Test tab's **full match** length plays until the match ends and shows rounds, stages taken and the winner. Box kinds `generator` / `console` / `rock`. Tests: tests/editor-assault.test.ts; the editor smoke covers the Stages tab too.
- **Promote a map into the code**: Copy as TS gives `export function <name>(): GameMap` in map.ts style (`mb`/`box`, `both()` for mirror pairs). Paste it into src/sim/map.ts, add it to `MAPS` (`myid: myMap`), run `npm test` (tests/map.test.ts checks every map in MAPS: mirror, traps, reachability) and `npm run botmatch -- 180 normal 1 myid` on a few seeds.

## Debug overlays
In game or watch mode (desktop): **F2** overlay menu, **F3** perf HUD (fps, frame ms, sim µs/tick, draw calls/tris), **F4** nav graph (links coloured walk/jump/drop/pad, unreachable nodes red, selected bot's path yellow), **F6** bot brains (label per bot: goal, weapon, H/A/S, target + reaction timer; lines to target and move goal; the selected bot's view cone, who it sees/hears, last known enemy), **F7** hitboxes & shots (the sim's head/body boxes, projectiles, blast radii, hitscan traces), **F8** pickup timers. Selected bot = the one being watched, else the one nearest the crosshair. Also checkboxes in the dev panel (F1) Debug tab. `?overlay=bots,nav` or `?overlay=all` in the URL; state remembered in localStorage `tethered.overlays`.
- Code: `src/dev/overlay.ts` (API for the dev panel: `setOverlay(name, on)`, `getOverlay`, `overlayNames()`, `overlayInfo`, `onOverlayChange`), `src/dev/overlay-lines.ts`. main.ts calls `begin / simTick / consume / draw / end`; all return at once when every overlay is off, and nothing is built until one is first switched on.
- Read-only: bots expose `debugView()` (bot.ts) and perception constants `BOT_FOV_DEG / BOT_SIGHT / BOT_HEARING`; hitboxes come from `headBox / torsoBox / PROJECTILE_PAD` (world.ts, the same functions hitscan uses). Never feed overlay data back into the sim.

## Balance lab
`lab.html` (dev server: `/lab.html`; link under the build line on the desktop menu): batches of headless all-bot matches in Web Workers (one per core − 1; each keeps its nav graph between matches), with map, team size, per-team bot skill, length, score limit, matches + first seed, tuning (defaults / current `tethered.tuning` / a named preset from `tethered.tuning.presets` / pasted JSON, all via src/dev/presets.ts) and **A/B** (two tunings over the same seeds, deltas with notable changes highlighted). Results: win rate with a noise band, score spread, kills/min, time-to-kill and lifetime histograms, weapon kill/damage share + headshots + TTK, bot skill and team tables, per-spot pickup use (taken/match, idle after respawn, team split), feats per match, per-match table (incl. longest idle = stuck bots), death/kill heatmap over a top-down plan. Export JSON / CSV / copy a text summary.
- `src/sim/report.ts` `runReport(opts)`: one match → plain-JSON report (deterministic except `simMs`; optional `tuning` applied for that match only; rebuilds a nav graph when `MOVE` changed). `npm run botmatch -- 180 normal 1 yard --json` prints the same report. `src/lab/aggregate.ts`: pure summaries / A/B compare / heat binning / CSV / text (tests/report.test.ts). `src/lab/worker.ts`, `src/lab/lab.ts`.
- Custom maps: anything in `MAPS` that wasn't built in at lab load is sent to the workers as JSON; custom maps saved by the map designer are registered in lab.ts before `fillMaps()`.

## Gotchas
- Chrome sends a bogus huge mousemove right as pointer lock engages: input.ts skips it. Don't remove.
- Crouch is C, never Ctrl (Ctrl+W closes the tab).
- No rocket jumping by design: explosions damage their owner (50%) but never push them.
