# Emberline

A 3D turn-based wildfire-containment puzzle built with Three.js. One dusk pine-forest hillside, one blaze on the move, one crew with a saw and a water tank. Cut firebreaks, douse spot fires, and contain the fire before it takes the cabins. Reading the hillside is the skill.

**Status: v1.0.0 — released** (M6 release: version-only bump from the playtested v0.5.0 build — no gameplay, feel or UI code changed; M5 PEAK scorecard avg 2.5, no category below 2; final live playthrough FUN GO. **M5 presentation:** (12 hillsides, solver pars 4 → 15 strictly increasing by 1, budgets par+5; ranks S ≤ par+1 / A ≤ par+4. Wind + embers and the water-tank economy are live, layered one system at a time: wind on Hillside 2, the tank on Hillside 3, both together from Hillside 5, ember jumps (every 4th turn) from Hillside 7. Hillsides 1, 3, 4, 6 and 12 run calm by design — symmetric cabin rings where any wind starves one front and trivialises the puzzle, plus Hillside 4's saddle corridor where a south wind lets dumb play win by burnout (all solver-proven; see DEVLOG). One-strategy solvers (cut-only / douse-only / wind-blind) fail the late hillsides; greedy, spam, pass and random bots lose everywhere. **M5 presentation:** selective bloom (flame cores, lit windows and the lookout lamp only), environment lighting, a painted dusk-gradient sky, three-depth ridge layers, framing pines and a north silhouette row, four-tier jittered pines, cabins with porches/woodpiles/window frames, moss-capped outcrops, a braced lookout tower with catwalk railing, white-hot flame cores, an ember-breathing menu title, and a wrapping hint pill. Adaptive quality drops bloom on software/weak renderers so the game stays playable.) Local play: `npm run serve` (port 8958), then open the printed URL.

![Emberline menu — the demo crew at work behind the panels](docs/screenshots/menu-1280x720.png)

![Hillside gameplay — cutting a firebreak ahead of the front](docs/screenshots/gameplay-1280x720.png)

12 hand-crafted hillsides with solver-certified pars in a rising difficulty curve (par 4 → 15, +1 per hillside, no cliff), a live animated menu (a demo crew replays the solver route behind the panels), full feedback bundles for every event (saw-cut / douse splash / wet ground / named denials / ignition flare / containment bell / fail / restart — burnt ground stays black, saved cabins keep their windows lit, smoke thins as the fire is contained), Web Audio SFX + generative music that lifts as containment closes in, particles / trauma shake / hit-stop, per-hillside best scores with S/A/B clear ranks, accessibility toggles, and bot-verified sim rules. **Depth systems (live since M4):** wind blows the spread downwind (+2 heat downwind, +0 upwind) and every 4th turn on ember hillsides, embers jump two cells downwind over single-cell breaks; each douse costs 1 water and the tank refills only at water/tanker cells, while wet ground resists ignition for 3 turns. The systems interact: wind timing decides where breaks must be two cells thick, and the tank decides when you can afford to wet them instead — cut-only lines leak downwind, douse-only crews run dry.

## How to play

- **One action per turn.** Pick a tool — **CUT** a flammable cell into a firebreak, or **DOUSE** a cell (extinguish a burning cell, or wet flammable ground so it resists ignition) — then click a cell, or move the cursor with arrow keys / WASD and press Enter. After your action, the fire spreads one deterministic step: burning cells heat their neighbours (scrub catches fast, pine slower; scorched, smoking ground is about to catch). Discrete taps only, never holds.
- **Contain the blaze** — no burning cell can ignite anything new — with **every cabin standing**, inside the turn budget. Win is checked before the budget fail, so containing on the last turn still wins.
- Denied actions cost nothing and always name the reason ("Rock won't cut", "It's burning — douse it", "That's a cabin — protect it, don't touch it"). There is **no suggested cut**: reading the hillside is the skill. Restart is instant with a fresh hillside — failure is cheap.
- Score: 1000 for containment + 500 per cabin saved + 10 per forest cell left standing + 50 per turn spare. Best score and rank (S within 1 action of par · A within 4 · B any other clear) are saved per hillside; clearing unlocks the next.
- **Wind + embers:** the brass compass shows where the wind blows *toward*. Downwind ground heats twice as fast, upwind ground not at all; on ember hillsides, every 4th turn embers jump two cells downwind over single-cell breaks. Watch the compass, the lookout vane and the smoke lean.
- **Water tank:** each douse costs 1 water (gauge in the HUD). Refill by dousing a water/tanker cell — that costs the turn. Wet ground resists ignition for 3 turns. Wind arrives on Hillside 2, the tank on Hillside 3, embers on Hillside 7; late hillsides need both systems.

## Hillsides (12)

| # | Hillside | Size | Cabins | Par actions | Budget (turns) | Wind · Tank | Identity |
|---|----------|------|--------|-------------|----------------|-------------|----------|
| 1 | First Smoke | 11×9 | 0 | 4 | 9 | calm · sealed | Teaching hillside — a wide fire wave boxed in rock with two gaps (south + east); seal them before the blaze walks out |
| 2 | Windvane Ridge | 11×10 | 0 | 5 | 10 | S · sealed | Wind arrives: three gaps reached at different times, a creek to read; downwind heats twice as fast |
| 3 | Cabin Hollow | 11×10 | 1 | 6 | 11 | calm · tank 4 | The tank arrives: a cabin in the hollow, a spot fire already lit, the main blaze coming down the draw |
| 4 | Saddleback Draw | 11×11 | 0 | 7 | 12 | calm · tank 4 | One wide pine saddle south of the pocket, creek along the north wall, tanker in the north field |
| 5 | Village Edge | 11×11 | 8 | 8 | 13 | S · tank 3 | Both systems: six cabins in a south row under a south wind, two more facing a scrub draw in the east |
| 6 | Two Rows of Windows | 11×11 | 9 | 9 | 14 | calm · tank 3 | Cabin rows north and south of the pocket, pine draws on both sides; still air, tight tank |
| 7 | Vane Hollow | 11×11 | 10 | 10 | 15 | E · embers/4 · tank 3 | Embers arrive: cabins north, east and south; every draw runs through pine, jumps clear single breaks |
| 8 | Creek Bend | 11×11 | 11 | 11 | 16 | W · embers/4 · tank 3 | Creek bends along the north wall, tanker in the rocks, west wind toward the wall cabins |
| 9 | Tanker Track | 11×11 | 12 | 12 | 17 | E · embers/4 · tank 3 | Tanker track ends at the west wall; east wind down the scrub draw between cabin rows north and south |
| 10 | Seven Chimneys | 11×11 | 13 | 13 | 18 | E · embers/4 · tank 3 | Seven chimneys in the south row, four cabins north, two facing the east gap; pine crowns burn in the pocket |
| 11 | Lookout Ring | 11×11 | 14 | 14 | 19 | E · embers/4 · tank 4 | Creek down the west wall, east wind away from the water — refill trips cross the hillside |
| 12 | Last Ridge | 11×11 | 15 | 15 | 20 | calm · tank 9 | Cabins ring the pocket on all four sides; still air, big tank, every draw leads to a lit window |

## Design rules

- **One verb: act.** Discrete taps only, never holds — so tap-only playtest tooling can genuinely play it.
- **No oracle:** no suggested cut, no containment preview, no next-step hint. The HUD shows state only (turns, burning count with trend, smoking count, tank gauge, cabin pips, wind compass, cursor readout). Feedback shows where things *are* (flames, smoke, ground darkening toward ignition, blackened ground), never where to act.
- **Every denied act names its reason** (rock / water / tanker / cabin / burning / burnt / cut / wet / empty tank / full tank / off the hillside) — never silence.
- Budgets sit at solver par + 5, so flailing spends the turns before luck can seal every gap (random-act bot: 0/50 per hillside; greedy flame-chasing, spam and pass bots lose everywhere).
- **Depth systems live (M4):** wind schedule + ember jumps and the water economy are sim-complete, unit-tested and live per hillside (see table). Cut-only / douse-only / wind-blind solvers fail the late hillsides (full matrix in the M4 milestone log; two documented exceptions — H6 calm water hillside where cuts are the core verb, H9 east draw which optimal cuts alone can seal). The solver's lower bound is wind-aware: only cells that ignite in the no-action forward spread can carry fire, since actions only remove heat.

## Tech

- Three.js **0.160.0** pinned via jsdelivr import map (`three` + `three/addons/`), no build step, static files.
- `physics.js` is a pure, deterministic simulation core (grid hillsides, cut/douse/spread rules, named denials, exact IDA* solver over cell-state grid + turn + water, wind/ember/water rules — no DOM/Three.js, no randomness). `game.js` is the presentation layer (rendering, input, audio, feel, screen stack).
- ACES tone mapping, shadow-casting dusk key light, procedural canvas ground textures, layered-cone pines, gabled cabins with lit windows, lookout tower with flag + wind vane, ridge silhouettes + dusk sun disc. Custom fire-lookout map-table UI kit (charred-wood panels, brass corner screws, stencilled labels) — no generic defaults, no neon.
- Web Audio synth SFX + generative music that lifts as containment closes. Accessibility toggles: shake %, reduce flashing, text size, high contrast.

## Tests

```sh
npm test              # smoke + bot gates
npm run smoke         # sim rules (cut/douse/spread/denials/win/fail/score/rank/save,
                      # par certification, seeded wind/ember + water rules, one-strategy gate)
npm run bot           # anti-slop gates: solver clears all 12 hillsides at par;
                      # greedy/spam/pass bots lose; random-act 0/50 per hillside;
                      # M4 depth gates (wind-blind plans fail; cut/douse-only fail late)
npm run render-check  # headless browser: menu over live demo, real keyboard/click acts,
                      # named denials, locked + live wind/tank HUD, autopilot clear, deep links, a11y
npm run screenshots   # size sweep 1280x720 / 2560x1080 / 1080x2340 + hillsides 2/3 + fail
```

## License

MIT — see [LICENSE](LICENSE).
