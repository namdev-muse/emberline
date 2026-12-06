// Emberline v0.4.0 — bot harness (anti-slop gates).
// Run: node tests/bot.js
//
// Gates:
//  - Decision bot (exact IDA* solver over cell-state grid + turn +
//    water, replayed through the public act() hook) clears every
//    hillside within budget, in exactly parActions.
//  - No-input bot loses every hillside: the starting state is
//    uncontained, and a bot that only ever cuts the farthest fuel
//    from the fire (the closest thing to passing — every act() is
//    a turn) never contains anything.
//  - Greedy nearest-fire bot loses every hillside: it chases the
//    flames, dousing the first burning cell in scan order every
//    turn instead of reading the spread and sealing gaps — it
//    loses to the budget (and to the cabins on cabin hillsides).
//  - Spam bots lose every hillside: always cut / always douse the
//    first legal cell in scan order, forever.
//  - Random-act bot (uniform random legal act each turn, 50 seeds
//    per hillside) wins 0/50 on every hillside: budgets sit at
//    par+5 so flailing spends the turns before luck can seal
//    every gap (verified 0/50 per hillside during M1/M2 tuning).
//  - M4 depth gates: cut-only / douse-only solvers find no clear
//    on late wind/ember hillsides (H5/H7/H8/H10/H11), and
//    wind-blind plans fail under real wind.
import {
  HILLSIDES, S, createRun, act, solve, legalActions, mulberry32,
} from '../physics.js';

let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log('  PASS ' + name);
  else { failed++; console.error('  FAIL ' + name + (extra !== undefined ? ' — ' + extra : '')); }
}

const GUARD = 10000;

function playBot(board, choose) {
  const run = createRun(board);
  let guard = 0;
  while (run.phase === 'playing' && guard++ < GUARD) {
    const move = choose(run);
    if (!move) break;
    if (!act(run, move.tool, move.x, move.y)) break; // bot bug: illegal move
  }
  return run;
}

function burningCells(run) {
  const out = [];
  for (let i = 0; i < run.state.length; i++) {
    if (run.state[i] === S.BURNING) out.push({ x: i % run.board.cols, y: Math.floor(i / run.board.cols) });
  }
  return out;
}

// Greedy nearest-fire: chase the flames — douse the first burning
// cell in scan order every turn. No gap-sealing, no reading the
// spread. (A smarter max-threat douse or ring-chasing cut can
// clear the two calm teaching hillsides — that is fine at M1;
// the synthetic wind/water gate in smoke.js is where one-strategy
// play dies, and M4 makes it live.) M4: with the tank live the
// greedy crew refills when dry (legal douse on water/tanker) —
// still no gap-sealing, so it still loses everywhere.
function greedyBot(run) {
  const fires = burningCells(run);
  if (fires.length) {
    const f = fires[0];
    const legal = legalActions(run.board, run.state, run.water);
    if (legal.some((a) => a.tool === 'douse' && a.x === f.x && a.y === f.y)) {
      return { tool: 'douse', x: f.x, y: f.y };
    }
    const refill = legal.find((a) => a.tool === 'douse');
    if (refill) return refill;
    return legal.find((a) => a.tool === 'cut') || null;
  }
  const legal = legalActions(run.board, run.state, run.water).filter((a) => a.tool === 'cut');
  return legal[0] || null;
}

// Spam: first legal cell of one tool in scan order, forever.
function spamBot(tool) {
  return (run) => legalActions(run.board, run.state, run.water).find((a) => a.tool === tool) || null;
}

// Pass: cut the fuel cell farthest (Manhattan) from any burning cell.
function passBot(run) {
  const fires = burningCells(run);
  const legal = legalActions(run.board, run.state, run.water).filter((a) => a.tool === 'cut');
  if (!legal.length) return null;
  if (!fires.length) return legal[0];
  let best = legal[0], bestD = -1;
  for (const a of legal) {
    let d = Infinity;
    for (const f of fires) d = Math.min(d, Math.abs(a.x - f.x) + Math.abs(a.y - f.y));
    if (d > bestD) { bestD = d; best = a; }
  }
  return best;
}

