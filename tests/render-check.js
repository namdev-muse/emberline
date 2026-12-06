// Emberline v0.4.0 — headless browser render check.
// Serves the game dir over local HTTP, loads it in a headless browser,
// and asserts the M2 build by hook and by eye:
//   - the menu renders over a LIVE demo (the demo crew replays the
//     solver route behind the panels), with the version readable,
//     no engine text, one clear primary Play action, 12 hillsides
//   - Play starts hillside 1 with the HUD (turns gauge, burning
//     count, cabin pips, CUT/DOUSE tool toggle, locked ? chips);
//     a real keyboard cursor + Enter act, a real cell click, and
//     hook acts all spend turns
//   - named denied cues: cutting rock / a burning cell names its
//     reason (Tide lesson), never silence; locked wind/tank chips
//     name their locks on click
//   - the autopilot (solver route, real acts) clears hillside 1 at
//     exactly par in the real browser; the complete screen shows
//     score + parts + rank S; the best score is saved; hillside 2
//     unlocks
//   - restart (R) resets; pause focuses Resume; Enter resumes
//   - budget fail: wasting turns ends the run with a summary
//   - ?hillside=2 jumps straight in; ?unlock=1 unlocks all cards
//   - accessibility toggles (shake/flash/music/text/contrast) apply
//     and persist; portrait layout fits with the HUD visible
//   - zero console errors and zero page errors
//
// Run: node tests/render-check.js (Chromium headless shell by default;
// PW_BROWSER=firefox for Firefox).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';

