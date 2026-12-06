// Emberline v0.4.0 — pure simulation core (no DOM, no Three.js).
//
// A 3D turn-based wildfire-containment puzzle. The ONE verb: ACT.
// Each turn the player performs ONE action — CUT a flammable cell
// into a firebreak, or DOUSE a cell (extinguish a burning cell, or
// wet a flammable cell so it resists ignition) — then the fire
// spreads ONE deterministic step. Contain the blaze (no burning
// cells can ignite anything new) with every cabin standing, inside
// the turn budget. Reading the wind is the skill.
//
// Every input is a discrete tap (click a cell / keyboard cursor +
// confirm), never a hold, so tap-only playtest tooling can genuinely
// play it (Tide/Cycle lessons). The wind compass and fire state show
// where things ARE (state), never where to cut: no suggested cut, no
// containment preview, no next-step oracle (Orbit lesson).
//
// Coordinates: grid cells (x east, y south, matching map rows).
//
// Deterministic: hillsides are hand-built from fixed definitions;
// the spread rules and the IDA* solver give identical results for
// identical inputs. No Math.random anywhere in the sim.
//
// Fire model (deterministic, fuel-driven):
//  - Burning cells add +1 heat per spread step to each flammable
//    4-neighbour (pine / scrub / cabin). A cell ignites when its
//    heat reaches its catch threshold (scrub 2, pine 3, cabin 3).
//    Heat persists — scorched ground stays scorched.
//  - Burning cells burn for their fuel's burn time (scrub 3, pine
//    4), then go burnt (inert). Wet cells take no heat while wet;
//    wet lasts WET_TURNS (3) spread steps, then the cell is plain
//    fuel again (heat 0 — dousing cools).
//  - Containment: the fire is contained when a forward simulation
//    of the spread (no player actions) ignites nothing beyond the
//    cells already burning or scorched, and no cabin ignites — the
//    blaze will burn itself out inside the line. The check is the
//    win condition only; it is never shown to the player as advice.
//
// Depth systems (seeded at M1, LIVE from M4):
//  (a) Wind + embers — a per-hillside wind schedule (direction the
//      wind blows TOWARD, changing on named turns) biases spread:
//      downwind neighbours take +2 heat, upwind neighbours +0,
//      crosswind +1. Every Nth turn, embers jump two cells downwind
//      (+2 heat over a single-cell break). Layered in from M4:
//      wind on Hillside 2, embers (every 4th turn) from Hillside 7.
//      Hillsides 1, 3, 4, 6 and 12 run calm by design — symmetric
//      cabin geometries where any wind starves one front and
//      trivialises the ring, plus Hillside 4's saddle corridor
//      where a south wind lets dumb play win by burnout
//      (solver-proven; see DEVLOG v0.4.0).
//  (b) Water economy — dousing costs 1 water from the tank; the
//      tank refills only by dousing a water/tanker cell (costs the
//      turn). Wet cells resist ignition for WET_TURNS turns. Live
//      from Hillside 3 (tank 4), tightening to 3 on Hillsides
//      5–10; Hillsides 1–2 run waterEnabled=false (douse is free)
//      so the core teaches clean. The solver models both systems
//      exactly, including a wind-aware admissible lower bound
//      (only cells that ignite in the no-action forward spread
//      can carry fire — actions only remove heat).
// The systems interact (M4): wind timing changes which front
// threatens the cabins; water routing changes which fronts you wet
// instead of cut; ember jumps change how thick a downwind line must
// be. A one-strategy bot (cut-only / douse-only / wind-blind) must
// fail late hillsides — proven on a synthetic board in the tests.

export const VERSION = '0.4.0';
export const SAVE_KEY = 'emberline-save-v1';

export const TOOLS = ['cut', 'douse'];
export const WET_TURNS = 3;
export const DEFAULT_TANK = 6;

// Fuel table: catch = heat needed to ignite, burn = turns burning.
export const FUEL = {
  scrub: { catch: 2, burn: 3 },
  pine: { catch: 3, burn: 4 },
  cabin: { catch: 3, burn: 1 },
};

// Cell dynamic states (flat arrays; timer meaning depends on state:
// fuel -> heat, burning -> burnLeft, wet -> wetLeft).
export const S = { FUEL: 0, BURNING: 1, BURNT: 2, CUT: 3, WET: 4 };

export const SCORE = { clear: 1000, cabin: 500, forest: 10, spareTurn: 50 };

export function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- hillsides
// Hillsides are authored as ASCII maps so the slope reads at a glance:
//   'T' pine forest   '.' scrub   '#' rock outcrop   '~' water (creek)
//   'H' cabin (protect)   'W' water tanker (refill point, seeded)
//   '*' burning scrub (initial fire)   '^' burning pine (initial fire)
// parActions is certified by the IDA* solver below (tests/bot.js
// replays it through the public act() hook); budgets sit at
// par + slack tuned so a random-act bot contains 0/50 on every
// hillside (the anti-slop gate outranks convenience — Windward
// Ledger M1 lesson).

const TERRAIN = {
  T: 'pine', '.': 'scrub', '#': 'rock', '~': 'water',
  H: 'cabin', W: 'tanker', '*': 'scrub', '^': 'pine',
};

export function parseHillside(def) {
  const rows = def.map.length;
  const cols = def.map[0].length;
  const terrain = [];
  const ignitions = [];
  const cabins = [];
  for (let y = 0; y < rows; y++) {
    if (def.map[y].length !== cols) throw new Error(`hillside ${def.id}: ragged map row ${y}`);
    for (let x = 0; x < cols; x++) {
      const ch = def.map[y][x];
      const t = TERRAIN[ch];
      if (!t) throw new Error(`hillside ${def.id}: unknown map char '${ch}'`);
      terrain.push(t);
      if (ch === '*' || ch === '^') ignitions.push(y * cols + x);
      if (t === 'cabin') cabins.push(y * cols + x);
    }
  }
  return {
    ...def,
    cols,
    rows,
    terrain,
    ignitions,
    cabins,
    windSchedule: def.windSchedule || null, // null | [{ fromTurn, dir }]
    emberEvery: def.emberEvery || 0,
    waterEnabled: !!def.waterEnabled,
    tankCap: def.tankCap ?? DEFAULT_TANK,
  };
}

