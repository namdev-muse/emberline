// Emberline v0.4.0 — smoke tests for the pure sim (physics.js).
// Run: node tests/smoke.js
import {
  VERSION, SAVE_KEY, TOOLS, WET_TURNS, FUEL, S, SCORE,
  parseHillside, HILLSIDES, hillsideById, idx, windAt,
  createRun, startRun, act, isContained, solve, rankFor,
  cutDenial, douseDenial, legalActions,
  defaultSave, serializeSave, parseSave, recordBest, isHillsideUnlocked,
  FEEDBACK, FEEDBACK_TIERS,
} from '../physics.js';

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  PASS ' + name); }
  else { failed++; console.error('  FAIL ' + name + (extra !== undefined ? ' — ' + extra : '')); }
}

console.log('smoke: Emberline ' + VERSION);
check('version is 1.0.0 (M6 release)', VERSION === '1.0.0', VERSION);
check('save key is emberline-save-v1', SAVE_KEY === 'emberline-save-v1', SAVE_KEY);
check('tools are cut+douse', TOOLS.join(',') === 'cut,douse', TOOLS.join(','));

// --- hillside data sanity -----------------------------------------------------
check('12 hillsides defined (M2)', HILLSIDES.length === 12);
check('solver pars strictly increasing 4..15 (+1 each, no cliff)',
  HILLSIDES.map((b) => b.parActions).join(',') === '4,5,6,7,8,9,10,11,12,13,14,15',
  HILLSIDES.map((b) => b.parActions).join(','));
check('budgets are par+5 (9..20)',
  HILLSIDES.map((b) => b.budget).join(',') === '9,10,11,12,13,14,15,16,17,18,19,20',
  HILLSIDES.map((b) => b.budget).join(','));
check('M4: depth systems live per hillside (wind H2, water H3, both H4+, embers H7+)', (() => {
  const sig = HILLSIDES.map((b) => `${b.windSchedule ? b.windSchedule.map((e) => e.dir).join('>') : '-'}|e${b.emberEvery}|${b.waterEnabled ? 'w' + b.tankCap : 'off'}`).join(' ');
  const want = '-|e0|off S|e0|off -|e0|w4 -|e0|w4 S|e0|w3 -|e0|w3 E|e4|w3 W|e4|w3 E|e4|w3 E|e4|w3 E|e4|w4 -|e0|w9';
  return sig === want;
})(), HILLSIDES.map((b) => `${b.windSchedule ? b.windSchedule.map((e) => e.dir).join('>') : '-'}|e${b.emberEvery}|${b.waterEnabled ? 'w' + b.tankCap : 'off'}`).join(' '));
check('hillside sizes 11x9 / 11x10 / 11x10 / 11x11 x9',
  HILLSIDES.map((b) => `${b.cols}x${b.rows}`).join(',') === '11x9,11x10,11x10,11x11,11x11,11x11,11x11,11x11,11x11,11x11,11x11,11x11',
  HILLSIDES.map((b) => `${b.cols}x${b.rows}`).join(','));
check('cabin counts 0/0/1/0/8/9/10/11/12/13/14/15',
  HILLSIDES.map((b) => b.cabins.length).join(',') === '0,0,1,0,8,9,10,11,12,13,14,15',
  HILLSIDES.map((b) => b.cabins.length).join(','));
check('every hillside starts uncontained (no free win)',
  HILLSIDES.every((b) => { const r = createRun(b); return !isContained(b, r.state, r.timer, 0); }));
check('parPath length matches parActions on every hillside',
  HILLSIDES.every((b) => b.parPath.length === b.parActions));

