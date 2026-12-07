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
- Imports use explicit `.ts` extensions (Node type-stripping runs the sim directly).

## Commands
- `npm run dev` (port 5178; 5173-5177 are the other games), `npm test`, `npm run typecheck`, `npm run build`
- `npm run botmatch -- 180 normal 1` — headless bot match: score, kills by weapon, pickups. Use it after any balance/bot change and check several seeds for team fairness. Add `--tuning tune.json` to run with a dev-panel tune (exported JSON).
- `npx -y -p playwright@1.63.0 node tools/smoke.mjs` — browser smoke test (needs dev server).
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

## Gotchas
- Chrome sends a bogus huge mousemove right as pointer lock engages: input.ts skips it. Don't remove.
- Crouch is C, never Ctrl (Ctrl+W closes the tab).
- No rocket jumping by design: explosions damage their owner (50%) but never push them.