export const HILLSIDES = [
  parseHillside({
    id: 1,
    name: 'First Smoke',
    hint: 'The rock holds most of the fire \u2014 but the ridge has two gaps, south and east. Cut them shut before the blaze walks out, then watch it burn itself out inside your line.',
    map: [
      'TTTTTTTTTTT',
      'T.........T',
      'T.#######.T',
      'T.#*****#.T',
      'T.#*****..T',
      'T.#.......T',
      'T.##..###.T',
      'T.........T',
      'TTTTTTTTTTT',
    ],
    budget: 9, parActions: 4,
    parPath: [
      { tool: 'cut', x: 6, y: 5 }, { tool: 'douse', x: 7, y: 4 },
      { tool: 'cut', x: 4, y: 6 }, { tool: 'cut', x: 5, y: 6 },
    ],
  }),
  parseHillside({
    id: 2,
    name: 'Windvane Ridge',
    hint: 'The lookout vane has turned \u2014 wind blows south. Downwind ground heats twice as fast, upwind ground not at all. Three gaps in the ridge, and the fire will reach them at different times. Mind the creek.',
    map: [
      'TTTTTTTTTTT',
      'T.........T',
      'T.#######.T',
      'T.#*****#.T',
      'T..*****..T',
      'T.........T',
      'T.#.....#.T',
      'T.##...##.T',
      'T....~~...T',
      'TTTTTTTTTTT',
    ],
    windSchedule: [{ fromTurn: 1, dir: 'S' }],
    budget: 10, parActions: 5,
    parPath: [
      { tool: 'douse', x: 3, y: 4 }, { tool: 'douse', x: 4, y: 5 },
      { tool: 'cut', x: 8, y: 5 }, { tool: 'cut', x: 9, y: 4 },
      { tool: 'cut', x: 4, y: 7 },
    ],
  }),
  parseHillside({
    id: 3,
    name: 'Cabin Hollow',
    hint: 'A cabin stands in the hollow, a spot fire is already lit in the clearing, and the main blaze is coming down the draw. The tank is live now \u2014 each douse costs water, refill at the tanker. Keep the windows lit.',
    map: [
      'TTTTTTTTTTT',
      'T.........T',
      'T.#######.T',
      'T.#*****#.T',
      'T.#*****..T',
      'T.#.......T',
      'T.##..###.T',
      'T........WT',
      'T...H..**.T',
      'TTTTTTTTTTT',
    ],
    waterEnabled: true, tankCap: 4,
    budget: 11, parActions: 6,
    parPath: [
      { tool: 'cut', x: 6, y: 5 }, { tool: 'douse', x: 7, y: 4 },
      { tool: 'cut', x: 6, y: 9 }, { tool: 'cut', x: 10, y: 8 },
      { tool: 'cut', x: 4, y: 7 }, { tool: 'douse', x: 5, y: 8 },
    ],
  }),
  parseHillside({
    id: 4,
    name: 'Saddleback Draw',
    hint: 'A wide saddle of pine drops south from the pocket, and the creek runs along the north wall. The air is still; the tank holds 4 and the tanker waits in the north field.',
    map: [
      'TTTTTTTTTTT',
      'T........WT',
      'T.##~~~##.T',
      'T#*******#T',
      'T#*******#T',
      'T#TTTTTTT#T',
      'T#TTTTTTT#T',
      'T#TTTTTTT#T',
      'T.........T',
      'T.........T',
      'TTTTTTTTTTT',
    ],
    waterEnabled: true, tankCap: 4,
    budget: 12, parActions: 7,
    parPath: [
      { tool: 'cut', x: 2, y: 5 }, { tool: 'cut', x: 3, y: 5 },
      { tool: 'cut', x: 4, y: 5 }, { tool: 'cut', x: 8, y: 6 },
      { tool: 'cut', x: 7, y: 6 }, { tool: 'cut', x: 5, y: 6 },
      { tool: 'cut', x: 6, y: 7 },
    ],
  }),
  parseHillside({
    id: 5,
    name: 'Village Edge',
    hint: 'Six cabins stand in a row to the south and two more face the scrub draw in the east. Wind blows south toward the village row; the tank holds 3 and the tanker waits in the north field.',
    map: [
      '###########',
      'TW........T',
      'T.########T',
      '##******..H',
      '##******..H',
      '##******###',
      '##TTTTTT###',
      '##TTTTTT###',
      '##TTTTTT###',
      '##HHHHHH###',
      'T.........T',
    ],
    windSchedule: [{ fromTurn: 1, dir: 'S' }],
    waterEnabled: true, tankCap: 3,
    budget: 13, parActions: 8,
    parPath: [
      { tool: 'cut', x: 8, y: 3 }, { tool: 'cut', x: 8, y: 4 },
      { tool: 'cut', x: 2, y: 7 }, { tool: 'cut', x: 3, y: 7 },
      { tool: 'cut', x: 7, y: 8 }, { tool: 'cut', x: 4, y: 8 },
      { tool: 'douse', x: 5, y: 8 }, { tool: 'douse', x: 6, y: 8 },
    ],
  }),
  parseHillside({
    id: 6,
    name: 'Two Rows of Windows',
    hint: 'Cabins stand north and south of the pocket \u2014 four windows above the north draw, five below the south draw. The air is still; the tank holds 3 and the tanker waits in the south field.',
    map: [
      '###HHHH####',
      '###TTTT####',
      '###TTTT####',
      '###*****###',
      '###*****###',
      '###TTTTT###',
      '###TTTTT###',
      '###TTTTT###',
      'TW........T',
      'T..HHHHH..T',
      'TTTTTTTTTTT',
    ],
    waterEnabled: true, tankCap: 3,
    budget: 14, parActions: 9,
    parPath: [
      { tool: 'cut', x: 3, y: 2 }, { tool: 'cut', x: 4, y: 2 },
      { tool: 'cut', x: 5, y: 2 }, { tool: 'cut', x: 6, y: 1 },
      { tool: 'cut', x: 3, y: 6 }, { tool: 'cut', x: 4, y: 6 },
      { tool: 'cut', x: 7, y: 7 }, { tool: 'cut', x: 6, y: 7 },
      { tool: 'cut', x: 5, y: 7 },
    ],
  }),
  parseHillside({
    id: 7,
    name: 'Vane Hollow',
    hint: 'The vane points east and embers ride it \u2014 every fourth turn they jump two cells downwind, clean over a single firebreak. Cabins stand north, east and south; the tank holds 3.',
    map: [
      '###HHH#####',
      '###TTT#####',
      '###TTT#####',
      '###*****TTH',
      '###*****TTH',
      '###*****###',
      '###TTTTT###',
      '###TTTTT###',
      '###TTTTT###',
      '###HHHHH###',
      'TW........T',
    ],
    windSchedule: [{ fromTurn: 1, dir: 'E' }],
    emberEvery: 4,
    waterEnabled: true, tankCap: 3,
    budget: 15, parActions: 10,
    parPath: [
      { tool: 'cut', x: 3, y: 2 }, { tool: 'cut', x: 8, y: 3 },
      { tool: 'cut', x: 4, y: 2 }, { tool: 'cut', x: 9, y: 4 },
      { tool: 'cut', x: 5, y: 1 }, { tool: 'cut', x: 3, y: 7 },
      { tool: 'cut', x: 7, y: 8 }, { tool: 'cut', x: 6, y: 8 },
      { tool: 'cut', x: 4, y: 8 }, { tool: 'douse', x: 5, y: 8 },
    ],
  }),
  parseHillside({
    id: 8,
    name: 'Creek Bend',
    hint: 'The creek bends along the north wall and the tanker is parked in the rocks. Wind blows west toward the wall cabins, embers jump every fourth turn; the tank holds 3.',
    map: [
      '##HHH###W##',
      '##TTT~~~###',
      '##******###',
      'HT******###',
      'HT******###',
      '##******###',
      '##TTTTTT###',
      '##TTTTTT###',
      '##TTTTTT###',
      '##TTTTTT###',
      '##HHHHHH###',
    ],
    windSchedule: [{ fromTurn: 1, dir: 'W' }],
    emberEvery: 4,
    waterEnabled: true, tankCap: 3,
    budget: 16, parActions: 11,
    parPath: [
      { tool: 'cut', x: 2, y: 1 }, { tool: 'cut', x: 1, y: 3 },
      { tool: 'cut', x: 3, y: 1 }, { tool: 'douse', x: 1, y: 4 },
      { tool: 'douse', x: 4, y: 1 }, { tool: 'cut', x: 2, y: 7 },
      { tool: 'cut', x: 7, y: 8 }, { tool: 'cut', x: 6, y: 8 },
      { tool: 'cut', x: 3, y: 8 }, { tool: 'cut', x: 4, y: 9 },
      { tool: 'cut', x: 5, y: 9 },
    ],
  }),
  parseHillside({
    id: 9,
    name: 'Tanker Track',
    hint: 'The tanker track ends at the west wall. Wind blows east down the scrub draw, embers jump every fourth turn; the tank holds 3 \u2014 refill at the west wall.',
    map: [
      '##HHHH#####',
      '##TTTT#####',
      '##TTTT#####',
      '##******..H',
      '##******..H',
      '#W******###',
      '##TTTTTT###',
      '##TTTTTT###',
      '##TTTTTT###',
      '##TTTTTT###',
      '##HHHHHH###',
    ],
    windSchedule: [{ fromTurn: 1, dir: 'E' }],
    emberEvery: 4,
    waterEnabled: true, tankCap: 3,
    budget: 17, parActions: 12,
    parPath: [
      { tool: 'cut', x: 8, y: 3 }, { tool: 'cut', x: 9, y: 4 },
      { tool: 'cut', x: 2, y: 2 }, { tool: 'cut', x: 5, y: 1 },
      { tool: 'cut', x: 4, y: 1 }, { tool: 'cut', x: 3, y: 1 },
      { tool: 'cut', x: 2, y: 8 }, { tool: 'cut', x: 3, y: 8 },
      { tool: 'cut', x: 4, y: 8 }, { tool: 'cut', x: 7, y: 9 },
      { tool: 'cut', x: 6, y: 9 }, { tool: 'cut', x: 5, y: 9 },
    ],
  }),
  parseHillside({
    id: 10,
    name: 'Seven Chimneys',
    hint: 'Seven chimneys smoke in the south row. Four more cabins stand north, and two face the east gap. Wind blows east, embers jump every fourth turn; the tank holds 3.',
    map: [
      '##HHHH#####',
      '##TTTT#####',
      '##TTTT#####',
      '##*******TH',
      '##*^^^^^*TH',
      '##*******##',
      '##TTTTTTTW#',
      '##TTTTTTT##',
      '##TTTTTTT##',
      '##TTTTTTT##',
      '##HHHHHHH##',
    ],
    windSchedule: [{ fromTurn: 1, dir: 'E' }],
    emberEvery: 4,
    waterEnabled: true, tankCap: 3,
    budget: 18, parActions: 13,
    parPath: [
      { tool: 'cut', x: 2, y: 2 }, { tool: 'cut', x: 9, y: 3 },
      { tool: 'cut', x: 3, y: 2 }, { tool: 'douse', x: 9, y: 4 },
      { tool: 'cut', x: 5, y: 1 }, { tool: 'cut', x: 4, y: 1 },
      { tool: 'cut', x: 2, y: 8 }, { tool: 'cut', x: 3, y: 8 },
      { tool: 'cut', x: 4, y: 8 }, { tool: 'cut', x: 8, y: 9 },
      { tool: 'cut', x: 7, y: 9 }, { tool: 'cut', x: 5, y: 9 },
      { tool: 'douse', x: 6, y: 9 },
    ],
  }),
  parseHillside({
    id: 11,
    name: 'Lookout Ring',
    hint: 'The creek runs down the west wall. Wind blows east away from the water, embers jump every fourth turn; the tank holds 4 \u2014 refill at the creek.',
    map: [
      '##HHHHH####',
      '##TTTTT####',
      '##TTTTT####',
      '#~*******TH',
      '#~*******TH',
      '#~*******##',
      '##TTTTTTT##',
      '##TTTTTTT##',
      '##TTTTTTT##',
      '##TTTTTTT##',
      '##HHHHHHH##',
    ],
    windSchedule: [{ fromTurn: 1, dir: 'E' }],
    emberEvery: 4,
    waterEnabled: true, tankCap: 4,
    budget: 19, parActions: 14,
    parPath: [
      { tool: 'cut', x: 2, y: 2 }, { tool: 'cut', x: 9, y: 3 },
      { tool: 'cut', x: 3, y: 2 }, { tool: 'douse', x: 9, y: 4 },
      { tool: 'cut', x: 6, y: 1 }, { tool: 'cut', x: 4, y: 1 },
      { tool: 'douse', x: 5, y: 1 }, { tool: 'cut', x: 2, y: 8 },
      { tool: 'cut', x: 3, y: 8 }, { tool: 'cut', x: 8, y: 9 },
      { tool: 'cut', x: 7, y: 9 }, { tool: 'cut', x: 4, y: 9 },
      { tool: 'douse', x: 5, y: 9 }, { tool: 'douse', x: 6, y: 9 },
    ],
  }),
  parseHillside({
    id: 12,
    name: 'Last Ridge',
    hint: 'Cabins ring the pocket on all four sides and the air is still \u2014 every draw leads to a lit window. The tank holds 9; the tanker waits in the east wall.',
    map: [
      '##HHHH#####',
      '##TTTT#####',
      '##******TTH',
      'HT******TTH',
      'HT******TTH',
      '##******#W#',
      '##TTTTTT###',
      '##TTTTTT###',
      '##TTTTTT###',
      '##TTTTTT###',
      '##HHHHHH###',
    ],
    waterEnabled: true, tankCap: 9,
    budget: 20, parActions: 15,
    parPath: [
      { tool: 'cut', x: 2, y: 1 }, { tool: 'cut', x: 3, y: 1 },
      { tool: 'cut', x: 4, y: 1 }, { tool: 'douse', x: 5, y: 1 },
      { tool: 'douse', x: 1, y: 3 }, { tool: 'douse', x: 1, y: 4 },
      { tool: 'douse', x: 9, y: 2 }, { tool: 'douse', x: 9, y: 3 },
      { tool: 'douse', x: 9, y: 4 }, { tool: 'cut', x: 2, y: 9 },
      { tool: 'cut', x: 3, y: 9 }, { tool: 'cut', x: 4, y: 9 },
      { tool: 'douse', x: 5, y: 9 }, { tool: 'douse', x: 6, y: 9 },
      { tool: 'douse', x: 7, y: 9 },
    ],
  }),
];