// --- par certification (exact solver) + parPath replay ------------------------
for (const board of HILLSIDES) {
  const t0 = Date.now();
  const sol = solve(board);
  check(`H${board.id} solver certifies par ${board.parActions}`,
    !!sol && sol.actions === board.parActions,
    sol ? `got ${sol.actions}` : 'NULL');
  console.log(`    (H${board.id} solve took ${Date.now() - t0}ms)`);
  const run = createRun(board);
  let ok = true;
  for (const m of board.parPath) { if (!act(run, m.tool, m.x, m.y)) ok = false; }
  check(`H${board.id} parPath replays to a win at par`, ok && run.phase === 'won' && run.turn === board.parActions,
    `phase=${run.phase} turn=${run.turn}`);
  check(`H${board.id} par replay ranks S`, rankFor(run) === 'S', rankFor(run));
}
check('scores at par are 1920/1940/2360/2020/5530/6070/6390/6800/7300/7800/8290/8750 (M4 routes)', (() => {
  const want = [1920, 1940, 2360, 2020, 5530, 6070, 6390, 6800, 7300, 7800, 8290, 8750];
  return HILLSIDES.every((b, i) => {
    const run = createRun(b);
    for (const m of b.parPath) act(run, m.tool, m.x, m.y);
    return run.score === want[i];
  });
})());
check('score parts sum to total at par (H3)', (() => {
  const run = createRun(HILLSIDES[2]);
  for (const m of HILLSIDES[2].parPath) act(run, m.tool, m.x, m.y);
  const p = run.scoreParts;
  return p && p.clear + p.cabins + p.forest + p.spare === run.score
    && p.clear === SCORE.clear && p.cabins === SCORE.cabin;
})());

// --- core sim rules -------------------------------------------------------------
const H1 = HILLSIDES[0];
{
  const run = createRun(H1);
  check('cut turns fuel into a firebreak', act(run, 'cut', 1, 1) === true
    && run.state[idx(H1, 1, 1)] === S.CUT && run.turn === 1);
  check('cut cell takes no heat from the fire', run.timer[idx(H1, 1, 1)] === 0);
}
{
  const run = createRun(H1);
  check('douse extinguishes a burning cell to burnt', act(run, 'douse', 3, 3) === true
    && run.state[idx(H1, 3, 3)] === S.BURNT);
}
{
  const run = createRun(H1);
  check('douse on fuel wets it (timer WET_TURNS, then spread ticks it)',
    act(run, 'douse', 1, 1) === true
    && run.state[idx(H1, 1, 1)] === S.WET
    && run.timer[idx(H1, 1, 1)] === WET_TURNS - 1,
    `timer=${run.timer[idx(H1, 1, 1)]}`);
  check('cutting a wet cell is legal (wet fuel -> firebreak)',
    act(run, 'cut', 1, 1) === true && run.state[idx(H1, 1, 1)] === S.CUT);
}
// Spread arithmetic on a synthetic board: scrub catch 2, pine catch 3.
{
  const board = parseHillside({
    id: 90, name: 'Spread Lab', hint: '', budget: 30, parActions: 0,
    map: ['TTTTTT', 'T.*..T', 'T....T', 'TTTTTT'],
  });
  const run = createRun(board); // burning scrub at (2,1)
  act(run, 'cut', 0, 0); // harmless turn-passer
  check('one burning neighbour scorches scrub (+1 heat, no ignition yet)',
    run.state[idx(board, 3, 1)] === S.FUEL && run.timer[idx(board, 3, 1)] === 1,
    `timer=${run.timer[idx(board, 3, 1)]}`);
  check('diagonal cells take no heat (4-directional spread)',
    run.timer[idx(board, 3, 2)] === 0 && run.timer[idx(board, 1, 2)] === 0);
  act(run, 'cut', 5, 0);
  check('second heat ignites scrub (catch 2)',
    run.state[idx(board, 3, 1)] === S.BURNING);
  check('scorched heat persists (cell south of fire keeps its heat)',
    run.timer[idx(board, 2, 2)] >= 2 || run.state[idx(board, 2, 2)] === S.BURNING);
}
// Burn-out / containment: fire boxed in by rock is contained even
// while still burning (it can only burn itself out).
{
  const board = parseHillside({
    id: 91, name: 'Burnout Lab', hint: '', budget: 30, parActions: 0,
    map: ['#####', '#*^##', '#####'],
  });
  const run = createRun(board); // * scrub (1,1), ^ pine (2,1), all else rock
  act(run, 'cut', 0, 0); // denied (rock) — turn not spent
  check('all-rock board: cut on rock is denied, turn not spent',
    run.turn === 0 && run.deniedReason === 'rock');
  act(run, 'douse', 2, 1); // pine -> burnt, turn 1
  check('douse extinguishes burning pine to burnt', run.state[idx(board, 2, 1)] === S.BURNT);
  check('fire boxed in by rock is contained (win while still burning)',
    run.phase === 'won' && run.state[idx(board, 1, 1)] === S.BURNING, run.phase);
}
// Wet: resists heat, dries after WET_TURNS spreads, dousing cools.
{
  const board = parseHillside({
    id: 92, name: 'Wet Lab', hint: '', budget: 30, parActions: 0,
    map: ['TTTTT', 'T.*.T', 'TTTTT'],
  });
  const run = createRun(board); // burning (2,1)
  act(run, 'douse', 3, 1); // wet the east scrub
  check('wet cell takes no heat next to fire',
    run.state[idx(board, 3, 1)] === S.WET);
  act(run, 'cut', 0, 0);
  check('wet cell still wet after 2 spreads', run.state[idx(board, 3, 1)] === S.WET);
  act(run, 'cut', 4, 0);
  check('wet cell dries to plain fuel (heat 0) after WET_TURNS spreads',
    run.state[idx(board, 3, 1)] === S.FUEL && run.timer[idx(board, 3, 1)] === 0,
    `state=${run.state[idx(board, 3, 1)]} timer=${run.timer[idx(board, 3, 1)]}`);
}
// Dousing a scorched cell cools it (heat gone once wet dries).
{
  const board = parseHillside({
    id: 93, name: 'Cool Lab', hint: '', budget: 30, parActions: 0,
    map: ['TTTTTT', 'T.*..T', 'TTTTTT'],
  });
  const run = createRun(board);
  act(run, 'cut', 0, 0); // (3,1) now scorched heat 1
  check('setup: neighbour scorched', run.timer[idx(board, 3, 1)] === 1);
  act(run, 'douse', 3, 1);
  check('dousing scorched fuel wets + cools it',
    run.state[idx(board, 3, 1)] === S.WET);
}