// Random: uniform random legal act (seeded).
function randomBot(seed) {
  const rng = mulberry32(seed);
  return (run) => {
    const legal = legalActions(run.board, run.state, run.water);
    if (!legal.length) return null;
    return legal[Math.floor(rng() * legal.length)];
  };
}

for (const board of HILLSIDES) {
  // Decision bot: solver path through public act().
  const t0 = Date.now();
  const sol = solve(board);
  const run = createRun(board);
  let ok = !!sol;
  if (sol) for (const m of sol.path) { if (!act(run, m.tool, m.x, m.y)) ok = false; }
  check(`H${board.id} decision bot clears at exactly par ${board.parActions}`,
    ok && sol.actions === board.parActions && run.phase === 'won' && run.turn === board.parActions,
    `phase=${run.phase} turn=${run.turn} (${Date.now() - t0}ms)`);

  const g = playBot(board, greedyBot);
  check(`H${board.id} greedy nearest-fire bot loses`, g.phase === 'lost', `${g.phase}/${g.failReason}`);

  const sc = playBot(board, spamBot('cut'));
  check(`H${board.id} spam-cut bot loses`, sc.phase === 'lost', `${sc.phase}/${sc.failReason}`);

  const sd = playBot(board, spamBot('douse'));
  check(`H${board.id} spam-douse bot loses`, sd.phase === 'lost', `${sd.phase}/${sd.failReason}`);

  const p = playBot(board, passBot);
  check(`H${board.id} pass (farthest-cut) bot loses`, p.phase === 'lost', `${p.phase}/${p.failReason}`);

  let wins = 0;
  for (let seed = 1; seed <= 50; seed++) {
    const r = playBot(board, randomBot(seed * 7919 + board.id));
    if (r.phase === 'won') wins++;
  }
  check(`H${board.id} random-act bot wins 0/50`, wins === 0, `${wins}/50 won`);
}

// --- M4 depth gates: one-strategy play must fail late hillsides -------------
// Wind-blind plans (solved as if calm) fail under real wind on
// every windy hillside below — fast replays, run every time.
// Solver one-strategy proofs (cut-only / douse-only IDA* finding
// no clear within budget) are expensive to exhaust, so bot.js
// carries two fast representatives (H8 cut-only exhausts in
// seconds; H11 douse-only capped screen) and the full capped
// matrix for H5/H7/H8/H10/H11/H12 lives in the M4 milestone log.
// Documented exceptions: H6 (calm water hillside — cuts are the
// core verb, tank binds douse-only) and H9 (east draw seals with
// optimal cuts alone; douse-only, wind-blind, greedy, spam, pass
// and random all fail it).
for (const id of [5, 7, 8, 9, 10, 11]) {
  const board = HILLSIDES.find((b) => b.id === id);
  const blind = solve(board, { ignoreWind: true, maxStates: 1500000 });
  let blindWins = false;
  if (blind) {
    const run = createRun(board);
    for (const m of blind.path) { if (!act(run, m.tool, m.x, m.y)) break; }
    blindWins = run.phase === 'won';
  }
  check(`H${id} wind-blind plan fails under real wind (M4 depth gate)`, !blindWins);
}
{
  const h8 = HILLSIDES.find((b) => b.id === 8);
  const cut = solve(h8, { onlyCut: true, maxStates: 1500000 });
  check('H8 cut-only solver fails (M4 depth gate)', cut === null, cut ? `clears at ${cut.actions}` : '');
  const h11 = HILLSIDES.find((b) => b.id === 11);
  const dou = solve(h11, { onlyDouse: true, maxStates: 1500000 });
  check('H11 douse-only solver fails (M4 depth gate)', dou === null, dou ? `clears at ${dou.actions}` : '');
}

console.log(failed ? `\nbot: ${failed} FAILED` : '\nbot: all gates passed');
process.exit(failed ? 1 : 0);