export function hillsideById(id) {
  return HILLSIDES.find((h) => h.id === id) || null;
}

// ---------------------------------------------------------------- grid helpers
export function inBounds(board, x, y) {
  return x >= 0 && y >= 0 && x < board.cols && y < board.rows;
}
export function idx(board, x, y) { return y * board.cols + x; }
export function cellXY(board, i) { return { x: i % board.cols, y: Math.floor(i / board.cols) }; }

export function isFlammableTerrain(t) { return t === 'pine' || t === 'scrub'; }
export function isFuelTerrain(t) { return t === 'pine' || t === 'scrub' || t === 'cabin'; }

const DIRS = [
  { dx: 0, dy: -1, name: 'N' }, { dx: 1, dy: 0, name: 'E' },
  { dx: 0, dy: 1, name: 'S' }, { dx: -1, dy: 0, name: 'W' },
];

// Wind direction blowing TOWARD on a given turn ('N'|'E'|'S'|'W'|null).
export function windAt(board, turn) {
  const sched = board.windSchedule;
  if (!sched || !sched.length) return null;
  let dir = null;
  for (const entry of sched) {
    if (turn >= entry.fromTurn) dir = entry.dir;
  }
  return dir;
}
function dirVec(name) {
  return DIRS.find((d) => d.name === name) || null;
}

