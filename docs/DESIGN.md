# TETHER — Design

A fast multiplayer browser FPS. Arena movement and weapon feel in the spirit of the
original Unreal Tournament (a notch calmer than UT's speed since 0.16); squads, base assaults, vehicles and ranks in the
spirit of the original Planetside. Multiplayer only, and the bots are the
centrepiece: most matches are one human plus bots.

Status: **Milestone 1 (arena prototype) playable** — 8v8 team deathmatch on Ore Terminal, live at deeek.org/tethered/. Started 2026-12-06. Everything here is a starting
point, and the numbers are first guesses to tune in play.

## Pillars

1. **Twitchy and skillful.** Big health pools, fast movement, dodges, weapons with
   real alt-fires. Fights are won by movement and aim, not by who saw whom first.
2. **The bots are the game.** Bots should play like good human players: they use
   weapons properly, flank, control pickups, follow squad orders and fight over
   objectives. They get harder by making better decisions, never by aiming like an aimbot.
3. **Every match matters.** Matches feed a persistent war over a sector map.
4. **Readable chaos.** Every weapon, effect and objective reads clearly at speed.

## Setting

Players are **operators** remote-piloting combat **frames** (humanoid combat
shells). Mining corporations fight over orbital mining colonies with frames
instead of people. When a frame is destroyed the operator's link is cut and
they **re-tether** into a fresh frame at a spawn point. That gives an in-world
reason for fast respawns, swapping loadouts at spawn, and bots fighting
alongside humans (some frames are AI-run).

Vocabulary: frame, operator, tether / re-tether, link severed (death), uplink spine.

## Format (decided)

- **8v8.** Bots fill every empty slot; humans replace bots as they join.
- Players: mostly solo (Derek) against and alongside bots, sometimes friends.
- Matches run **10–20 minutes** over one sector. The result moves the front line
  on the campaign map.

## Combat basics (decided / proposed)

- **Health:** 100 frame integrity + up to 100 armour plating. Overshield pickup
  can take the total to 200 (decays back down over time).
- **Headshots: big bonus** (decided). Proposed: ×2 for most weapons, ×2.5 for
  the rail rifle (a charged rail-rifle headshot kills from full health
  without overshield). Shotgun pellets get a smaller bonus (×1.25) so close
  range stays about positioning.
- **Self damage: yes** (decided). Your own explosives hurt you (proposed 50% of normal damage).
- **No rocket jumping** (decided). Explosions do not push their owner. Knockback
  on *other* players stays.
- **Movement:** run, jump, double-tap dodge (ground and wall), crouch-slide.
  Tuning target: UT-fast.
- **Loadout:** see below. Spawn with blade + sidearm + role primary + role
  throwable; power weapons are map pickups.

## Arsenal

Futuristic versions of the classic weapon set. Every weapon has an alt-fire
that does something different, not just a stronger shot.

### Carry rules
- **Always:** Arc Blade, Coil Pistol.
- **Role primary at spawn:** Flechette SMG, Scatter Cannon or Pulse Carbine.
- **Map pickups (respawn on a timer, contested spots):** Rail Rifle, Hydra
  Launcher, Arc Mortar.
- **One throwable slot,** role sets the starting type, more can be picked up.

### Arsenal status (2026-12-07, v0.12.0)
Every weapon in the table below is in the game (sim in `src/sim/weapons.ts` +
`world.ts`, bots in `bot.ts`, tests in `tests/arsenal.test.ts`). Until roles
exist:
- **Everyone carries** blade, pistol and all three role primaries (Carbine,
  Scatter, SMG). Rail Rifle, Hydra and Arc Mortar are map pickups.
- **Keys:** 1 Carbine · 2 Scatter · 3 Hydra · 4 Pistol · 5 Blade · 6 SMG ·
  7 Rail · 8 Mortar (slot = key − 1; new weapons were appended so old slots
  and tests stay put). **G** throws, **B** is the alt throw. Hold either to
  cook: Shard and Overload fuses run from the press and go off in your hand.
- **Throwables:** spawn with 2 Shards. Overload / Haze / Tripmine (and more
  Shards) are map pickups. A different kind replaces what you carry, the
  same kind tops it up (caps in `THROWABLES`).
- Choices made while wiring them in (easy to revisit):
  - The Rail Rifle's alt **is** its optics (the same as right mouse).
  - The Arc Mortar has **one sticky out at a time**: alt fires it, alt again
    detonates it (after 0.3 s to arm).
  - Haze blocks **bot** sight only; human players just see the smoke.
    Chaff scrambles enemy frames inside the cloud; there are no radar,
    turrets or lock-ons yet.
  - Overload whites out enemies and the thrower, scaled by how directly each
    one faces it (teammates are spared, like all friendly fire).
  - Tripmines: 2 per frame (a third removes the oldest). Prox = 2.4 m with
    line of sight; wire = laser along the surface normal up to 15 m. Blasts
    chain them, and enemy hitscan sets them off.
- **Bots:** see `Bot.throwables`, `shootMine` and the SMG / Rail / Mortar
  branches of `shoot`. Not done yet: routing round a tripwire (bots shoot
  mines they spot instead), Haze before crossing open ground, and an
  Overload → Scatter push combo.
- **Balance note (8-match batch, Ore Terminal):** SMG ~21% of kills (taken
  mostly from the carbine), Shards ~4%, Rail and Mortar ~1% each. Bots own
  a Rail only ~20 s per match: it's on an exposed perch and lost on death.
  Worth a look in the balance lab.

### Weapons

| Classic | TETHER | Primary | Alt-fire |
|---|---|---|---|
| Combat knife | **Arc Blade** — energy-edged blade | Fast slash (~40) | **Lunge:** short dash-stab (~65). From behind it cuts the **uplink spine**: instant kill |
| Pistol | **Coil Pistol** — magnetic slug thrower | Accurate semi-auto (~22) | **Fan fire:** dumps the magazine fast, wide spread |
| SMG | **Flechette SMG** | High-RoF darts (~9 each), strong close to mid range | **Ricochet darts:** a few seconds of darts that bounce once off surfaces |
| Shotgun | **Scatter Cannon** — plasma scatter | Wide burst (10 × ~10) | **Breach slug:** tight heavy shot (~70), big knockback on the target |
| Assault rifle | **Pulse Carbine** | Full-auto pulse rounds (~14) | **EMP charge:** underbarrel grenade, strips armour and overshield, briefly slows vehicles and scrambles the target's HUD |
| Sniper rifle | **Rail Rifle** (pickup) | Charge-to-fire rail slug (60 → 110 at full charge) | **Optics:** zoom; while zoomed, thermal shows frames through smoke. Every shot leaves a visible rail trail that gives away the shooter |
| Rocket launcher | **Hydra Launcher** (pickup) | Single micro-missile (~100 direct, splash) | **Load up to 3**, release as a spread, or a tight cluster if aim is held |
| Grenade launcher | **Arc Mortar** (pickup) | Bouncing charges, burst on a timer | **Sticky mode:** charges stick to walls, frames and vehicles. Alt again detonates them by hand |
| Frag grenade | **Shard Grenade** | Throw (~100 splash) | Underhand roll |
| Flashbang | **Overload Grenade** | Sensor overload: optics white out and fill with static, HUD drops out | Cook to shorten the fuse |
| Smoke grenade | **Haze Canister** | Smoke cloud | **Chaff haze:** also scrambles radar, turret targeting and lock-ons inside it |
| Proximity mine | **Tripmine** | Plant; arms after 1 s; triggers on proximity | **Wire mode:** laser line to the nearest surface |

### Bots and weapons
Each weapon ships with bot knowledge: when it is the right choice (range,
indoor/outdoor, the target's armour), combos (Overload then push with the
Scatter Cannon; Haze then cross open ground), and counters (dodge an incoming
Hydra, spot a tripwire laser and route around it, stop standing still near a
rail trail).

## Frame flavour

Because every body is a remotely piloted machine, damage and status effects are
shown as **signal and sensor failures** instead of blood and pain. This is mostly
presentation and costs little gameplay work:

- **Low integrity:** screen static, scanline tearing and audio crackle instead of
  red blood vignette.
- **Headshots:** the head is the frame's sensor package, so it's the weak point and
  that explains the big bonus. A headshot kill pops the optics.
- **Arc Blade backstab:** severs the uplink spine on the frame's back, the
  in-world reason for the instant kill. The spine is visible on every frame model.
- **Overload / EMP:** sensor overload and HUD corruption, not a human being dazzled.
- **Death:** "LINK SEVERED". The killcam is the dead frame's last camera feed.
- **Respawn:** "RE-TETHERING…" with a short boot-up sequence as you come online.
- **Comms:** voice and text pings sound like radio links.

## Bases and objectives (later milestone)

Each sector holds 1–3 bases with layered objectives: outer turrets → shield
generator → control console hack. Bases have spawn tubes and vehicle pads;
destroying or holding them decides fights. Holding neighbouring sectors grants
perks (faster vehicle respawn, extra role, better start position).

## Roles

Assault, Engineer (repairs, deploys turrets, plants Tripmines), Infiltrator
(hacks consoles, short cloak, Arc Blade focus), Support (repairs other frames,
resupplies ammo). Role picks the starting primary and throwable.

## Vehicles (later milestone)

Scout bike (1 seat), light APC (driver + gunner, deploys as a mobile spawn),
heavy tank (driver + gunner). Maybe a gunship much later.

## Squads and command (later milestone)

Squads of 4–5 with waypoints, pings and squad spawn on the leader or a
deployed APC. The squad leader can give **bot squadmates orders** (hold, follow,
attack target, mount vehicle). Optional faction commander: sector map,
priority objectives, limited orbital strike or supply drop.

## Progression (later milestone)

XP mostly from objectives, repairs, transport and following orders, with kills
worth less. Ranks unlock **side-grades, not power** (alt-fire variants,
cosmetics, implant slots). Separate command rank unlocks squad leader, then commander.

## Bots

- **Two layers:** a strategic faction brain (objectives, force split, reacting to
  losses) and a tactical brain per bot (cover, flank, retreat, grab armour
  before pushing, weapon choice).
- **Squad behaviour:** suppress while one flanks, cover each other, board
  vehicles together.
- **Personalities:** aggressive, cautious, marksman, objective-focused. Named and persistent.
- **Difficulty from decisions,** not aim.
- **Map learning:** log where fights and deaths happen; feed it back into where
  bots look and push.

## Tech (proposed)

- Same stack as the other browser games: three.js + TypeScript (strict) + Vite + Vitest.
- **One authoritative simulation** with a fixed tick and no rendering
  knowledge. Solo play runs it in a Web Worker; friends' matches run it on a
  server (hive2 is a candidate). The client does prediction and lag compensation.
- Bots run inside the simulation, so they behave the same in solo and online play.

## Build order (decided)

1. **Arena prototype:** movement, 3 weapons with alt-fires, 1 small map,
   authoritative sim, first bot brain. Gate: it's fun against bots.
2. One base with an objective chain, roles, squads, bot squad orders.
3. Vehicles (bike + APC first).
4. Campaign map, persistence, ranks.
5. Commander role, more sectors, polish.

## Decided 2026-12-06

- **Prototype weapons:** Pulse Carbine (mid-range hitscan), Scatter Cannon
  (spread), Hydra Launcher (projectile + splash). Arc Blade and Coil Pistol can
  come along cheaply if time allows.
- **Two factions** (corporations), each fielding 8 frames per match.
- **Art direction: chunky industrial.** Frames look like mining machinery
  repurposed for war: heavy plating, exposed pistons and hydraulics, hazard
  striping, bolted armour, worn paint, work lights. Maps are working colony
  infrastructure: refineries, ore haulers, docking cranes, pressure doors.
  Faction colour lives on plating and lights so teams read at a glance.

## Factions: Union vs. Company (decided 2026-12-06)

Names are placeholders.

- **Cassius Ore (the Company).** Owns the colony, the frames and the contracts.
  Clean-ish corporate frames in white and red, logos and asset tags on every
  panel, kept in good repair. Voice and bot chatter: managers, safety
  briefings, productivity targets ("Incident logged.").
- **Local 9 (the Union).** The workers seized the frames and kept the colony
  running. Same industrial base frames, blue-collar blue, hand-painted numbers,
  crew nicknames and slogans on the armour, field repairs and welded patches.
  Chatter: crew banter, shift slang, gallows humour.
- Both sides use the same frame chassis and arsenal (fair 8v8). The difference
  is livery, voice, map ownership styling and bot personality pools.
- **Campaign framing:** the Union takes sectors back, the Company retakes them.
  Bases change dressing with ownership: Company signage and floodlights versus
  Union banners, graffiti and rigged work lights.

## Milestone 1 status (2026-12-07)

Built: UT-style movement (run, jump, dodge, wall dodge, crouch-slide, jump
pads), the three prototype weapons with alt-fires, armour/plating/overshield/
health/ammo/Hydra pickups, 4v4 TDM (first to 40 or 10 minutes), bots with
nav, perception, weapon choice, rocket dodging, pickup timing and team claims,
frame-flavoured HUD (static, LINK SEVERED, RE-TETHERING), synth audio.

Tuning so far (from headless bot matches): Pulse Carbine 10 dmg (was 14,
fights ended too fast), frames spawn with 50 plating, tick order rotates so
neither team acts first.

Watch mode (2026-12-07, v0.2.0): spectate the bots from a phone or desktop — chase cam
or first person, cycle frames, auto-director follows the fighting.

Personality and "one more match" (2026-12-07): `src/sim/feats.ts` tracks
streaks, multi-kills (4 s window), first blood ("FIRST OIL"), headshot kills
("OPTICS POPPED"), sprees every 5 (KILLING SPREE → GODLIKE, with faction
subtitles), ending a spree ("LOCKOUT / TAGOUT"), paybacks, gravity assists, lead
changes, final minute and the run-in to the score limit, as `feat` / `announce`
events. The client shows big glitchy callouts for the viewed frame, banners for
everyone else's, kill-feed tags and synth announcer stings. `src/sim/radio.ts`:
bots talk over the radio in their faction's voice (Company: incident logs and
quotas; Union: shift banter), triggered by events, rate-limited (≥7 s between
lines, 20 s per speaker; spree/match moments cut in sooner), deterministic on
its own Rng; taunted bots sometimes answer back. On LINK SEVERED a killcam card
("LAST FEED") shows the killer, weapon, their integrity/plating, distance,
streak and NEMESIS count while the dead frame's camera zooms in on them;
re-tethering plays a short boot-up sequence. Final minute / 5 from the limit:
timer pulses and a tension drone with a heartbeat comes in. Match end: a "shift
report" debrief with awards (MVP, Optician, Double Shift, Heavy Machinery,
Lockout / Tagout, Quality Control, No Lost-Time Injuries, Most Incidents
Logged, Workplace Hazard...) and per-frame K/D, accuracy, damage, best spree,
headshots and favourite weapon. All of it works in watch mode too (the director
also favours frames on a spree; the debrief stays up 16 s).