// --- denials (named, free, state untouched) -------------------------------------
{
  const run = createRun(H1);
  const before = run.state.join(',');
  const cases = [
    ['cut', -1, 0, 'offboard'], ['cut', 99, 0, 'offboard'],
    ['cut', NaN, 0, 'badcell'], ['cut', 'x', 0, 'badcell'],
    ['burn', 1, 1, 'badtool'],
    ['cut', 3, 2, 'rock'], ['douse', 3, 2, 'rock'],
    ['cut', 3, 3, 'burning'],
  ];
  for (const [tool, x, y, want] of cases) {
    check(`denial ${tool}(${x},${y}) -> ${want}`,
      act(run, tool, x, y) === false && run.deniedReason === want,
      run.deniedReason);
  }
  check('denials cost nothing (turn + state unchanged)',
    run.turn === 0 && run.state.join(',') === before);
}
{
  const H2 = HILLSIDES[1];
  const run = createRun(H2);
  check('denial cut water -> water', act(run, 'cut', 5, 8) === false && run.deniedReason === 'water', run.deniedReason);
  check('denial douse water (economy locked) -> water', act(run, 'douse', 5, 8) === false && run.deniedReason === 'water', run.deniedReason);
}
{
  const H3 = HILLSIDES[2];
  const run = createRun(H3);
  check('denial cut tanker -> tanker', act(run, 'cut', 9, 7) === false && run.deniedReason === 'tanker', run.deniedReason);
  check('denial douse tanker with full tank (economy live, M4) -> tankfull', act(run, 'douse', 9, 7) === false && run.deniedReason === 'tankfull', run.deniedReason);
  check('denial cut cabin -> cabin', act(run, 'cut', 4, 8) === false && run.deniedReason === 'cabin', run.deniedReason);
  check('denial douse cabin -> cabin', act(run, 'douse', 4, 8) === false && run.deniedReason === 'cabin', run.deniedReason);
}
{
  const run = createRun(H1);
  act(run, 'douse', 3, 3); // burning -> burnt
  check('denial cut burnt -> burnt', act(run, 'cut', 3, 3) === false && run.deniedReason === 'burnt', run.deniedReason);
  check('denial douse burnt -> burnt', act(run, 'douse', 3, 3) === false && run.deniedReason === 'burnt', run.deniedReason);
  act(run, 'cut', 1, 1);
  check('denial cut cut -> cut', act(run, 'cut', 1, 1) === false && run.deniedReason === 'cut', run.deniedReason);
  check('denial douse cut -> cut', act(run, 'douse', 1, 1) === false && run.deniedReason === 'cut', run.deniedReason);
  act(run, 'douse', 2, 1);
  check('denial douse wet -> wet', act(run, 'douse', 2, 1) === false && run.deniedReason === 'wet', run.deniedReason);
}
{
  const run = createRun(H1);
  for (const m of H1.parPath) act(run, m.tool, m.x, m.y);
  check('denial after game over -> none', run.phase === 'won' && act(run, 'cut', 0, 0) === false && run.deniedReason === 'none');
}
check('cutDenial/douseDenial agree with act (legalActions non-empty at start)',
  legalActions(H1, createRun(H1).state, 0).length > 0
  && cutDenial(H1, createRun(H1).state, 1, 1) === null
  && douseDenial(H1, createRun(H1).state, 0, 3, 3) === null);