// ---------------------------------------------------------------- runs
function freshState(board) {
  const n = board.cols * board.rows;
  const state = new Array(n).fill(S.FUEL);
  const timer = new Array(n).fill(0);
  for (const i of board.ignitions) {
    state[i] = S.BURNING;
    timer[i] = FUEL[board.terrain[i]].burn;
  }
  return { state, timer };
}

export function createRun(board) {
  const { state, timer } = freshState(board);
  const run = {
    board,
    state,
    timer,
    turn: 0,
    water: board.tankCap,
    time: 0,
    phase: 'playing', // 'playing' | 'won' | 'lost'
    failReason: null, // 'cabin' | 'budget'
    deniedReason: null,
    lastEvent: null, // { kind, tool, x, y, ignited, burntOut, emberJumps, scorched, cabinLost }
    burningCount: 0,
    hotCount: 0,
    cabinsStanding: board.cabins.length,
    forestLeft: 0,
    score: 0,
    scoreParts: null,
  };
  refreshDerived(run);
  return run;
}

export function startRun(hillsideId) {
  const board = hillsideById(hillsideId);
  if (!board) return null;
  return createRun(board);
}

function refreshDerived(run) {
  const { board, state } = run;
  let burning = 0, hot = 0, cabins = 0, forest = 0;
  for (let i = 0; i < state.length; i++) {
    const t = board.terrain[i];
    if (state[i] === S.BURNING) burning++;
    else if (state[i] === S.FUEL && run.timer[i] > 0) hot++;
    if (t === 'cabin' && state[i] !== S.BURNING && state[i] !== S.BURNT) cabins++;
    if (isFlammableTerrain(t) && (state[i] === S.FUEL || state[i] === S.WET)) forest++;
  }
  run.burningCount = burning;
  run.hotCount = hot;
  run.cabinsStanding = cabins;
  run.forestLeft = forest;
}

export function finishScore(run) {
  const cabins = run.cabinsStanding * SCORE.cabin;
  const forest = run.forestLeft * SCORE.forest;
  if (run.phase === 'won') {
    const spare = Math.max(0, run.board.budget - run.turn) * SCORE.spareTurn;
    run.scoreParts = { clear: SCORE.clear, cabins, forest, spare };
    run.score = SCORE.clear + cabins + forest + spare;
  } else {
    run.scoreParts = { cabins, forest };
    run.score = cabins + forest;
  }
  return run.score;
}

// Clear ranks by actions vs solver par: S ≤ par+1, A ≤ par+4, B otherwise.
export function rankFor(run) {
  if (run.phase !== 'won') return null;
  if (run.turn <= run.board.parActions + 1) return 'S';
  if (run.turn <= run.board.parActions + 4) return 'A';
  return 'B';
}

// ---------------------------------------------------------------- spread
// One deterministic spread step over (state, timer) for the given
// turn number (the turn AFTER the player's action). Mutates the
// arrays; returns { ignited: [idx...], burntOut: [idx...], cabinLost }.
let heatScratch = null;
function spreadStep(board, state, timer, turn) {
  const { cols, rows, terrain } = board;
  const wind = windAt(board, turn);
  const wv = wind ? dirVec(wind) : null;
  if (!heatScratch || heatScratch.length < state.length) heatScratch = new Array(state.length).fill(0);
  const heatAdd = heatScratch;
  heatAdd.fill(0, 0, state.length);
  const emberHits = [];
  const burningNow = [];
  for (let i = 0; i < state.length; i++) {
    if (state[i] === S.BURNING) burningNow.push(i);
  }
  for (const i of burningNow) {
    const { x, y } = cellXY(board, i);
    for (const d of DIRS) {
      const nx = x + d.dx, ny = y + d.dy;
      if (!inBounds(board, nx, ny)) continue;
      const ni = idx(board, nx, ny);
      if (state[ni] !== S.FUEL) continue; // wet/cut/burnt/burning take no heat
      if (!isFuelTerrain(terrain[ni])) continue;
      let add = 1;
      if (wv) {
        if (d.dx === wv.dx && d.dy === wv.dy) add = 2; // downwind
        else if (d.dx === -wv.dx && d.dy === -wv.dy) add = 0; // upwind
      }
      heatAdd[ni] += add;
    }
    // Ember jump: every Nth turn, embers land two cells downwind.
    if (wv && board.emberEvery > 0 && turn > 0 && turn % board.emberEvery === 0) {
      const ex = x + wv.dx * 2, ey = y + wv.dy * 2;
      if (inBounds(board, ex, ey)) {
        const ei = idx(board, ex, ey);
        if (state[ei] === S.FUEL && isFuelTerrain(terrain[ei])) { heatAdd[ei] += 2; emberHits.push(ei); }
      }
    }
  }
  const ignited = [];
  const scorched = [];
  let cabinLost = false;
  for (let i = 0; i < state.length; i++) {
    if (state[i] === S.FUEL && heatAdd[i] > 0) {
      timer[i] += heatAdd[i];
      if (timer[i] >= FUEL[terrain[i]].catch) {
        state[i] = S.BURNING;
        timer[i] = FUEL[terrain[i]].burn;
        ignited.push(i);
        if (terrain[i] === 'cabin') cabinLost = true;
      } else {
        scorched.push(i);
      }
    }
  }
  const burntOut = [];
  for (const i of burningNow) {
    timer[i] -= 1;
    if (timer[i] <= 0) {
      state[i] = S.BURNT;
      timer[i] = 0;
      burntOut.push(i);
    }
  }
  for (let i = 0; i < state.length; i++) {
    if (state[i] === S.WET) {
      timer[i] -= 1;
      if (timer[i] <= 0) {
        state[i] = S.FUEL;
        timer[i] = 0;
      }
    }
  }
  return { ignited, burntOut, cabinLost, emberHits, scorched };
}