const GAME_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS_DIR = path.join(os.tmpdir(), 'emberline-render-check');
// The headless browser cannot reach the CDN through this VM's proxy,
// so fetch the pinned Three.js module via curl (which honours the
// proxy env) and fulfil the import-map URL locally — the tidebound-
// foundry pattern. The shipped game still loads from jsdelivr.
const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';
const THREE_CACHE = path.join(os.tmpdir(), 'emberline-three-0.160.0.module.js');
const THREE_CACHE_FALLBACKS = [
  path.join(os.tmpdir(), 'knight-vigil-three-0.160.0.module.js'),
  path.join(os.tmpdir(), 'cinder-reef-three-0.160.0.module.js'),
  path.join(os.tmpdir(), 'tidebound-foundry-three-0.160.0.module.js'),
];
async function fetchThreeModule() {
  for (const candidate of [THREE_CACHE, ...THREE_CACHE_FALLBACKS]) {
    try {
      const st = fs.statSync(candidate);
      if (st.size > 100000) return candidate;
    } catch { /* not cached yet */ }
  }
  await new Promise((resolve, reject) => {
    execFile('curl', ['-s', '-o', THREE_CACHE, THREE_URL], (err) => (err ? reject(err) : resolve()));
  });
  const st = fs.statSync(THREE_CACHE);
  if (st.size < 100000) throw new Error('downloaded Three.js module is unexpectedly small');
  return THREE_CACHE;
}
async function routeThree(page, cached) {
  await page.route(THREE_URL, (route) => route.fulfill({ path: cached, contentType: 'text/javascript' }));
  // M5: the game now imports postprocessing/environment addons via the
  // import map's three/addons/ prefix. Route those from jsdelivr the
  // same way — curl each file on demand into a /tmp cache keyed by
  // its path under examples/jsm/ (addons import each other
  // relatively, so on-demand fetching covers the whole graph).
  const addonCacheDir = path.join(os.tmpdir(), 'emberline-three-addons');
  fs.mkdirSync(addonCacheDir, { recursive: true });
  // Pre-fetch the addon graph before the page loads so the route
  // handler never waits on curl mid-module-load (boot-timeout flake).
  const ADDONS = [
    'postprocessing/EffectComposer.js', 'postprocessing/RenderPass.js',
    'postprocessing/UnrealBloomPass.js', 'postprocessing/OutputPass.js',
    'postprocessing/ShaderPass.js', 'postprocessing/MaskPass.js',
    'postprocessing/Pass.js', 'shaders/CopyShader.js',
    'shaders/LuminosityHighPassShader.js', 'shaders/OutputShader.js',
    'environments/RoomEnvironment.js',
  ];
  for (const rel of ADDONS) {
    const cacheFile = path.join(addonCacheDir, rel.replaceAll('/', '__'));
    try {
      if (fs.statSync(cacheFile).size >= 100) continue;
    } catch { /* fetch below */ }
    await new Promise((resolve, reject) => {
      execFile('curl', ['-s', '-o', cacheFile, `https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/${rel}`], (err) => (err ? reject(err) : resolve()));
    });
  }
  await page.route('https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/**', async (route) => {
    const url = route.request().url();
    const rel = url.split('/examples/jsm/')[1];
    const cacheFile = path.join(addonCacheDir, rel.replaceAll('/', '__'));
    try {
      const st = fs.statSync(cacheFile);
      if (st.size < 100) throw new Error('stale cache');
    } catch {
      await new Promise((resolve, reject) => {
        execFile('curl', ['-s', '-o', cacheFile, url], (err) => (err ? reject(err) : resolve()));
      });
    }
    await route.fulfill({ path: cacheFile, contentType: 'text/javascript' });
  });
}

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};
function findHeadlessShell() {
  const base = path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    for (const entry of fs.readdirSync(base)) {
      const candidate = path.join(base, entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
      if (fs.existsSync(candidate)) return candidate;
    }
  } catch { /* cache dir missing */ }
  return null;
}
function loadPlaywright() {
  const require = createRequire(import.meta.url);
  const candidates = [
    '../node_modules/playwright-core',
    '../../knight-vigil/node_modules/playwright-core',
    '../../neon-surge/node_modules/playwright-core',
  ];
  for (const c of candidates) {
    try { return require(fileURLToPath(new URL(c, import.meta.url))); } catch { /* try next */ }
  }
  throw new Error('playwright-core not found (looked in emberline, knight-vigil and neon-surge node_modules)');
}

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  PASS ' + name); }
  else { failed++; console.error('  FAIL ' + name + (extra !== undefined ? ' — ' + extra : '')); }
}
async function shot(page, name) {
  // CDP capture first: composited page incl. DOM, no font/network
  // wait (page.screenshot stalls under swiftshader at DSF 2, and
  // canvas toDataURL is black without preserveDrawingBuffer).
  try {
    const cdp = await page.context().newCDPSession(page);
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOTS_DIR, name), Buffer.from(data, 'base64'));
    return;
  } catch (err) {
    console.log(`  (CDP screenshot ${name} failed — falling back to page.screenshot)`);
  }
  await page.screenshot({ timeout: 60000, path: path.join(SHOTS_DIR, name) });
}

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const file = path.join(GAME_DIR, urlPath === '/' ? 'index.html' : urlPath);
  if (!file.startsWith(GAME_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); res.end('not found'); return;
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

const { chromium, firefox } = loadPlaywright();
const PW_BROWSER = process.env.PW_BROWSER || 'chromium';
const errors = [];
let browser;
try {
  const cachedThree = await fetchThreeModule();
  if (PW_BROWSER === 'firefox') {
    browser = await firefox.launch({ args: ['--no-sandbox'] });
  } else {
    const executablePath = findHeadlessShell();
    browser = await chromium.launch({
      ...(executablePath ? { executablePath } : {}),
      args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'],
    });
  }
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 2,
    timezoneId: 'Asia/Bangkok',
  });
  const page = await context.newPage();
  await routeThree(page, cachedThree);
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    if (msg.text().includes('InvalidStateError: Navigated away from page')) return;
    errors.push(`console: ${msg.text()}`);
  });
  page.on('pageerror', (err) => errors.push(`pageerror: ${String(err)}`));

  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__ember, null, { timeout: 60000 });
  await page.waitForTimeout(2000);
  const menuText = await page.evaluate(() => document.body.innerText);
  check('menu shows the game title', /EMBERLINE/i.test(menuText));
  check('menu has one clear primary Play action', await page.evaluate(() => {
    const primaries = [...document.querySelectorAll('#menu button.primary')];
    return primaries.length === 1 && primaries[0].id === 'btn-play';
  }));
  check('menu shows the game version (live version verifiable by eye)', /Emberline v1\.0\.0/.test(menuText), menuText.slice(0, 200));
  check('no engine text on the player-facing menu', !/three\.js|webgl/i.test(menuText.replace(/needs WebGL/i, '')));
  check('menu lists 12 hillsides (M2)', await page.evaluate(() => window.__ember.hillsides().length === 12));
  check('hook reports version 1.0.0 (M6 release)', await page.evaluate(() => window.__ember.version === '1.0.0'));
  check('hook certifies pars 4..15 + budgets 9..20', await page.evaluate(() => {
    const bs = window.__ember.hillsides();
    return bs.length === 12
      && bs.map((b) => b.parActions).join(',') === '4,5,6,7,8,9,10,11,12,13,14,15'
      && bs.map((b) => b.budget).join(',') === '9,10,11,12,13,14,15,16,17,18,19,20';
  }));
  check('hook solver routes match par on all 12 hillsides', await page.evaluate(() =>
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].every((n) => { const s = window.__ember.solution(n); return s && s.actions === n + 3 && s.path.length === s.actions; })));
  const demo1 = await page.evaluate(() => ({ info: window.__ember.info(), demo: window.__ember.state.demo, demoHillside: window.__ember.state.demoHillside }));
  check('live demo runs behind the menu (fire burning, turns ticking)', demo1.demo === true && demo1.info.burning > 0, JSON.stringify(demo1));
  check('flames render in the world behind the menu', await page.evaluate(() => window.__ember.feel().flames > 0));
  await page.waitForFunction((s) => {
    const i = window.__ember.info();
    return i.turn !== s.turn || window.__ember.state.demoHillside !== s.demoHillside;
  }, { turn: demo1.info.turn, demoHillside: demo1.demoHillside }, { timeout: 90000 }).catch(() => {});
  const demo2 = await page.evaluate(() => ({ info: window.__ember.info(), demoHillside: window.__ember.state.demoHillside }));
  check('live demo plays behind the menu (turns advance / hillside cycles)',
    demo2.info.turn !== demo1.info.turn || demo2.demoHillside !== demo1.demoHillside,
    JSON.stringify({ demo1, demo2 }));
  await shot(page, 'menu-1280x720.png');

  await page.click('#btn-hillsides');
  await page.waitForFunction(() => !document.getElementById('hillsides').classList.contains('hidden'), null, { timeout: 5000 });
  await page.waitForTimeout(800);
  check('hillside select shows 12 hillside cards', await page.evaluate(() => document.querySelectorAll('#hillside-grid .level-card').length === 12));
  check('hillside 1 unlocked, 2-12 locked on a fresh save', await page.evaluate(() => {
    const cards = [...document.querySelectorAll('#hillside-grid .level-card')];
    return cards.length === 12 && !cards[0].disabled && cards.slice(1).every((c) => c.disabled);
  }));
  await shot(page, 'hillsides-1280x720.png');
  await page.click('#btn-hillsides-back');
  await page.waitForFunction(() => window.__ember.state.phase === 'menu', null, { timeout: 5000 });

  await page.click('#btn-play');
  await page.waitForFunction(() => window.__ember.state.phase === 'playing', null, { timeout: 5000 });
  check('Play starts hillside 1', await page.evaluate(() => window.__ember.state.hillsideId === 1));
  check('HUD is visible while playing', await page.evaluate(() => !document.getElementById('hud').classList.contains('hidden')));
  check('HUD clock shows run time (Time M:SS)', await page.evaluate(() =>
    /^Time \d+:\d{2}$/.test(document.getElementById('hud-time').textContent)));
  check('HUD shows turns gauge + burning count (current state, no oracle)', await page.evaluate(() => {
    const hud = document.getElementById('hud').textContent;
    return /TURNS 9/.test(hud) && /BURNING/.test(hud) && !/suggest|recommend/i.test(hud);
  }), await page.evaluate(() => document.getElementById('hud').textContent.slice(0, 200)));
  check('dynamic hint names burning + smoking state (no oracle)', await page.evaluate(() =>
    /burning/.test(document.getElementById('hud-hint').textContent) && /smoking/.test(document.getElementById('hud-hint').textContent)),
    await page.evaluate(() => document.getElementById('hud-hint').textContent));
  check('M3 HUD: smoking + tank + compass + cursor readouts present', await page.evaluate(() =>
    !!document.getElementById('hud-smoking-count')
    && document.getElementById('hud-water-count').textContent === 'SEALED'
    && document.getElementById('compass-label').textContent === 'CALM'
    && /Cursor/.test(document.getElementById('hud-cursor').textContent)),
    await page.evaluate(() => document.getElementById('hud-cursor').textContent));
  check('M3: scorched ground is visible in the world (scorch discs)', await page.evaluate(() => {
    // One wasteful act spreads heat onto plain fuel.
    window.__ember.act('cut', 0, 0);
    return window.__ember.feel().scorchedVisible > 0;
  }));
  await page.evaluate(() => window.__ember.startHillside(1));
  check('CUT tool selected by default; locked chips show ? WIND / ? TANK', await page.evaluate(() =>
    document.getElementById('tool-cut').classList.contains('selected')
    && document.getElementById('chip-wind').textContent.trim() === '? WIND'
    && document.getElementById('chip-water').textContent.trim() === '? TANK'
    && document.getElementById('chip-wind').classList.contains('locked')
    && document.getElementById('chip-water').classList.contains('locked')));
  const audio = await page.evaluate(() => window.__ember.audio());
  check('music loop runs after Play (audio live, scheduler on)', audio.hasAudio && audio.musicOn && audio.musicPlaying, JSON.stringify(audio));
  check('hillside 1 starts uncontained with full budget', await page.evaluate(() => {
    const i = window.__ember.info();
    return i.phase === 'playing' && i.turn === 0 && i.turnsLeft === 9 && i.burning > 0 && i.contained === false;
  }));
  await shot(page, 'gameplay-1280x720.png');

  // Real keyboard act: cursor starts somewhere; drive it to (6,5) — parPath[0] cut.
  const cursor0 = await page.evaluate(() => window.__ember.info().cursor);
  for (let i = 0; i < Math.abs(6 - cursor0.x); i++) await page.keyboard.press(6 > cursor0.x ? 'ArrowRight' : 'ArrowLeft');
  for (let i = 0; i < Math.abs(5 - cursor0.y); i++) await page.keyboard.press(5 > cursor0.y ? 'ArrowDown' : 'ArrowUp');
  check('arrow keys move the selection cursor to (6,5)', await page.evaluate(() => {
    const c = window.__ember.info().cursor;
    return c.x === 6 && c.y === 5;
  }), JSON.stringify(await page.evaluate(() => window.__ember.info().cursor)));
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__ember.info().turn === 1, null, { timeout: 5000 });
  const afterKey = await page.evaluate(() => ({ info: window.__ember.info(), feel: window.__ember.feel() }));
  check('real keyboard act spends a turn with the cut tool', afterKey.info.turn === 1 && afterKey.info.tool === 'cut', JSON.stringify(afterKey.info));
  check('cut bundle fires (cut counter + particles)', afterKey.feel.fxCounts.cut >= 1 && afterKey.feel.particlesAlive >= 1, JSON.stringify(afterKey.feel));
  check('HUD turns gauge follows the act', await page.evaluate(() =>
    /TURNS 8/.test(document.getElementById('hud-turns').textContent)));
  check('screen-space cell projects inside the viewport', await page.evaluate(() => {
    const p = window.__ember.cellScreen(6, 5);
    return p.x > 0 && p.x < window.innerWidth && p.y > 0 && p.y < window.innerHeight;
  }));

  // Tool keys: X selects douse, C selects cut, Tab toggles. D must MOVE (WASD), not select.
  await page.keyboard.press('x');
  check('X selects the douse tool', await page.evaluate(() => window.__ember.info().tool === 'douse'
    && document.getElementById('tool-douse').classList.contains('selected')));
  await page.keyboard.press('c');
  check('C selects the cut tool', await page.evaluate(() => window.__ember.info().tool === 'cut'));
  await page.keyboard.press('Tab');
  check('Tab toggles the tool', await page.evaluate(() => window.__ember.info().tool === 'douse'));
  await page.keyboard.press('Tab');
  const beforeD = await page.evaluate(() => window.__ember.info().cursor);
  await page.keyboard.press('d');
  check('D moves the cursor (WASD), never hijacks the tool', await page.evaluate((b) => {
    const c = window.__ember.info().cursor;
    return c.x === b.x + 1 && window.__ember.info().tool === 'cut';
  }, beforeD), JSON.stringify({ beforeD, now: await page.evaluate(() => window.__ember.info().cursor) }));

  // Real cell click: click (7,4) with douse — parPath[1]. Wait for shake to settle
  // first (cellScreen projects through the live camera — knight-vigil flake lesson).
  await page.evaluate(() => window.__ember.setTool('douse'));
  await page.waitForFunction(() => window.__ember.feel().trauma === 0, null, { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(600);
  const clickPoint = await page.evaluate(() => window.__ember.cellScreen(7, 4));
  await page.mouse.click(clickPoint.x, clickPoint.y);
  await page.waitForFunction(() => window.__ember.info().turn === 2, null, { timeout: 15000 });
  const afterClick = await page.evaluate(() => ({ info: window.__ember.info(), feel: window.__ember.feel() }));
  check('real cell click douses with the selected tool (turn spent)', afterClick.info.turn === 2, JSON.stringify(afterClick.info));
  check('douse bundle fired (douse counter)', afterClick.feel.fxCounts.douse >= 1, JSON.stringify(afterClick.feel));

  // Denied acts name their reasons (never silence), free of charge.
  const denied = await page.evaluate(() => {
    window.__ember.act('cut', 3, 2); // rock on H1
    const toast = document.getElementById('hud-toast');
    return { turn: window.__ember.info().turn, toast: toast.textContent, hidden: toast.classList.contains('hidden'), deniedFx: window.__ember.feel().fxCounts.denied, lastDenied: window.__ember.feel().lastDenied, trauma: window.__ember.feel().trauma };
  });
  check('cutting rock is denied with a named reason (never silence)',
    denied.turn === 2 && denied.deniedFx >= 1 && denied.lastDenied === 'rock' && !denied.hidden && /Rock won't cut/i.test(denied.toast), JSON.stringify(denied));
  check('denied bundle includes shake', denied.trauma > 0.02, JSON.stringify(denied));
  check('M3: denial flashes the red X marker at the refused cell', await page.evaluate(() =>
    window.__ember.feel().denialMarkerVisible === true));
  // Toast lifetime is 1.4s of game time; poll for the hide (headless
  // swiftshader frames are slow, so a fixed sleep flakes).
  const toastCleared = await page.waitForFunction(() =>
    document.getElementById('hud-toast').classList.contains('hidden'), null, { timeout: 25000 })
    .then(() => true).catch(() => false);
  check('M3: denial toast is short-lived (clears promptly, no linger)', toastCleared);
  check('M3: cursor readout names the cell state (no oracle)', await page.evaluate(() =>
    /Cursor [A-K]\d+ · (Pine|Scrub|Rock|Water|Cabin|Tanker|Firebreak)/.test(document.getElementById('hud-cursor').textContent)),
    await page.evaluate(() => document.getElementById('hud-cursor').textContent));
  check('M3: feel counters cover ember/cabinLost/burntOut events', await page.evaluate(() => {
    const c = window.__ember.feel().fxCounts;
    return ['ember', 'cabinLost', 'burntOut'].every((k) => typeof c[k] === 'number');
  }));
  check('M3: music exposes containment lift + danger state', await page.evaluate(() => {
    const a = window.__ember.audio();
    return typeof a.containment === 'number' && typeof a.danger === 'number' && a.voices >= 1;
  }));
  const deniedBurning = await page.evaluate(() => {
    window.__ember.act('cut', 4, 3); // burning cell on H1
    return { turn: window.__ember.info().turn, toast: document.getElementById('hud-toast').textContent, lastDenied: window.__ember.feel().lastDenied };
  });
  check('cutting a burning cell is denied with a named reason',
    deniedBurning.turn === 2 && deniedBurning.lastDenied === 'burning' && /burning/i.test(deniedBurning.toast), JSON.stringify(deniedBurning));

  // Locked chips name their locks.
  await page.click('#chip-wind');
  check('locked wind chip names its lock', await page.evaluate(() =>
    /calm|later hillsides/i.test(document.getElementById('hud-toast').textContent)),
    await page.evaluate(() => document.getElementById('hud-toast').textContent));
  await page.click('#chip-water');
  check('locked tank chip names its lock', await page.evaluate(() =>
    /sealed|later hillsides/i.test(document.getElementById('hud-toast').textContent)),
    await page.evaluate(() => document.getElementById('hud-toast').textContent));

  // Autopilot clears hillside 1 at exactly par; save + unlock land.
  await page.evaluate(() => { window.__ember.startHillside(1); window.__ember.autopilot(true); });
  await page.waitForFunction(() => window.__ember.state.phase === 'complete', null, { timeout: 240000 });
  const done = await page.evaluate(() => ({
    info: window.__ember.info(),
    title: document.getElementById('complete-title').textContent,
    score: document.getElementById('complete-score').textContent,
    parts: document.getElementById('complete-parts').textContent,
    detail: document.getElementById('complete-detail').textContent,
    rank: document.getElementById('complete-rank').textContent,
    best: window.__ember.save.best[1],
    unlocked: window.__ember.save.unlocked,
    stored: JSON.parse(localStorage.getItem('emberline-save-v1') || '{}'),
  }));
  check('autopilot clears hillside 1 at exactly par 4', done.info.turn === 4 && done.info.phase === 'won', JSON.stringify(done.info));
  check('complete screen shows score 1920 + parts + RANK S',
    /Score 1920/.test(done.score) && /Containment 1000/.test(done.parts) && /RANK S/.test(done.rank) && /First Smoke Contained/.test(done.title),
    JSON.stringify(done));
  check('best score saved + hillside 2 unlocked (persisted)',
    done.best && done.best.score === 1920 && done.unlocked === 2 && done.stored.best && done.stored.best[1].score === 1920,
    JSON.stringify({ best: done.best, unlocked: done.unlocked }));
  await shot(page, 'complete-1280x720.png');

  // Restart (R) + pause/resume.
  await page.click('#btn-replay');
  await page.waitForFunction(() => window.__ember.state.phase === 'playing', null, { timeout: 5000 });
  await page.evaluate(() => window.__ember.act('cut', 6, 5));
  await page.keyboard.press('r');
  check('R restarts the hillside (turn 0)', await page.evaluate(() => window.__ember.info().turn === 0));
  await page.keyboard.press('p');
  await page.waitForFunction(() => window.__ember.state.phase === 'pause', null, { timeout: 5000 });
  // Poll for focus: the screen stack focuses on open, but under
  // swiftshader the focus can land a frame after the phase flips
  // (M1/M4 flake). Wait for it instead of sampling once.
  let pauseFocused = true;
  try {
    await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'btn-resume', null, { timeout: 3000 });
  } catch { pauseFocused = false; }
  check('pause focuses Resume', pauseFocused);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__ember.state.phase === 'playing', null, { timeout: 5000 });
  check('Enter resumes from pause', true);

  // Budget fail: waste every turn cutting far corners.
  await page.evaluate(() => {
    window.__ember.startHillside(1);
    const far = [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [5, 0], [6, 0], [7, 0], [8, 0], [9, 0], [10, 0]];
    for (const [x, y] of far) { if (window.__ember.state.phase !== 'playing') break; window.__ember.act('cut', x, y); }
  });
  await page.waitForFunction(() => window.__ember.state.phase === 'gameover', null, { timeout: 10000 });
  check('budget fail ends the run with a named summary', await page.evaluate(() =>
    /Fire Ran Free/.test(document.getElementById('gameover-title').textContent)
    && /turn budget ran out/.test(document.getElementById('gameover-detail').textContent)),
    await page.evaluate(() => document.getElementById('gameover-detail').textContent));
  await shot(page, 'gameover-1280x720.png');

  // Deep links.
  await page.goto(`http://127.0.0.1:${port}/?hillside=2`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__ember, null, { timeout: 30000 });
  await page.waitForFunction(() => window.__ember.state.phase === 'playing' && window.__ember.state.hillsideId === 2, null, { timeout: 15000 });
  check('?hillside=2 jumps straight into hillside 2', true);
  await page.goto(`http://127.0.0.1:${port}/?unlock=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__ember, null, { timeout: 30000 });
  await page.click('#btn-hillsides');
  await page.waitForFunction(() => !document.getElementById('hillsides').classList.contains('hidden'), null, { timeout: 5000 });
  check('?unlock=1 unlocks all hillside cards', await page.evaluate(() => {
    const cards = [...document.querySelectorAll('#hillside-grid .level-card')];
    return cards.length === 12 && cards.every((c) => !c.disabled);
  }));
  await page.click('#btn-hillsides-back');

  // Accessibility toggles apply + persist across reload.
  await page.evaluate(() => {
    window.__ember.setShake(0.25);
    window.__ember.setFlash(false);
    window.__ember.setMusic(false);
    window.__ember.setTextSize('large');
    window.__ember.setContrast(true);
  });
  check('a11y toggles apply (shake/flash/music/text/contrast)', await page.evaluate(() => {
    const f = window.__ember.feel();
    return Math.abs(f.shakeSetting - 0.25) < 0.01 && f.flashEnabled === false
      && window.__ember.audio().musicOn === false
      && document.body.classList.contains('text-large') && document.body.classList.contains('high-contrast');
  }));
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__ember, null, { timeout: 30000 });
  check('a11y toggles persist across reload (save v1)', await page.evaluate(() => {
    const s = window.__ember.save.settings;
    return s.shake === 25 && s.flash === false && s.music === false && s.textSize === 'large' && s.contrast === true;
  }), await page.evaluate(() => JSON.stringify(window.__ember.save.settings)));
  await page.evaluate(() => {
    window.__ember.setShake(1); window.__ember.setFlash(true); window.__ember.setMusic(true);
    window.__ember.setTextSize('normal'); window.__ember.setContrast(false);
  });

  // Portrait: HUD fits, no horizontal overflow.
  await page.setViewportSize({ width: 1080, height: 2340 });
  await page.evaluate(() => window.__ember.startHillside(3));
  await page.waitForTimeout(1200);
  check('portrait layout fits (no horizontal overflow, HUD visible)', await page.evaluate(() =>
    document.documentElement.scrollWidth <= window.innerWidth + 1
    && !document.getElementById('hud').classList.contains('hidden')
    && window.__ember.info().layout.portrait === true));
  check('hillside 3 shows cabin pips (1 cabin)', await page.evaluate(() =>
    document.querySelectorAll('#hud-cabins-pips .cabin-pip').length === 1
    && /1\/1/.test(document.getElementById('hud-cabins-count').textContent)));
  await shot(page, 'portrait-1080x2340.png');

  // M4 live systems: wind compass + tank gauge unlock per hillside.
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.evaluate(() => window.__ember.startHillside(2));
  await page.waitForTimeout(800);
  check('M4: H2 wind live (compass WIND S, chip unlocked, tank sealed)', await page.evaluate(() =>
    document.getElementById('compass-label').textContent === 'WIND S'
    && document.getElementById('chip-wind').textContent.trim() === 'WIND S'
    && !document.getElementById('chip-wind').classList.contains('locked')
    && document.getElementById('hud-water-count').textContent === 'SEALED'
    && window.__ember.info().wind === 'S'),
    await page.evaluate(() => document.getElementById('compass-label').textContent));
  await page.evaluate(() => window.__ember.startHillside(3));
  await page.waitForTimeout(800);
  check('M4: H3 tank live (gauge 4/4, chip TANK 4/4, calm compass)', await page.evaluate(() =>
    document.getElementById('hud-water-count').textContent === '4/4'
    && document.getElementById('chip-water').textContent.trim() === 'TANK 4/4'
    && !document.getElementById('chip-water').classList.contains('locked')
    && document.getElementById('compass-label').textContent === 'CALM'
    && window.__ember.info().water === 4),
    await page.evaluate(() => document.getElementById('hud-water-count').textContent));
  check('M4: H3 douse spends water (gauge 3/4, water stream fires)', await page.evaluate(() => {
    window.__ember.act('douse', 7, 4);
    return window.__ember.info().water === 3
      && document.getElementById('hud-water-count').textContent === '3/4'
      && window.__ember.feel().waterAlive > 0;
  }));
  check('M4: H3 refill at tanker restores gauge', await page.evaluate(() => {
    window.__ember.act('douse', 9, 7);
    return window.__ember.info().water === 4
      && document.getElementById('hud-water-count').textContent === '4/4';
  }));
  await page.evaluate(() => window.__ember.startHillside(11));
  await page.waitForTimeout(800);
  check('M4: H11 wind+embers+tank live (WIND E, tank 4/4, emberEvery 4)', await page.evaluate(() => {
    const i = window.__ember.info();
    return i.wind === 'E' && i.emberEvery === 4 && i.waterEnabled === true && i.tankCap === 4
      && document.getElementById('compass-label').textContent === 'WIND E';
  }), await page.evaluate(() => JSON.stringify(window.__ember.info())));
  check('M4: empty tank denies by name on a live hillside', await page.evaluate(() => {
    window.__ember.startHillside(5); // tank 3
    window.__ember.act('douse', 2, 1);
    window.__ember.act('douse', 3, 1);
    window.__ember.act('douse', 4, 1);
    const dry = window.__ember.info().water === 0;
    window.__ember.act('douse', 5, 1);
    return dry && window.__ember.feel().lastDenied === 'emptytank'
      && /Tank is empty/i.test(document.getElementById('hud-toast').textContent);
  }), await page.evaluate(() => document.getElementById('hud-toast').textContent));
  await shot(page, 'm4-late-1280x720.png');

  check('zero console errors and zero page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
} finally {
  if (browser) await browser.close().catch(() => {});
  server.close();
}

console.log(`\nrender-check: ${passed} passed, ${failed} failed (screenshots in ${SHOTS_DIR})`);
process.exit(failed ? 1 : 0);