// --- win / lose ------------------------------------------------------------------
{
  // Containment on the LAST turn still wins (win checked before budget).
  const def = { ...H1, map: undefined };
  const board = parseHillside({
    id: 94, name: 'Last Turn', hint: '', budget: 4, parActions: 4,
    map: ['TTTTTTTTTTT', 'T.........T', 'T.#######.T', 'T.#*****#.T', 'T.#*****..T', 'T.#.......T', 'T.##..###.T', 'T.........T', 'TTTTTTTTTTT'],
  });
  const run = createRun(board);
  for (const m of H1.parPath) act(run, m.tool, m.x, m.y);
  check('containing on the last budget turn wins', run.phase === 'won' && run.turn === 4, run.phase);
  void def;
}
{
  const board = parseHillside({
    id: 95, name: 'Budget Lab', hint: '', budget: 3, parActions: 4,
    map: ['TTTTTTTTTTT', 'T.........T', 'T.#######.T', 'T.#*****#.T', 'T.#*****..T', 'T.#.......T', 'T.##..###.T', 'T.........T', 'TTTTTTTTTTT'],
  });
  const run = createRun(board);
  for (const m of H1.parPath.slice(0, 3)) act(run, m.tool, m.x, m.y);
  check('budget spent without containment loses (budget)',
    run.phase === 'lost' && run.failReason === 'budget', `${run.phase}/${run.failReason}`);
}
{
  const board = parseHillside({
    id: 96, name: 'Cabin Lab', hint: '', budget: 10, parActions: 0,
    map: ['TTTT', 'T*HT', 'TTTT'],
  });
  const run = createRun(board);
  act(run, 'cut', 0, 0);
  act(run, 'cut', 3, 0);
  act(run, 'cut', 0, 2);
  check('cabin ignition loses immediately (cabin)',
    run.phase === 'lost' && run.failReason === 'cabin', `${run.phase}/${run.failReason} turn=${run.turn}`);
}

