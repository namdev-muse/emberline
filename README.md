# Emberline

A 3D turn-based wildfire-containment puzzle built with Three.js. One dusk pine-forest hillside, one blaze on the move, one crew with a saw and a water tank. Cut firebreaks, douse spot fires, and contain the fire before it takes the cabins. Reading the hillside is the skill.

**Status: v0.3.0 — M3 feel & juice** (12 hillsides, solver pars 4 → 15 strictly increasing by 1, budgets par+5; ranks S ≤ par+1 / A ≤ par+4. Every event now fires a full feedback bundle — cut / douse / wet / refill / named denials with a red X at the refused cell / per-cell ignition bursts / ember jumps / cabin lost / burnt-out / containment / fail / restart — with scorched ground darkening toward ignition in the world, a cursor beam + coordinate readout, a brass wind compass, a water-tank gauge, and generative music that lifts with containment and pulses when a cabin is threatened. The two depth systems — wind schedule + ember jumps, and the water-tank economy — remain sim-complete and unit-tested but **locked in the UI** behind "?" chips that name their locks; all 12 hillsides still run in calm air with a sealed tank so the core verb is taught clean. M4 unlocks them.) Local play: `npm run serve` (port 8958), then open the printed URL.

![Emberline menu — the demo crew at work behind the panels](docs/screenshots/menu-1280x720.png)

![Hillside gameplay — cutting a firebreak ahead of the front](docs/screenshots/gameplay-1280x720.png)

12 hand-crafted hillsides with solver-certified pars in a rising difficulty curve (par 4 → 15, +1 per hillside, no cliff), a live animated menu (a demo crew replays the solver route behind the panels), full feedback bundles for every event (saw-cut / douse splash / wet ground / named denials / ignition flare / containment bell / fail / restart — burnt ground stays black, saved cabins keep their windows lit, smoke thins as the fire is contained), Web Audio SFX + generative music that lifts as containment closes in, particles / trauma shake / hit-stop, per-hillside best scores with S/A/B clear ranks, accessibility toggles, and bot-verified sim rules. **Depth systems (seeded at M1, locked):** wind blows the spread downwind (+2 heat downwind, +0 upwind) and every Nth turn embers jump two cells downwind over single-cell breaks; each douse costs 1 water and the tank refills only at water/tanker cells, while wet ground resists ignition for 3 turns. The systems interact: wind timing decides where breaks must be two cells thick, and the tank decides when you can afford to wet them instead.

## How to play

- **One action per turn.** Pick a tool — **CUT** a flammable cell into a firebreak, or **DOUSE** a cell (extinguish a burning cell, or wet flammable ground so it resists ignition) — then click a cell, or move the cursor with arrow keys / WASD and press Enter. After your action, the fire spreads one deterministic step: burning cells heat their neighbours (scrub catches fast, pine slower; scorched, smoking ground is about to catch). Discrete taps only, never holds.
- **Contain the blaze** — no burning cell can ignite anything new — with **every cabin standing**, inside the turn budget. Win is checked before the budget fail, so containing on the last turn still wins.
- Denied actions cost nothing and always name the reason ("Rock won't cut", "It's burning — douse it", "That's a cabin — protect it, don't touch it"). There is **no suggested cut**: reading the hillside is the skill. Restart is instant with a fresh hillside — failure is cheap.
- Score: 1000 for containment + 500 per cabin saved + 10 per forest cell left standing + 50 per turn spare. Best score and rank (S within 1 action of par · A within 4 · B any other clear) are saved per hillside; clearing unlocks the next.
- **Wind + embers** and the **water tank** arrive in later hillsides (the ? chips name their locks). For now the air is calm and the tank is sealed — learn the cut and the douse first.

## Hillsides (12)

| # | Hillside | Size | Cabins | Par actions | Budget (turns) | Identity |
|---|----------|------|--------|-------------|----------------|----------|
| 1 | First Smoke | 11×9 | 0 | 4 | 9 | Teaching hillside — a wide fire wave boxed in rock with two gaps (south + east); seal them before the blaze walks out |
| 2 | Windvane Ridge | 11×10 | 0 | 5 | 10 | Three gaps reached at different times, a creek to read; the lookout vane is still — calm air, spread-reading is the lesson |
| 3 | Cabin Hollow | 11×10 | 1 | 6 | 11 | A cabin in the hollow, a spot fire already lit in the clearing, the main blaze coming down the draw — seal, douse, keep the windows lit |
| 4 | Saddleback Draw | 11×11 | 0 | 7 | 12 | One wide pine saddle south of the pocket, creek along the north wall, tanker waiting in the north field |
| 5 | Village Edge | 11×11 | 8 | 8 | 13 | Six cabins in a south row, two more facing a scrub draw in the east — the fire sits in the pocket between them |
| 6 | Two Rows of Windows | 11×11 | 9 | 9 | 14 | Cabin rows north and south of the pocket, pine draws on both sides |
| 7 | Vane Hollow | 11×11 | 10 | 10 | 15 | Cabins north, east and south; every draw runs through pine and the vane is still |
| 8 | Creek Bend | 11×11 | 11 | 11 | 16 | Creek bends along the north wall, tanker parked in the rocks, cabins north, west and south |
| 9 | Tanker Track | 11×11 | 12 | 12 | 17 | Tanker track ends at the west wall; a scrub draw runs east between cabin rows north and south |
| 10 | Seven Chimneys | 11×11 | 13 | 13 | 18 | Seven chimneys in the south row, four cabins north, two facing the east gap; pine crowns burn in the pocket |
| 11 | Lookout Ring | 11×11 | 14 | 14 | 19 | Creek down the west wall, cabins north, east and south — the ring is nearly closed |
| 12 | Last Ridge | 11×11 | 15 | 15 | 20 | Cabins ring the pocket on all four sides; every draw out of the fire leads to a lit window |

## Design rules

- **One verb: act.** Discrete taps only, never holds — so tap-only playtest tooling can genuinely play it.
- **No oracle:** no suggested cut, no containment preview, no next-step hint. The HUD shows state only (turns, burning count with trend, smoking count, tank gauge, cabin pips, wind compass, cursor readout). Feedback shows where things *are* (flames, smoke, ground darkening toward ignition, blackened ground), never where to act.
- **Every denied act names its reason** (rock / water / tanker / cabin / burning / burnt / cut / wet / empty tank / full tank / off the hillside) — never silence.
- Budgets sit at solver par + 5, so flailing spends the turns before luck can seal every gap (random-act bot: 0/50 per hillside; greedy flame-chasing, spam and pass bots lose everywhere).
- **Depth systems seeded at M1:** wind schedule + ember jumps and the water economy are sim-complete and unit-tested (including a synthetic gate where cut-only, douse-only and wind-blind solvers all fail), locked in the UI until later milestones.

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
                      # greedy/spam/pass bots lose; random-act 0/50 per hillside
npm run render-check  # headless browser: menu over live demo, real keyboard/click acts,
                      # named denials, locked chips, autopilot clear at par, deep links, a11y
npm run screenshots   # size sweep 1280x720 / 2560x1080 / 1080x2340 + hillsides 2/3 + fail
```

## License

MIT — see [LICENSE](LICENSE).