// Containment: forward-simulate the spread (no player actions). The
// fire is contained when nothing ignites beyond the cells already
// burning or scorched, and no cabin ignites — it will burn itself
// out inside the line. This is the win condition only; it is never
// surfaced to the player as advice (no oracle).
export function isContained(board, state, timer, turn) {
  const involved = new Set();
  let burning = 0;
  for (let i = 0; i < state.length; i++) {
    if (state[i] === S.BURNING) { involved.add(i); burning++; }
    else if (state[i] === S.FUEL && timer[i] > 0) involved.add(i);
  }
  if (burning === 0) return true;
  // Wind-aware fast reject: accumulate the heat the CURRENTLY
  // burning cells will definitely deliver over their remaining
  // burn (wind bias + ember jumps included, new ignitions ignored
  // — a lower bound). If any plain fuel cell reaches its catch
  // threshold, it ignites in the forward sim — not contained.
  {
    const { cols, rows, terrain } = board;
    let maxBurn = 0;
    const burningCells = [];
    for (let i = 0; i < state.length; i++) {
      if (state[i] === S.BURNING) { burningCells.push(i); if (timer[i] > maxBurn) maxBurn = timer[i]; }
    }
    const heatLB = new Map();
    for (let s = 1; s <= maxBurn; s++) {
      const simTurn = turn + s;
      const wind = windAt(board, simTurn);
      const wv = wind ? dirVec(wind) : null;
      for (const i of burningCells) {
        if (timer[i] < s) continue;
        const x = i % cols;
        const y = (i / cols) | 0;
        for (const d of DIRS) {
          const nx = x + d.dx, ny = y + d.dy;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          const ni = ny * cols + nx;
          if (state[ni] !== S.FUEL || timer[ni] !== 0) continue;
          if (!isFuelTerrain(terrain[ni])) continue;
          let add = 1;
          if (wv) {
            if (d.dx === wv.dx && d.dy === wv.dy) add = 2;
            else if (d.dx === -wv.dx && d.dy === -wv.dy) add = 0;
          }
          if (add > 0) heatLB.set(ni, (heatLB.get(ni) || 0) + add);
        }
        if (wv && board.emberEvery > 0 && simTurn % board.emberEvery === 0) {
          const ex = x + wv.dx * 2, ey = y + wv.dy * 2;
          if (ex >= 0 && ey >= 0 && ex < cols && ey < rows) {
            const ei = ey * cols + ex;
            if (state[ei] === S.FUEL && timer[ei] === 0 && isFuelTerrain(terrain[ei])) {
              heatLB.set(ei, (heatLB.get(ei) || 0) + 2);
            }
          }
        }
      }
    }
    for (const [ni, h] of heatLB) {
      if (h >= FUEL[terrain[ni]].catch) return false;
    }
  }
  // Calm-air fast reject (kept for the common case): summed
  // burnLeft of burning neighbours reaches catch.
  if (!board.windSchedule && !board.emberEvery) {
    const { cols, rows, terrain } = board;
    for (let i = 0; i < state.length; i++) {
      if (state[i] !== S.FUEL || timer[i] !== 0) continue;
      if (!isFuelTerrain(terrain[i])) continue;
      const x = i % cols;
      const y = (i / cols) | 0;
      let heat = 0;
      for (const d of DIRS) {
        const nx = x + d.dx, ny = y + d.dy;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const ni = ny * cols + nx;
        if (state[ni] === S.BURNING) heat += timer[ni];
      }
      if (heat >= FUEL[terrain[i]].catch) return false;
    }
  }
  const s = state.slice();
  const t = timer.slice();
  let simTurn = turn;
  for (let step = 0; step < 120; step++) {
    simTurn += 1;
    const res = spreadStep(board, s, t, simTurn);
    if (res.cabinLost) return false;
    for (const i of res.ignited) {
      if (!involved.has(i)) return false;
    }
    let anyBurning = false;
    for (let i = 0; i < s.length; i++) if (s[i] === S.BURNING) { anyBurning = true; break; }
    if (!anyBurning) return true;
  }
  return false;
}

// ---------------------------------------------------------------- actions
// Denial reasons (named, free, never silent):
//  'offboard' 'badcell' 'none' 'badtool'
//  cut: 'rock' 'water' 'tanker' 'cabin' 'burning' 'burnt' 'cut'
//  douse: 'rock' 'water' 'cabin' 'burnt' 'cut' 'wet' 'emptytank' 'tankfull'
export function cutDenial(board, state, x, y) {
  if (!inBounds(board, x, y)) return 'offboard';
  const i = idx(board, x, y);
  const t = board.terrain[i];
  if (t === 'rock') return 'rock';
  if (t === 'water') return 'water';
  if (t === 'tanker') return 'tanker';
  if (t === 'cabin') return 'cabin';
  if (state[i] === S.BURNING) return 'burning';
  if (state[i] === S.BURNT) return 'burnt';
  if (state[i] === S.CUT) return 'cut';
  return null;
}

export function douseDenial(board, state, water, x, y) {
  if (!inBounds(board, x, y)) return 'offboard';
  const i = idx(board, x, y);
  const t = board.terrain[i];
  if (t === 'rock') return 'rock';
  if (t === 'cabin') return 'cabin';
  if (t === 'water' || t === 'tanker') {
    if (!board.waterEnabled) return 'water';
    return water >= board.tankCap ? 'tankfull' : null; // refill
  }
  if (state[i] === S.BURNT) return 'burnt';
  if (state[i] === S.CUT) return 'cut';
  if (state[i] === S.WET) return 'wet';
  if (board.waterEnabled && water <= 0) return 'emptytank';
  return null;
}

// Apply one action's direct effect (no spread). Assumes legality was
// checked. Returns the event kind: 'cut' | 'douse' | 'wet' | 'refill'.
function applyAction(board, state, timer, waterRef, tool, x, y) {
  const i = idx(board, x, y);
  const t = board.terrain[i];
  if (tool === 'cut') {
    state[i] = S.CUT;
    timer[i] = 0;
    return 'cut';
  }
  // douse
  if (t === 'water' || t === 'tanker') {
    waterRef.value = board.tankCap;
    return 'refill';
  }
  if (board.waterEnabled) waterRef.value -= 1;
  if (state[i] === S.BURNING) {
    state[i] = S.BURNT;
    timer[i] = 0;
    return 'douse';
  }
  state[i] = S.WET;
  timer[i] = WET_TURNS;
  return 'wet';
}

// One player action: CUT or DOUSE cell (x, y), then the fire spreads
// one deterministic step.
//  - A successful action consumes the turn; denied actions cost 0,
//    change nothing, and NAME the reason (run.deniedReason).
//  - After the spread: cabin ignited -> lost ('cabin'); contained
//    -> won (checked before the budget fail, so containing on the
//    last turn still wins); budget spent without containment ->
//    lost ('budget').
// Returns true when the action happened.
export function act(run, tool, x, y) {
  run.deniedReason = null;
  run.lastEvent = null;
  if (run.phase !== 'playing') { run.deniedReason = 'none'; return false; }
  if (!TOOLS.includes(tool)) { run.deniedReason = 'badtool'; return false; }
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
    run.deniedReason = 'badcell'; return false;
  }
  const board = run.board;
  const denial = tool === 'cut'
    ? cutDenial(board, run.state, x, y)
    : douseDenial(board, run.state, run.water, x, y);
  if (denial) { run.deniedReason = denial; return false; }

  const waterRef = { value: run.water };
  const kind = applyAction(board, run.state, run.timer, waterRef, tool, x, y);
  run.water = waterRef.value;
  run.turn += 1;

  const res = spreadStep(board, run.state, run.timer, run.turn);
  run.lastEvent = {
    kind, tool, x, y,
    ignited: res.ignited.map((i) => cellXY(board, i)),
    burntOut: res.burntOut.map((i) => cellXY(board, i)),
    emberJumps: (res.emberHits || []).map((i) => cellXY(board, i)),
    scorched: (res.scorched || []).map((i) => cellXY(board, i)),
    cabinLost: res.cabinLost,
  };
  refreshDerived(run);

  if (res.cabinLost) {
    run.phase = 'lost';
    run.failReason = 'cabin';
    finishScore(run);
  } else if (isContained(board, run.state, run.timer, run.turn)) {
    run.phase = 'won';
    finishScore(run);
  } else if (run.turn >= board.budget) {
    run.phase = 'lost';
    run.failReason = 'budget';
    finishScore(run);
  } else {
    run.score = run.cabinsStanding * SCORE.cabin + run.forestLeft * SCORE.forest;
  }
  return true;
}