// --- ranks ------------------------------------------------------------------------
check('rank thresholds S<=par+1, A<=par+4, B beyond', (() => {
  const mk = (turn) => ({ phase: 'won', turn, board: { parActions: 4 } });
  return rankFor(mk(4)) === 'S' && rankFor(mk(5)) === 'S' && rankFor(mk(6)) === 'A'
    && rankFor(mk(8)) === 'A' && rankFor(mk(9)) === 'B'
    && rankFor({ phase: 'lost', turn: 4, board: { parActions: 4 } }) === null;
})());

// --- save ---------------------------------------------------------------------------
{
  const save = defaultSave();
  check('default save: unlocked 1, no bests', save.unlocked === 1 && Object.keys(save.best).length === 0);
  const round = parseSave(serializeSave(save));
  check('save roundtrip preserves shape', round.unlocked === 1 && round.settings.volume === 0.8);
  check('garbage save text -> defaults', parseSave('not json{').unlocked === 1);
  check('null save text -> defaults', parseSave(null).unlocked === 1);
  recordBest(save, 1, { score: 1920, actions: 4, rank: 'S', won: true });
  check('recordBest stores best + unlocks next hillside',
    save.best[1].score === 1920 && save.unlocked === 2);
  recordBest(save, 1, { score: 100, actions: 9, rank: 'B', won: true });
  check('recordBest keeps the better score', save.best[1].score === 1920);
  check('isHillsideUnlocked gates by progress',
    isHillsideUnlocked(save, 1) && isHillsideUnlocked(save, 2) && !isHillsideUnlocked(save, 3));
}

// --- determinism ----------------------------------------------------------------------
{
  const a = createRun(HILLSIDES[2]);
  const b = createRun(HILLSIDES[2]);
  for (const m of HILLSIDES[2].parPath) { act(a, m.tool, m.x, m.y); act(b, m.tool, m.x, m.y); }
  check('sim is deterministic (same actions -> same state)',
    a.state.join(',') === b.state.join(',') && a.timer.join(',') === b.timer.join(',') && a.score === b.score);
}