Fundamentals pass (2026-12-07):
- **Always-carried loadout done.** Coil Pistol (key 4): 22 per shot (×2 head),
  8-round magazine that reloads itself in 1.1 s (also holstered, R to reload),
  never needs ammo, so it's the fallback when you're dry; alt fan fire dumps
  the magazine at 0.065 s/shot (16 each, wide). Arc Blade (key 5): slash 40 at
  2.4 m; alt lunge dashes 16 m/s for 0.24 s and stabs for 65, or cuts the
  uplink spine from the rear arc: instant kill through plating and overshield.
  A whiffed lunge ends at run speed (no long-jump trick).
- **Feel:** per-weapon view kick (presentation only), kill-confirm marker
  (amber; red for a headshot kill), damage arcs that track the attacker and
  scale with damage, blade/spine/reload sounds.
- **Movement:** air control keeps dodge/slide speed unless you steer against
  it, jump buffer 0.12 s + coyote time 0.1 s, crouch held through a landing
  slides, slides keep more speed (friction 0.6/s), steer a little and ease
  out, ledge catch onto step-height lips mid-air, wall dodge reach 0.55 m.
- **Bots:** pistol at long range or when dry, blade point blank or on a turned
  back (stalking round to the spine), dodge incoming lunges, threat-aware
  target choice, break line of sight to cover when losing, team callouts
  (help where a teammate is fighting), pickup timing, Hydra leads scale with
  skill and predict landings. New per-difficulty `tactics` and `lead`:
  hard beats normal ~1.8:1 and normal beats easy ~1.4:1 in mixed matches.