// Every action the player could legally take right now (state, not
// advice — used by bots and the solver's action filter).
export function legalActions(board, state, water) {
  const out = [];
  for (let y = 0; y < board.rows; y++) {
    for (let x = 0; x < board.cols; x++) {
      if (!cutDenial(board, state, x, y)) out.push({ tool: 'cut', x, y });
      if (!douseDenial(board, state, water, x, y)) out.push({ tool: 'douse', x, y });
    }
  }
  return out;
}

// ---------------------------------------------------------------- solver
// Exact minimum-action solver: iterative-deepening DFS (IDA*) over
// (cell-state grid, turn, water) with every successful act()
// costing 1 (denied acts are no-ops and never solver moves).
// Certifies each hillside's par under the FULL rules (wind schedule
// + ember jumps + water economy modeled exactly as act() applies
// them). IDA* with a transposition table (hash -> max remaining
// depth already explored) keeps memory bounded where BFS over full
// grids would explode; the first solution found at the shallowest
// depth limit is optimal. The deepening starts at an admissible
// lower bound (cabinPathLowerBound: vertex-disjoint fire-to-cabin
// paths, each costing at least one action to block) instead of 1
// — exact, since the bound never overestimates; on hillsides
// whose every fire path leads to a distinct cabin the bound is
// tight and certification is near-instant even at par 15.
//
// Action generation is pruned to moves that can matter for
// containment-par:
//  - CUT scorched cells, cells next to the fire, "gap" cells (fuel
//    touching a barrier — rock/water/tanker/cut/burnt/edge) within
//    `reach` (default 3, Manhattan) of the fire, and cells next to
//    cabins. Cutting a cell weakly dominates wetting it for
//    containment (permanent vs WET_TURNS, same cost), so the full
//    solver never needs pre-emptive wets.
//  - DOUSE front burning cells (those threatening fuel or a cabin;
//    interior burning cells burn out harmlessly) — extinguishing is
//    the one thing cut cannot do — plus refills when the water
//    economy is live.
// The onlyDouse variant keeps the honest douse-only action set
// (extinguish + wet scorched/adjacent cells + refill). A filler cut
// keeps the search complete when no relevant action exists.
//
// Options (bot gates):
//  { onlyCut: true }   — cut-only one-strategy bot
//  { onlyDouse: true } — douse-only one-strategy bot (refills count)
//  { ignoreWind: true }— wind-blind bot (solves as if calm, no embers)
//  { reach: n }        — gap-cell search radius (default 3)
//  { maxStates: n }    — node cap (returns null past it)
//
// Returns { actions, path } where path is a list of {tool, x, y},
// or null if unsolvable within the budget.

function hashState(board, state, timer, turn, water) {
  const codes = new Array(state.length);
  for (let i = 0; i < state.length; i++) codes[i] = state[i] * 8 + Math.min(7, timer[i]);
  return String.fromCharCode(...codes) + '|' + turn + '|' + water;
}

function isBarrierCell(board, state, x, y) {
  if (!inBounds(board, x, y)) return true; // off the hillside
  const i = idx(board, x, y);
  const t = board.terrain[i];
  if (t === 'rock' || t === 'water' || t === 'tanker') return true;
  return state[i] === S.CUT || state[i] === S.BURNT;
}

function solverMoves(board, state, timer, water, opts, remaining = 99) {
  const reach = opts.reach ?? 3;
  const frontier = [];
  const nearFire = new Set(); // frontier + 4-neighbours
  for (let i = 0; i < state.length; i++) {
    if (state[i] === S.BURNING || (state[i] === S.FUEL && timer[i] > 0)) {
      frontier.push(i);
      nearFire.add(i);
    }
  }
  for (const i of frontier) {
    const { x, y } = cellXY(board, i);
    for (const d of DIRS) {
      const nx = x + d.dx, ny = y + d.dy;
      if (inBounds(board, nx, ny)) nearFire.add(idx(board, nx, ny));
    }
  }
  // Fuel-distance from the fire region (through fuel/wet cells).
  // Fire advances at most 1 cell per turn (2 on ember turns), so a
  // cut on a cell farther than the remaining depth cannot change
  // containment within the limit — prune it.
  const maxReach = board.emberEvery > 0 ? remaining * 2 : remaining;
  const dist = new Array(state.length).fill(Infinity);
  const queue = [];
  for (const i of frontier) { dist[i] = 0; queue.push(i); }
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q];
    const { x, y } = cellXY(board, i);
    for (const d of DIRS) {
      const nx = x + d.dx, ny = y + d.dy;
      if (!inBounds(board, nx, ny)) continue;
      const ni = idx(board, nx, ny);
      if (dist[ni] !== Infinity) continue;
      if (!isFuelTerrain(board.terrain[ni])) continue;
      if (state[ni] === S.CUT || state[ni] === S.BURNT) continue;
      dist[ni] = dist[i] + 1;
      queue.push(ni);
    }
  }
  const moves = [];
  const seenMove = new Set();
  const push = (tool, x, y, prio) => {
    const k = tool + ':' + x + ',' + y;
    if (!seenMove.has(k)) { seenMove.add(k); moves.push({ tool, x, y, prio }); }
  };
  if (!opts.onlyDouse) {
    // Cuts: scorched / next-to-fire / gap cells within reach / cabin-adjacent.
    const cutCells = new Map(); // idx -> prio (lower = try first)
    const addCut = (i, prio) => {
      if (!cutCells.has(i) || prio < cutCells.get(i)) cutCells.set(i, prio);
    };
    for (const i of nearFire) addCut(i, state[i] === S.FUEL && timer[i] > 0 ? 2 : 4);
    for (const ci of board.cabins) {
      const { x, y } = cellXY(board, ci);
      for (const d of DIRS) {
        const nx = x + d.dx, ny = y + d.dy;
        if (inBounds(board, nx, ny)) addCut(idx(board, nx, ny), 1);
      }
    }
    for (const i of frontier) {
      const { x, y } = cellXY(board, i);
      for (let dy = -reach; dy <= reach; dy++) {
        for (let dx = -reach; dx <= reach; dx++) {
          if (Math.abs(dx) + Math.abs(dy) > reach) continue;
          const nx = x + dx, ny = y + dy;
          if (!inBounds(board, nx, ny)) continue;
          const ni = idx(board, nx, ny);
          if (!isFlammableTerrain(board.terrain[ni])) continue;
          // Gap cell: fuel touching a barrier — sealing it can
          // complete a fireline. Interior fuel far from barriers
          // is never a par move (fire reaches it later anyway).
          for (const d of DIRS) {
            if (isBarrierCell(board, state, nx + d.dx, ny + d.dy)) { addCut(ni, 0); break; }
          }
        }
      }
    }
    for (const [i, prio] of cutCells) {
      if (dist[i] > maxReach) continue;
      const { x, y } = cellXY(board, i);
      if (!cutDenial(board, state, x, y)) push('cut', x, y, prio);
    }
  }
  if (!opts.onlyCut) {
    // Douses: front burning cells. Dousing a burning cell that
    // threatens a single fuel cell is dominated by cutting that
    // cell (permanent, same cost) — so the full solver only douses
    // multi-threat burning cells and cabin threats. The honest
    // douse-only set keeps every front douse.
    for (let i = 0; i < state.length; i++) {
      if (state[i] !== S.BURNING) continue;
      const { x, y } = cellXY(board, i);
      let threats = 0;
      let cabinThreat = false;
      for (const d of DIRS) {
        const nx = x + d.dx, ny = y + d.dy;
        if (!inBounds(board, nx, ny)) continue;
        const ni = idx(board, nx, ny);
        if (state[ni] === S.FUEL && isFuelTerrain(board.terrain[ni])) {
          threats += 1;
          if (board.terrain[ni] === 'cabin') cabinThreat = true;
        }
      }
      if (threats === 0) continue;
      if (!opts.onlyDouse && threats < 2 && !cabinThreat) continue;
      if (!douseDenial(board, state, water, x, y)) push('douse', x, y, cabinThreat ? 1 : 3);
    }
    if (opts.onlyDouse) {
      for (const i of nearFire) {
        const { x, y } = cellXY(board, i);
        if (!douseDenial(board, state, water, x, y)) push('douse', x, y, 4);
      }
    }
    if (board.waterEnabled && water < board.tankCap) {
      for (let i = 0; i < state.length; i++) {
        if (board.terrain[i] !== 'water' && board.terrain[i] !== 'tanker') continue;
        const { x, y } = cellXY(board, i);
        if (!douseDenial(board, state, water, x, y)) push('douse', x, y, 5);
      }
    }
  }
  if (moves.length === 0) {
    // Filler: cut the first cuttable cell (a legal act that passes
    // the turn) so the search stays complete.
    outer: for (let y = 0; y < board.rows; y++) {
      for (let x = 0; x < board.cols; x++) {
        if (!cutDenial(board, state, x, y)) { push('cut', x, y, 9); break outer; }
      }
    }
  }
  moves.sort((a, b) => a.prio - b.prio);
  return moves.map(({ tool, x, y }) => ({ tool, x, y }));
}