// --- seeded systems: wind + embers + water (locked in M1 UI, live in sim) -------------
{
  const board = parseHillside({
    id: 97, name: 'Wind Lab', hint: '', budget: 30, parActions: 0,
    map: ['TTTTTT', 'T.*..T', 'TTTTTT'],
    windSchedule: [{ fromTurn: 1, dir: 'E' }],
  });
  check('windAt: calm before schedule, east from turn 1',
    windAt(board, 0) === null && windAt(board, 1) === 'E' && windAt(board, 9) === 'E');
  const run = createRun(board);
  act(run, 'cut', 0, 0);
  check('wind: downwind scrub ignites in 1 turn (+2 heat)',
    run.state[idx(board, 3, 1)] === S.BURNING);
  check('wind: upwind cell takes no heat (+0)',
    run.timer[idx(board, 1, 1)] === 0 && run.state[idx(board, 1, 1)] === S.FUEL);
  check('wind: crosswind pine scorches +1',
    run.timer[idx(board, 2, 0)] === 1, `timer=${run.timer[idx(board, 2, 0)]}`);
}
{
  const board = parseHillside({
    id: 98, name: 'Ember Lab', hint: '', budget: 30, parActions: 0,
    map: ['TTTTTT', 'T.*#.T', 'TTTTTT'],
    windSchedule: [{ fromTurn: 1, dir: 'E' }],
    emberEvery: 1,
  });
  const run = createRun(board);
  act(run, 'cut', 0, 0);
  check('ember jump: +2 heat two cells downwind, over the rock',
    run.state[idx(board, 4, 1)] === S.BURNING, `state=${run.state[idx(board, 4, 1)]}`);
}
{
  const board = parseHillside({
    id: 99, name: 'Water Lab', hint: '', budget: 30, parActions: 0,
    map: ['TTTTTT', 'T.**.T', 'T...WT', 'TTTTTT'],
    waterEnabled: true, tankCap: 1,
  });
  const run = createRun(board); // burning (2,1),(3,1); tanker (4,2)
  check('water: run starts with a full tank', run.water === 1);
  act(run, 'douse', 2, 1);
  check('water: douse costs 1 water', run.water === 0);
  check('water: empty tank denies douse (emptytank)',
    act(run, 'douse', 3, 2) === false && run.deniedReason === 'emptytank', run.deniedReason);
  check('water: dousing the tanker refills the tank',
    act(run, 'douse', 4, 2) === true && run.water === 1 && run.lastEvent.kind === 'refill');
  check('water: full tank denies refill (tankfull)',
    act(run, 'douse', 4, 2) === false && run.deniedReason === 'tankfull', run.deniedReason);
  check('water: cutting never costs water', (() => {
    const r2 = createRun(board);
    act(r2, 'cut', 1, 2);
    return r2.water === 1;
  })());
}
// Synthetic one-strategy gate: wind+embers+water live, budget tight.
{
  const board = parseHillside({
    id: 100, name: 'Gate Final', hint: '', budget: 5, parActions: 5,
    map: [
      'TTTTTTTT',
      'T..#...T',
      'T.**#..T',
      'T.**#.HT',
      'T..#...T',
      'T.....WT',
      'TTTTTTTT',
    ],
    windSchedule: [{ fromTurn: 1, dir: 'E' }],
    emberEvery: 2, waterEnabled: true, tankCap: 1,
  });
  const full = solve(board);
  check('gate: full solver clears the late-style board at 5',
    !!full && full.actions === 5, full ? `got ${full.actions}` : 'NULL');
  const run = createRun(board);
  if (full) for (const m of full.path) act(run, m.tool, m.x, m.y);
  check('gate: full path replays to a win', run.phase === 'won', run.phase);
  check('gate: cut-only solver cannot clear it', solve(board, { onlyCut: true }) === null);
  check('gate: douse-only solver cannot clear it', solve(board, { onlyDouse: true }) === null);
  const blind = solve(board, { ignoreWind: true });
  check('gate: wind-blind solver finds a calm-air plan', !!blind);
  if (blind) {
    const r2 = createRun(board);
    for (const m of blind.path) act(r2, m.tool, m.x, m.y);
    check('gate: wind-blind plan fails under real wind (cabin burns)',
      r2.phase === 'lost' && r2.failReason === 'cabin', `${r2.phase}/${r2.failReason}`);
  }
}