Ore Terminal (2026-12-07): the default map, built for 8v8 (default team size
8, first to 160). 128 × 84 m (3.4× Refinery Yard), mirrored in x, three lanes
between the bases: the **Crane Dock** (north; long sightline, loading quay
along the wall, ore haulers as cover, a docking crane each side whose 7 m cab
is reached by jump pad), the **Refinery Core** (middle; overshield on the
centre tower's reactor cap, 4 m gantry bridges to a pipe rack each side, a tank
farm between it and the dock) and the **Pump House** (south; enclosed hall with
pressure doors, pumps and pipe runs, Hydra inside, walkable roof reached by jump
pads and end stairs, skylights to drop in). Hydras on both flanks, armour on
the crane cabs and in the hall, 11 spawns a side spread over the base deck,
gallery and both yards. Headless 8v8 bot matches run ~110 kills in 3 minutes
with even scores; bots rarely climb to the crane-cab armour. Refinery Yard
(4v4) stays available with `?map=yard` (and `npm run botmatch -- 180 normal 1 yard`).

Dev panel (2026-12-07): F1 / ` in game (or `?dev`): live tuning of every number
with presets and "copy as code", time scale / pause / single step, new match
with any map, size, seed and side, and cheats (god, infinite ammo, noclip, free
camera, teleport, freeze bots, kills) for tuning while playing or watching bots.
`npm run botmatch -- ... --tuning tune.json` checks a tune headlessly.

Map designer (2026-12-07): `editor.html` — top-down plan editor with 3D
preview (the game's renderer), mirror-x/z editing, undo, jump-pad flight
prediction, validation on the real bot nav graph (traps, reachability, pads,
spawns, pickups, symmetry), a headless bot-match test with a death heatmap,
custom maps in the browser (`?map=custom:<name>` in the game), JSON
import/export and "Copy as TypeScript" to promote a map into map.ts.

Dev tools (2026-12-07): in-game debug overlays (F2–F8: perf, nav graph, bot
brains, hitboxes, pickup timers) and a balance lab (`lab.html`: batches of
headless bot matches in Web Workers, A/B tuning comparisons, heatmaps).

Balance pass (2026-12-07, measured with `npm run batch`, 8v8 normal bots):
- **Match length:** score limits come from the map (`GameMap.scoreLimit`): Ore
  Terminal 160, Refinery Yard 120 (135 / 105 since the 0.16 pace pass), so a match runs ~8 minutes at bot pace
  (was 80 on Ore Terminal: over in ~3.5). More spawn plating barely changed the
  pace (50→100 plating moved kills/min by under 3%): lives are mostly spent
  finding a fight, so length is set by the score limit, not by gutting damage.
- **Carbine no longer does everything:** damage falls off past 22 m (to 0.55×
  at 55 m) and sustained fire blooms (+0.04 rad spread at full bloom after
  ~0.7 s; taps stay accurate). Bots treat it as a close/mid gun and use the
  breach slug as a mid-range poke (slug headshot ×2 → ×1.5). Kill share went
  Carbine 47% → 40%, Scatter 34 → 29, slug 0.6 → 9, pistol 4 → 10, Hydra ~5,
  blade ~6. Pace 45.8 → 38 kills/min, average life 18 → 22 s.
- **Raised pickups get used:** bot pickup search weighs a climb 1.5× (was 3×),
  values a full armour suit as nearer, and tops up armour below 75; roaming
  bots skip the pickup they're standing on. Crane-cab armour went from 0.6 to
  ~9.5 pickups per match; no pickup is taken less than once a match.
- **Fairness:** Refinery Yard's apparent lean to Cassius Ore was noise (64
  matches on fresh seeds: 73.4–73.1); Ore Terminal 24 matches: 154–155.

Art pass (2026-12-07): the Blender-built GLBs (docs/ASSETS.md) are in the
game: Union and Company frames (welded patches and a hand-painted 9 against
clean white plates and CO logos), the five viewmodels, every pickup, jump
pads, a tether pod on every spawn point, faction banners / company signs and
floodlights at each base, and ore carts over the hauler blocks. They stream in
over the grey-box stand-ins (still the fallback, and `?art=box`).

Next: Derek plays it; tune feel (movement speeds, damage, bot difficulty);
then Milestone 2 (one base with an objective chain, roles, squads).

## Vehicles: the Bastion APC (2026-12-08, v0.24.0)

The second vehicle and the first Planetside-style spawn: one per side on Tailings Basin. Two seats: driver and roof gunner. 15 m/s (54 km/h), 1400 health; small arms do 35 %, blasts 130 %, Tripmines 220 %. The crew is enclosed and can't be hit; the hull takes it. The gun is a hitscan twin autocannon, 16 damage at about 7 shots/s, ×3 against vehicles. It heats up and overheats after ~3.7 s of fire and cools for ~2 s. Stopped, the driver deploys it: it can't move, takes 1.8× damage, and becomes a spawn point for its side (humans always, bots half the time) unless an enemy is within 14 m. Wrecked, it throws both crew out (blast radius 8 m).

Bots: a driver takes it to a spot 40 % of the way to the enemy's spawns and deploys there. It waits a few seconds for a gunner first, and nearby teammates climb into the gun seat. Roaming bots go after the enemy's deployed carrier. 5-minute Basin matches: both sides deploy at x ±38 about 15 s in, and a carrier falls and is redeployed every few minutes. Batches: even, ~20 kills/min, Coil Pistol share down to ~16 %.

## Vehicles: the Runner (2026-12-08, v0.22.0)

First vehicle, on Tailings Basin (four per side in the base yards). A one-seat hover bike: 25 m/s (90 km/h) top speed, steers where you look (Halo-style: W throttle, S brake/reverse), E to get on/off (E is still alt-fire when no vehicle is in reach). No gun; the rider sits exposed and can be shot, and the bike takes bullets at 55%, blasts at 160%, Tripmines at 300%. It runs enemy frames down above 9 m/s (roadkill), hurts itself crashing into walls, and wrecks in a blast. Abandoned 40 s away from its pad, it's recalled; the pad rebuilds lost bikes after 20 s.

Bots ride for trips over 60 m when one of their own bikes is close, follow the nav path at speed (width-aware look-ahead, slowing for bends), and get off near the destination or to fight; aggressive ones try one run-down first. 5-minute Basin matches: ~50-60 rides, median ~80-100 m, ~1 stuck. Batches (6 × 10 min): even, ~20 kills/min, roadkill ~4.5% of kills, pistol share down a bit (26% → 23%).

Not yet: bikes don't collide with frames or each other (except ramming), bots don't shoot empty enemy bikes, no vehicle GLB (procedural model), no gunner seat. Next: the APC (driver + gunner, deploys as a mobile spawn).

## Marksman loadout (2026-12-08, v0.21.0)

Derek picked the marksman idea from the Basin finding. Infiltrators get a second loadout, **Marksman**: a Rail Rifle (10 rounds) instead of the Flechette SMG; Overloads and Cloak stay (snipe, then cloak away). Menu **Loadout** under Role (shown only for roles that have one). Bots: 60% of Infiltrators on open maps, 25% in arenas. Basin batches: Rail kills 3.7% → 7.4%, pistol unchanged (~26%): the other roles' guns still fall off past 30 m, so bots switch to the pistol. Revisit once vehicles change ranges.

## Roles status (2026-12-08, v0.18.0)

Built: `src/sim/roles.ts` (`ROLES`, `ROLE_TUNING` in the dev panel's group
**roles**), on in every match (`MatchSettings.roles`), off on the Firing Range.

| Role | Spawns with | Ability (F) | Also |
|---|---|---|---|
| Assault | Scatter + Carbine, 2 Shards, +50 plating | **Bulwark**: +60 overshield, 28 s | |
| Engineer | Carbine, 2 Tripmines | **Sentry** turret (160 hp, 30 m, 5.5 dmg at ~7/s, 90 s life, one each), 25 s | Generator repair ×2 |
| Infiltrator | SMG, 2 Overloads | **Cloak** 7 s (bots spot ×0.12 beyond 3.5 m, silent steps; firing/throw/lunge breaks it; Rail thermal sees it), 18 s | Console hack ×1.6 |
| Support | Carbine, 2 Haze | **Nanite pulse**: teammates in 9 m (line of sight) +40 integrity, +30 plating, +35% ammo; self half, 20 s | |

- Role choice: menu **Role** (saved as `role` in `tethered.settings`) or 1–4
  while down; applies at the next re-tether (`Player.nextRole`).
- Bots: `teamRoles` gives each team a spread (8 a side: 3 Assault, 2 Engineer,
  2 Support, 1 Infiltrator); `Bot.ability` decides when to use each; cloaked
  bots hold fire past 9 m; bots shoot enemy Sentries (`sentryAim`).
- Balance (4 × 4-min bot matches, Ore Terminal): K/D Assault 0.92,
  Engineer 1.04, Infiltrator 1.21, Support 0.97. The first cut (Engineer with
  the Scatter, Assault Carbine-only) had Engineers at 1.35 and Assault at 0.82.
- Not yet: squads and bot orders, vehicles, deployable spawn points, revive,
  role limits per team, role choice in the Firing Range.

## Open terrain: Tailings Basin (2026-12-08, v0.20.0)

Derek's order: an open arena first, then vehicles, then squads/orders and the rest. The arenas were all boxes on flat floors; vehicles need room and ground that rolls.

- **Heightfield terrain** in the sim (terrain.ts): slopes you walk up, steep banks that stop you, hills that block sight and shots. Boxes still build every structure; they sit on the ground.
- **Tailings Basin** (`basin`, 8v8, 320 × 200 m, score limit 100): a flooded-out tailings valley. Bases on raised plateaus at each end behind low walls with a gate; the **Rise** in the middle (a hill with the mast, the overshield and the Arc Mortar); **pump stations** halfway (roofed cover, armour); the **cut**, a dry 6 m channel winding across the south (Hydra pair, covered route); a **ridge** along the north with a low pass in the middle (Rail Rifles on top); rock outcrops in between.
- Bot batches (4–6 × 10 min): even, ~20 kills/min (Railhead ~34), lifetimes ~42 s (vs ~24), no stuck bots.
- **Finding:** on open ground the Coil Pistol takes ~26% of kills (Railhead ~8%): bots rightly switch to it past 30 m, because no role carries a long-range gun (the Rail is a pickup). Open maps want a long-range option, e.g. a marksman kit for Infiltrator or Support. Vehicles will change ranges again, so this waits for them.
- Next: vehicles (bike, APC), designed for this map's scale.

## New arenas (2026-12-08, v0.17.0)

- **Smelter Nine** (`smelter`, 6v6, 88 × 56 m, first to 120): a foundry hall
  around a **slag pit** (new box kind `slag`: drawn as a glowing pool, sits
  below the map's `killY`, so falling in kills; knock-ins are credited to the
  last attacker within 4 s). Pour bridge across the pit, the ladle over it
  (overshield, jump pads from the lip), guard rails open at the bridge mouths
  and pads, casting floor + north gallery (Rail), rolling mill + south gallery
  (Mortar, Hydras on the mill beds). Converter vessels and hall columns break the
  long sightlines (without them, bots fought pistol duels down the hall). Bot
  batch: even, ~31 kills/min, ~4% of kills are falls.
- **Railhead** (`railhead`, 8v8, 140 × 80 m, first to 150): open rail yard,
  tracks north-south so every push crosses two hauler lines; a 6 m signal
  footbridge down the middle (Rail at its centre, overshield under it), engine
  sheds (Hydras) south, fuel depot north, loading platforms before each base.
  Bot batch: even, ~38 kills/min, broad weapon mix.
- Bots: `Bot.dodgeIsSafe` (no dodging off a ledge into a pit / out of the world)
  and `padFlight` (no steering while a jump pad carries them).
- Map-building gotcha: nav nodes sit on odd coordinates, so a seam between two
  floor boxes (or a narrow stair) on an odd line can leave no node and cut the
  graph. Keep seams on even coordinates and give narrow parts an odd line inside.

## Firing Range (practice mode, 2026-12-07)

A practice map with drills rather than a match: target lanes (10–100 m), a
close-quarters kill house, duels against 1–3 live bots, a timed movement
course and free roam. Training dummies are scripted frames (strafe, crouch-peek,
jump, dodge; face you / away / spin; bare / plated / overshield) so every
weapon, alt-fire, attack (lunge, spine cut, slug, sticky...) and move can be
tried and measured: accuracy, headshots and time-to-kill per weapon and attack.
Code: `src/sim/practice.ts`, `firingRange()` in map.ts, client
`practicemenu.ts` / `practicehud.ts`.

## Milestone 2 plan: attack / defend (decided 2026-12-07)

Big Planetside-style maps vs. a box-built, arena-speed game: grow the maps
**in stages, not in open ground**. A sector map is a chain of compact fights
(each about the size of Ore Terminal) joined by lanes, and the fight moves
forward as objectives fall. Wide-open terrain (heightfields, long sightlines)
only pays off with vehicles, so it waits for Milestone 3; until then the
"outdoors" is rock shelves, berms and haulers built from boxes.

- **Format for testing:** stopwatch, **two rounds with a side swap**. Round 1:
  Local 9 attacks; round 2: Cassius Ore attacks and has to beat that result
  (more objectives wins; with all objectives taken, the faster time wins;
  otherwise further into the last one wins). Round 2 ends early as soon as the
  result can't be beaten or has been beaten.
- **Objective chain:** shield generator (shoot it down, explosives ×1.5, EMP ×8;
  defenders standing next to it repair it) → control console (attackers hold
  the zone to hack it; any defender in the zone freezes the hack; empty, it
  drains). Each objective adds its own time to the attackers' clock.
- **Shield gates:** faction-keyed doorways. Defenders walk through; attackers
  (and every shot, both ways) are stopped until the gate's stage opens. They
  hold the hall shut until the generator falls, and keep the defenders' rear
  yard closed for the whole round.
- **Forward spawn:** when the generator falls, the attackers re-tether at a
  relay just outside the courtyard and the defenders fall back to the rear yard.
- **Loadouts:** the current arsenal first; **roles** (Engineer repairs and
  deploys, Infiltrator hacks faster, ...) come after the mode plays well.

### Attack/defend status (2026-12-07)

- `src/sim/assault.ts`: `Assault` (rounds, stages, generator/console, gates,
  stopwatch, events) + `OBJECTIVES` tuning (dev panel group **assault**).
  Maps opt in with `GameMap.assault` (stages with objective + spawns + time,
  gates with `opensAt`). In assault, kills don't score: team score = objectives
  taken.
- **Deepcut Station** (`?map=deepcut`, menu Map picker): ~200 × 80 m. Attacker
  staging and a rock shelf (west) → outer wall with three breaches → courtyard
  with the shield generator under a canopy → control hall (three gated west
  doors, galleries, the console on a dais) → gated rear yard (defender spawn).
- **Bots:** ~70% work the objective, ~30% flex around it. Attackers push to
  the objective while fighting, shoot the generator when nobody is in sight
  (Hydra from range), hold the console zone; defenders repair, contest the
  hack, guard. Nav links through gates are tagged and blocked by side.
- **Balance** (`npm run batch -- 16 600 deepcut`): 50/50 wins, no draws; the
  generator falls in ~55–60% of rounds (~150 s), the console in ~20–27%
  (~290 s); matches ~10 min. Defenders re-tether 2 s slower than attackers
  (`assault.defenderDelay`): without it the short defender run-back made the
  generator nearly untakeable (31% / 0%); 3 s made it a walkover (87% / 58%).
- **Client:** objective panel (round, stage, orders for your side, objective
  bar, the time/result to beat), objective marker with distance, round-over
  screen and side swap, banners and PA/alarm stings, round lines on the
  scoreboard and shift report, generator core and console screen + hack ring
  in the renderer, faction-coloured gates. Base dressing (banners, lights,
  pods) follows the role, so it flips with the swap.
- Since then: stages/objectives/gates in the map designer, roles, spawn
  tubes, base turrets, generator power and the console hold (below). Not yet:
  radio lines for objectives, squads.

### Base systems and the console hold (2026-12-08, v0.23.0)

Two Planetside ideas, in `src/sim/assault.ts` (tuning `OBJECTIVES.systems`,
`OBJECTIVES.turret`, `holdTime` / `resecureTime` / `holdDelay` / `restoreAt`):
- **Spawn tubes** (`AssaultDef.tubes`, box kind `tube`): each serves the
  defender spawns next to it. While a tube is up, powered and its stage is on,
  defenders re-tether there; shoot every tube out and they fall back to the
  stage's `defendSpawns` (the rear yard on Deepcut). 400 HP.
- **Wall turrets** (`AssaultDef.turrets`, box kind `turret`): hitscan guns
  that track attackers inside a field of fire (`arc`, half-angle, default 75°,
  centred on the stage's attacker spawns), 34 m, 4 damage, 0.9 s reaction.
  They're perimeter guns: walk past one and it can't turn round. 450 HP; kill
  weapon `turret` (BASE TURRET in the feed).
- **Systems die and come back:** shots, blasts (no line-of-sight check) and EMP
  (×3) wear them down; Engineers repair them (anyone, with roles off) at 40/s,
  back online at 50%.
- **Power:** the latest generator stage powers the base. When the generator
  falls, tubes and turrets go dark. Defenders can rebuild the wreck to 40% to
  restore power (no stage is given back); attackers shoot it down again to cut
  it. Bots try it (the first Engineer on the team) but it rarely happens: it's
  a human play.
- **Hack, then hold:** a finished hack doesn't win the console. Attackers must
  hold it for `holdTime` (20 s, ticking whether or not they stand on it).
  Defenders alone on the zone resecure it (12 s; attackers alone on it wind
  that back), which resets the hack. While held the clock can run out without
  ending the round (overtime), and defenders re-tether `holdDelay` (6 s) slower.
- **Bots** shoot the systems in front of them (not ones whose arc they're
  behind), flankers go for tubes once past the turrets, Engineers repair.
  Fixed an inverted gate check (`Bot.reachable`) that made bots think the
  wrong side of a gate was closed.
- **Map designer:** box kinds `tube` / `turret` with a name; a tube serves
  spawns within `TUBE_REACH` (6 m); turrets pick "Fights in stages".
  Validate warns about tubes with no spawns, turrets in no stage, and stages
  whose only defender spawns are tubes (no fallback).
- **Balance** (`npm run batch -- 16 600 deepcut`, Normal bots): generator
  taken in ~56% of rounds, console in ~19%; about 7 turrets and 0.4 tubes shot
  out per match. With the old (harder) Normal bots it was ~40% / ~9%: tough
  defenders plus the hold made stage 2 too hard; the easier bots bring it back.

### Deepcut stage rework (2026-12-08, v0.23.0)

Going over the stages showed three problems: the stage-2 tubes and turrets ran
on the stage-1 generator, so they were dark from the moment their stage began
(bots never rebuilt it); stage 2's run-backs were lopsided (attackers ~65 m from
a relay inside the outer wall, defenders ~25 m from the rear yard); and every
route to the courtyard tubes went past the generator, so tubes were shot out
0.4 times a match. Fixes:
- **Power relays** (`AssaultDef.relays`, box kind `relay`, 700 HP): a stage a
  relay lists runs on relays, not the generator. Deepcut's sits in the hall's
  north side yard, against its outer wall. Attackers reach it through a
  **service door** in the courtyard's east wall (z 34..38, a gate that opens at
  stage 2); defenders come round from the rear yard through a **defenders-only
  gate** in the wall that now fences the side yard off from their spawn.
  Attacker flankers weigh it ×0.45 (strongly preferred), defending Engineers
  ×0.6; the generator rebuilder skips relay stages.
- **Forward spawn** for stage 2 moved from inside the outer wall into the
  courtyard round the fallen generator (~50 m from the console). At ~35 m (just
  short of the hall) stage 2 fell in 70% of the rounds that reached it: too easy.
- **Flank corridors:** gaps at both far ends of the outer wall (z ±34..38, outside
  the wall turrets' arcs) lead into walled lanes along the boundary (x -18..12)
  that come out 15 m from the courtyard tubes. The south walkway stairs moved to
  z -32..-29 to make room.
- Balance (`npm run batch -- 16 600 deepcut`, Normal bots): seeds 1–16 went from
  generator 56% / console 19% (33% of rounds that reached it) to 56% / 25% (44%);
  seeds 100–115: 53% / 28%. Tubes shot out 0.4 → 0.9–1.6 a match; relay power cut
  ~1 a match and restored 0.2–0.7.

### Bot difficulty (2026-12-08, v0.23.0)

Players found bots too hard, so `BOT_DIFF` came down. Bot vs bot
(`npm run batch -- 16 300 terminal --diff hard,normal` with the old numbers on
one side): the old Normal beats the new Normal 16/16 (kills 89–68); the new
Normal still beats the old Easy 13/16 (79–71); the new Easy is a step below
that again (Normal beats it 16/16, 88–58).

| | reaction | turn | aim error | head | notice |
|---|---|---|---|---|---|
| Easy | 0.5 → 0.75 s | 4.5 → 3.5 | 0.085 → 0.12 | 0.05 → 0 | 2.5 → 1.6 |
| Normal | 0.32 → 0.46 s | 7.5 → 5.5 | 0.06 → 0.085 | 0.25 → 0.1 | 4 → 2.8 |
| Hard | 0.2 → 0.26 s | 11 → 9 | 0.03 → 0.042 | 0.5 → 0.35 | 6 → 4.8 |

Tactics and evasion dropped a little too (Easy 0.15/0.2 → 0.1/0.1, Normal
0.55/0.5 → 0.45/0.35, Hard 0.9/0.85 → 0.85/0.75).

### Bot senses (2026-12-07, v0.13.0)

Bots perceive like a player at a screen, not like a radar (`src/sim/bot.ts`,
tuning in `PERCEPTION`, dev panel group **perception**, plus `bots.*.notice`).
- **Spotting takes time.** An enemy in view with line of sight builds
  awareness at `spotRate()`: full speed inside ±12° of the view centre, down to
  20% at the edge of the ±100° field of view; halved 40 m beyond 8 m; ×1.6 if
  it's shooting; standing still ×0.55 (crouched ×0.35), but only far off or off
  to the side, not right in front of someone; ×2.5 where the bot was already looking
  for someone (its last known spot, a teammate's callout). A normal bot
  (notice 4) sees someone running 10 m ahead in ~0.25 s; a still, crouched
  enemy 30 m off to the side can go unseen for many seconds. An enemy seen in
  the last 2.5 s is picked up again at once. Half-noticed (30%), it turns to
  look properly.
- **Hearing gives a direction, not a position.** Gunfire (40 m, rail shots
  further), running footsteps (14 m; crouching, sliding, jumping and walking
  slowly are silent) and hits give a guess off by up to 15% of the distance.
  The old 5 m all-round bubble is gone (2 m touch only), so a crouch-walk to a
  back is possible.
- **Aim:** no turn at all in the first half of the reaction time, then a flick
  that overshoots by up to a quarter of its angle (less for smarter bots) and
  settles. A lost target is pre-aimed where it was heading, and automatic
  weapons keep firing 0.1–0.4 s after it ducks out. Smarter bots aim down sights
  with the carbine/pistol/SMG at range.
- **Looking around:** idle bots glance down the longest open sightlines to
  either side, at teammates' callouts, and now and then behind them (smarter
  bots more often).
- **Stuck:** if jumping and repathing twice don't free a bot, it sidesteps
  along what it's pressed against (fixed a bot stuck 26 s on a pillar face).
- **Balance** (`npm run batch -- 16 300 terminal --first-seed 100`, before →
  after): 36.2 → 36.3 kills/min, TTK 3.25 → 3.23 s, scores even; hard vs
  normal 124–70 → 125–69; Deepcut stage 1 taken in 41% → 47% of 32 rounds,
  stage 2 in 9% → 9%. Weapon shares moved slightly: carbine +2 points, scatter −2 (ADS at range).

## Pace pass (0.16, 2026-12-08)

UT99 speed felt too fast in play, so the whole game is about 10–15% calmer,
picked as a gentle step (movement, lethality and downtime; weapons, projectiles
and jump heights unchanged):
- **Movement:** run 9 → 7.8 m/s, crouch 4 → 3.5, ground accel 70 → 60 (same
  time to top speed), dodge 13 → 11.3, wall dodge 12 → 10.4, dodge recovery
  0.25 → 0.3 s, slide 11.5 → 10 (needs 6 m/s, was 7). Jump, gravity and the
  dodges' lift are unchanged, so every ledge and gap stays reachable (the map
  tests and the nav graph agree).
- **Lethality:** `RULES.damageScale` 0.85 scales every hit on a frame (after
  headshot and falloff), not objectives (generators); the spine cut still
  kills outright. A full-charge Rail headshot still kills through full plating.
- **Downtime:** respawn 2.5 → 3 s.
- **Matches:** score limits Ore Terminal 160 → 135, Refinery Yard 120 → 105 to
  keep ~8-minute matches; Deepcut stage clocks 300/240 → 345/275 s for the
  longer walk.
- **Bots:** the cover hold (0.8–1.6 s) now starts when the bot gets there, not
  when it sets off, so slower legs don't cut it short.
- **Measured** (`npm run batch`, same seeds, before → after): Ore Terminal 12×600 s
  37.5 → 32.0 kills/min, time-to-kill 3.29 → 3.63 s, average life 22.4 → 26.0 s;
  Refinery Yard 16×600 s 28.9 → 25.0 kills/min, 3.10 → 3.37 s, 13.8 → 15.8 s;
  scores even on both. Deepcut over 80 rounds: stage 1 taken 52% → 46% (noise
  band ±11), stage 2 11 → 10 rounds. Weapon kill shares moved under 3 points.
- The Firing Range course best time resets once (it was set at the old speed).

## Controllers (0.19, 2026-12-08)

Game controllers (Xbox / PlayStation layouts through the browser Gamepad API)
play the whole game: menus, matches, the Firing Range and watch mode. On phones
and tablets a connected controller unlocks playing (until now they could only
watch). Layout: LS move (click = dodge in the stick's direction), RS look (click
= Arc Blade), RT fire, LT aim, RB alt-fire, LB throw, D-pad ↓ alt throw, A jump,
B crouch/slide, X reload, Y role ability, D-pad ↑ last weapon, D-pad ← →
weapons (while down: the next role), Back scores, Start pause. Look has a response curve (fine near the centre) and a turn boost when the
stick is held hard over. No aim assist yet: the next step after playing it on a
real pad (with a menu toggle), then button remapping and rumble.

## Open questions

- Where friends' matches are hosted and how they join.