// Maximum number of vertex-disjoint paths from burning cells to
// cabin cells through fuel cells (state FUEL/BURNING/WET on
// pine/scrub/cabin terrain; CUT/BURNT/rock/water/tanker block).
// Unit vertex capacities via Dinic max-flow on the split graph.
//
// Wind-aware (M4): only cells that ignite in the no-action forward
// spread can carry fire. Player actions only remove fuel/heat
// (cut, douse, wet), never add heat, so the ignition set under any
// play is a subset of the no-action ignition set (monotonicity).
// Upwind cells that never catch — and cabins the blaze can never
// reach before burning out — need no action and are excluded.
// Without this, wind toward one cabin row made the opposite row
// look threatening and the bound overestimated (H6/H12 lesson).
function cabinPathLowerBound(board, state, timer, turn) {
  const { cols, rows, terrain } = board;
  const n = cols * rows;
  const everIgnited = new Set();
  {
    const s = state.slice();
    const t = timer.slice();
    for (let i = 0; i < n; i++) if (s[i] === S.BURNING) everIgnited.add(i);
    let simTurn = turn;
    for (let step = 0; step < 120; step++) {
      simTurn += 1;
      const res = spreadStep(board, s, t, simTurn);
      for (const i of res.ignited) everIgnited.add(i);
      let anyBurning = false;
      for (let i = 0; i < n; i++) if (s[i] === S.BURNING) { anyBurning = true; break; }
      if (!anyBurning) break;
    }
  }
  const passable = (i) => isFuelTerrain(terrain[i])
    && (state[i] === S.FUEL || state[i] === S.BURNING || state[i] === S.WET)
    && everIgnited.has(i);
  // Node ids: cell i -> in 2i, out 2i+1; source 2n, sink 2n+1.
  const SRC = 2 * n;
  const SNK = 2 * n + 1;
  const graph = Array.from({ length: 2 * n + 2 }, () => []);
  const addEdge = (u, v, cap) => {
    graph[u].push({ to: v, cap, rev: graph[v].length });
    graph[v].push({ to: u, cap: 0, rev: graph[u].length - 1 });
  };
  let cabins = 0;
  for (let i = 0; i < n; i++) {
    if (!passable(i)) continue;
    addEdge(2 * i, 2 * i + 1, 1); // vertex capacity 1
    if (state[i] === S.BURNING) addEdge(SRC, 2 * i, 1);
    if (terrain[i] === 'cabin') { addEdge(2 * i + 1, SNK, 1); cabins++; }
    const x = i % cols;
    const y = (i / cols) | 0;
    for (const d of DIRS) {
      const nx = x + d.dx, ny = y + d.dy;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      const ni = ny * cols + nx;
      if (passable(ni)) addEdge(2 * i + 1, 2 * ni, 1);
    }
  }
  if (cabins === 0) return 0;
  let flow = 0;
  const level = new Array(2 * n + 2);
  const it = new Array(2 * n + 2);
  const bfs = () => {
    level.fill(-1);
    level[SRC] = 0;
    const q = [SRC];
    for (let h = 0; h < q.length; h++) {
      const u = q[h];
      for (const e of graph[u]) {
        if (e.cap > 0 && level[e.to] < 0) { level[e.to] = level[u] + 1; q.push(e.to); }
      }
    }
    return level[SNK] >= 0;
  };
  const dfsFlow = (u, f) => {
    if (u === SNK) return f;
    for (; it[u] < graph[u].length; it[u]++) {
      const e = graph[u][it[u]];
      if (e.cap > 0 && level[e.to] === level[u] + 1) {
        const pushed = dfsFlow(e.to, Math.min(f, e.cap));
        if (pushed > 0) {
          e.cap -= pushed;
          graph[e.to][e.rev].cap += pushed;
          return pushed;
        }
      }
    }
    return 0;
  };
  while (bfs()) {
    it.fill(0);
    let pushed;
    while ((pushed = dfsFlow(SRC, Infinity)) > 0) flow += pushed;
  }
  return flow;
}