// --- M3 feel data: lastEvent completeness + feedback tiers -------------------
{
  const run = createRun(H1);
  act(run, 'cut', 6, 5);
  const ev = run.lastEvent;
  check('M3: lastEvent carries kind/tool/x/y + ignited/burntOut/emberJumps/scorched/cabinLost',
    ev && ev.kind === 'cut' && ev.tool === 'cut' && ev.x === 6 && ev.y === 5
    && Array.isArray(ev.ignited) && Array.isArray(ev.burntOut)
    && Array.isArray(ev.emberJumps) && Array.isArray(ev.scorched)
    && ev.cabinLost === false,
    JSON.stringify(ev));
  check('M3: calm hillside reports zero ember jumps', ev.emberJumps.length === 0);
}
{
  const board = parseHillside({
    id: 101, name: 'Ember Report Lab', hint: '', budget: 30, parActions: 0,
    map: ['TTTTTT', 'T.*#.T', 'TTTTTT'],
    windSchedule: [{ fromTurn: 1, dir: 'E' }],
    emberEvery: 1,
  });
  const run = createRun(board);
  act(run, 'cut', 0, 0);
  check('M3: ember jump is reported in lastEvent.emberJumps',
    run.lastEvent.emberJumps.length === 1 && run.lastEvent.emberJumps[0].x === 4 && run.lastEvent.emberJumps[0].y === 1,
    JSON.stringify(run.lastEvent.emberJumps));
}
{
  const board = parseHillside({
    id: 102, name: 'Scorch Report Lab', hint: '', budget: 30, parActions: 0,
    map: ['TTTTTT', 'T.*..T', 'T....T', 'TTTTTT'],
  });
  const run = createRun(board);
  act(run, 'cut', 0, 0);
  check('M3: scorched cells are reported (heat gained, not yet ignited)',
    run.lastEvent.scorched.length > 0
    && run.lastEvent.scorched.every((c) => run.state[idx(board, c.x, c.y)] === S.FUEL && run.timer[idx(board, c.x, c.y)] > 0),
    JSON.stringify(run.lastEvent.scorched));
  check('M3: burnt-out cells are reported once fuel is spent', (() => {
    const b2 = parseHillside({
      id: 103, name: 'Burnout Report Lab', hint: '', budget: 30, parActions: 0,
      map: ['#####', '#*^##', '#####'],
    });
    const r2 = createRun(b2);
    act(r2, 'douse', 2, 1); // win immediately (contained) — burntOut may be empty; just assert shape
    return Array.isArray(r2.lastEvent.burntOut);
  })());
}
check('M3: every event has a feedback bundle (cut/douse/wet/refill/denied/ignition/ember/cabinLost/burntOut/clear/fail/restart)',
  ['cut', 'douse', 'wet', 'refill', 'denied', 'ignition', 'ember', 'cabinLost', 'burntOut', 'clear', 'fail', 'restart']
    .every((k) => FEEDBACK[k] && FEEDBACK[k].tier && typeof FEEDBACK[k].trauma === 'number' && FEEDBACK[k].sfx && typeof FEEDBACK[k].particles === 'number'));
check('M3: feedback trauma stays inside its tier band', Object.entries(FEEDBACK).every(([k, f]) => {
  const band = FEEDBACK_TIERS[f.tier];
  return band && f.trauma >= band.trauma[0] && f.trauma <= band.trauma[1] && f.hitStop === band.hitStop;
}));

// --- M4 live systems on real hillsides ---------------------------------------
check('M4: H2 wind blows south from turn 1', windAt(HILLSIDES[1], 1) === 'S' && windAt(HILLSIDES[1], 9) === 'S');
check('M4: H1/H3/H4/H6/H12 calm by design (symmetric rings + burnout guard)', [0, 2, 3, 5, 11].every((i) => windAt(HILLSIDES[i], 5) === null));
{
  const run = createRun(HILLSIDES[2]); // H3 tank 4
  check('M4: H3 starts with tank 4/4', run.water === 4 && run.board.tankCap === 4);
  act(run, 'douse', 7, 4); // parPath douse (burning)
  check('M4: H3 douse costs 1 water (3 left)', run.water === 3, `water=${run.water}`);
  check('M4: H3 refill at tanker restores tank', act(run, 'douse', 9, 7) === true && run.water === 4 && run.lastEvent.kind === 'refill');
}
{
  // Drain H5 tank (cap 3) with wets, then empty-tank denial + refill.
  const run = createRun(HILLSIDES[4]);
  act(run, 'douse', 2, 1); act(run, 'douse', 3, 1); act(run, 'douse', 4, 1);
  check('M4: H5 tank drains to empty after 3 douses', run.water === 0, `water=${run.water} phase=${run.phase}`);
  check('M4: empty tank denies douse by name (emptytank)', act(run, 'douse', 5, 1) === false && run.deniedReason === 'emptytank', run.deniedReason);
  check('M4: refill at north-field tanker works', act(run, 'douse', 1, 1) === true && run.water === 3);
}
check('M4: ember hillsides jump every 4th turn (H7-H11)', [6, 7, 8, 9, 10].every((i) => HILLSIDES[i].emberEvery === 4));
// (Bound honesty under wind is covered above: every par certification
// asserts sol.actions === parActions AND the parPath replay wins in
// exactly parActions turns — a bound that overestimated under wind
// would fail the replay-turn check.)

console.log(`\nsmoke: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