function solveFromState(board, start, maxActions, opts = {}) {
  const maxNodes = opts.maxStates ?? 6000000;
  const simBoard = opts.ignoreWind
    ? { ...board, windSchedule: null, emberEvery: 0 }
    : board;

  if (isContained(simBoard, start.state, start.timer, start.turn)) {
    return { actions: 0, path: [] };
  }
  const tt = new Map(); // hash -> max remaining depth fully explored
  let nodes = 0;
  let capped = false;

  // Child ordering score: fewer burning cells and fewer threatened
  // plain cells first (greedy-best-first within IDA* — the search
  // stays exact, it just dives toward containment first).
  function childScore(s, t) {
    let burning = 0;
    let threatened = 0;
    const { cols, rows, terrain } = board;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === S.BURNING) burning += 1;
      else if (s[i] === S.FUEL && t[i] === 0 && isFuelTerrain(terrain[i])) {
        const x = i % cols;
        const y = (i / cols) | 0;
        for (const d of DIRS) {
          const nx = x + d.dx, ny = y + d.dy;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          if (s[ny * cols + nx] === S.BURNING) { threatened += 1; break; }
        }
      }
    }
    return burning * 2 + threatened;
  }

  function dfs(state, timer, turn, water, g, limit, path) {
    if (g >= limit || capped) return false;
    const moves = solverMoves(simBoard, state, timer, water, opts, limit - g);
    const children = [];
    for (const mv of moves) {
      const s = state.slice();
      const t = timer.slice();
      const waterRef = { value: water };
      applyAction(simBoard, s, t, waterRef, mv.tool, mv.x, mv.y);
      const nt = turn + 1;
      const res = spreadStep(simBoard, s, t, nt);
      if (res.cabinLost) continue;
      nodes += 1;
      if (nodes > maxNodes) { capped = true; return false; }
      children.push({ mv, s, t, water: waterRef.value, nt, score: childScore(s, t) });
    }
    children.sort((a, b) => a.score - b.score);
    for (const child of children) {
      const remaining = limit - (g + 1);
      const key = hashState(board, child.s, child.t, child.nt, child.water);
      const explored = tt.get(key);
      if (explored !== undefined && explored >= remaining) continue;
      path.push(child.mv);
      if (isContained(simBoard, child.s, child.t, child.nt)) return true;
      if (dfs(child.s, child.t, child.nt, child.water, g + 1, limit, path)) return true;
      path.pop();
      tt.set(key, remaining);
    }
    return false;
  }

  // Admissible lower bound (exactness preserved): the maximum
  // number of vertex-disjoint fuel paths from burning cells to
  // cabin cells, restricted to cells that ignite in the no-action
  // forward spread (see cabinPathLowerBound — wind-aware since
  // M4). Every such cabin path must be blocked or the cabin
  // ignites in the forward spread (a cabin ignition is a loss
  // even when the cabin was scorched first), and one action acts
  // on exactly one cell, so it can block at most one
  // vertex-disjoint path. Wet cells count as fuel (a wet block
  // still costs the action on that path); ember jumps can only
  // add threats beyond 4-neighbour paths and the water economy
  // can only raise the true cost, so the bound never overestimates
  // the actions needed. IDA* therefore starts at this limit
  // instead of 1.
  const lowerBound = cabinPathLowerBound(simBoard, start.state, start.timer, start.turn);
  for (let limit = Math.max(1, lowerBound); limit <= maxActions; limit++) {
    const path = [];
    if (dfs(start.state, start.timer, start.turn, start.water, 0, limit, path)) {
      // With an admissible bound the first success uses the full
      // limit; report the path length so a bound regression can
      // never silently overstate par.
      return { actions: path.length, path: [...path] };
    }
    if (capped) return null;
  }
  return null;
}

export function solve(board, opts = {}) {
  const { state, timer } = freshState(board);
  return solveFromState(board, {
    state, timer, turn: 0, water: board.tankCap,
  }, board.budget, opts);
}

export function solveFrom(run, opts = {}) {
  if (run.phase !== 'playing') return null;
  return solveFromState(run.board, {
    state: run.state.slice(), timer: run.timer.slice(),
    turn: run.turn, water: run.water,
  }, run.board.budget - run.turn, opts);
}

// ---------------------------------------------------------------- save
export function defaultSave() {
  return {
    version: 1,
    unlocked: 1,
    best: {},
    settings: {
      volume: 0.8,
      shake: 100,
      music: true,
      sfx: true,
      muted: false,
      flash: true,
      textSize: 'normal',
      contrast: false,
    },
  };
}

export function serializeSave(save) {
  return JSON.stringify(save);
}

export function parseSave(text) {
  const base = defaultSave();
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object') return base;
    if (typeof data.unlocked === 'number') base.unlocked = clamp(Math.floor(data.unlocked), 1, HILLSIDES.length);
    if (data.best && typeof data.best === 'object') {
      for (const [k, v] of Object.entries(data.best)) {
        if (v && typeof v.score === 'number') {
          base.best[k] = {
            score: v.score,
            actions: typeof v.actions === 'number' ? v.actions : 0,
            rank: ['S', 'A', 'B'].includes(v.rank) ? v.rank : null,
          };
        }
      }
    }
    if (data.settings && typeof data.settings === 'object') {
      Object.assign(base.settings, data.settings);
    }
    return base;
  } catch {
    return base;
  }
}

export function recordBest(save, hillsideId, result) {
  const prev = save.best[hillsideId];
  if (!prev || result.score > prev.score) {
    save.best[hillsideId] = { score: result.score, actions: result.actions || 0, rank: result.rank || null };
  }
  if (result.won) {
    save.unlocked = Math.max(save.unlocked, Math.min(HILLSIDES.length, hillsideId + 1));
  }
  return save;
}

export function isHillsideUnlocked(save, hillsideId) {
  return hillsideId <= (save.unlocked || 1);
}

// ---------------------------------------------------------------- feedback tiers
export const FEEDBACK_TIERS = {
  small: { trauma: [0.10, 0.20], hitStop: 0 },
  medium: { trauma: [0.30, 0.50], hitStop: 0.05 },
  large: { trauma: [0.70, 1.00], hitStop: 0.12 },
};
export const FEEDBACK = {
  cut: { tier: 'small', trauma: 0.12, hitStop: 0, sfx: 'cut', particles: 8, flash: 0 },
  douse: { tier: 'medium', trauma: 0.30, hitStop: 0.05, sfx: 'douse', particles: 20, flash: 0.10 },
  wet: { tier: 'small', trauma: 0.10, hitStop: 0, sfx: 'wet', particles: 10, flash: 0 },
  refill: { tier: 'small', trauma: 0.12, hitStop: 0, sfx: 'refill', particles: 12, flash: 0.05 },
  denied: { tier: 'small', trauma: 0.16, hitStop: 0, sfx: 'denied', particles: 6, flash: 0 },
  ignition: { tier: 'medium', trauma: 0.32, hitStop: 0.05, sfx: 'ignition', particles: 16, flash: 0.12 },
  ember: { tier: 'medium', trauma: 0.36, hitStop: 0.05, sfx: 'ember', particles: 22, flash: 0.14 },
  cabinLost: { tier: 'large', trauma: 0.8, hitStop: 0.12, sfx: 'cabinLost', particles: 50, flash: 0.3 },
  burntOut: { tier: 'small', trauma: 0.1, hitStop: 0, sfx: 'burntOut', particles: 6, flash: 0 },
  clear: { tier: 'large', trauma: 0.85, hitStop: 0.12, sfx: 'clear', particles: 70, flash: 0.45 },
  fail: { tier: 'large', trauma: 0.75, hitStop: 0.12, sfx: 'fail', particles: 40, flash: 0.25 },
  restart: { tier: 'small', trauma: 0.12, hitStop: 0, sfx: 'restart', particles: 8, flash: 0 },
};
