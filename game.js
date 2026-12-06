// Emberline v1.0.0 — Three.js presentation layer (M5 PEAK graphics pass; M6 release).
// Pure sim lives in physics.js (no DOM, no Three.js). This file owns
// rendering, input, audio, game feel and the screen stack.
//
// Every input is a discrete tap (click a cell / keyboard cursor +
// confirm), never a hold, so tap-only playtest tooling can genuinely
// play it (Tide/Cycle lessons). The wind compass and fire state show
// where things ARE (state), never where to cut: NO suggested cut, no
// containment preview, no next-step oracle of any kind — feedback
// shows where things are (burning cells flame, wet ground darkens,
// cabin windows stay lit), never where they should go (Orbit lesson).
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  VERSION, SAVE_KEY, HILLSIDES, hillsideById,
  createRun, startRun, act as simAct, solve, rankFor, legalActions,
  S, idx, cellXY, windAt, isContained, FUEL, isFuelTerrain,
  defaultSave, parseSave, serializeSave, recordBest, isHillsideUnlocked,
  FEEDBACK, clamp, mulberry32,
} from './physics.js';

const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------------ save
let save;
try {
  save = parseSave(localStorage.getItem(SAVE_KEY) || '');
} catch {
  save = defaultSave();
}
function persistSave() {
  try { localStorage.setItem(SAVE_KEY, serializeSave(save)); } catch { /* private mode */ }
}
const settings = save.settings;

const params = new URLSearchParams(location.search);
const urlHillside = Number(params.get('hillside') || 0);
const urlUnlock = params.get('unlock') === '1';
if (urlUnlock) {
  save.unlocked = HILLSIDES.length;
  persistSave();
}

// ------------------------------------------------------------------ state
const state = {
  phase: 'menu', // 'menu' | 'playing' | 'pause' | 'complete' | 'gameover'
  screenStack: ['menu'],
  hillsideId: 1,
  run: null, // active sim run (real or demo)
  demo: true,
  demoHillside: 1,
  demoTimer: 0,
  demoPath: [],
  demoIndex: 0,
  runTime: 0,
  timeScale: 1,
  hitStopUntil: 0,
  trauma: 0,
  flashT: 0,
  lastDenied: null,
  tool: 'cut',
  autopilot: false,
  autoTimer: 0,
  autoIndex: 0,
  autoPath: [],
  cursor: { x: 0, y: 0 },
  toastUntil: 0,
  peakBurning: 0,
  flagPhase: 0, // lookout flag wave phase
  vaneAngle: 0, // wind vane (calm at M1: slow idle sway)
  containedFlare: 0, // lookout lamp flare on containment
};
const fxCounts = {
  cut: 0, douse: 0, wet: 0, refill: 0, denied: 0, ignition: 0,
  ember: 0, cabinLost: 0, burntOut: 0,
  clear: 0, fail: 0, restart: 0,
};
let denialMarker = null; // red X flashed at a denied cell (M3)
let denialMarkerT = 0;
let cursorBeam = null; // vertical beam so the cursor reads above the pines (M3)
let prevScore = 0;
let prevBurning = 0;
const DENIED_TEXT = {
  offboard: 'Off the hillside — that way is open slope.',
  badcell: 'Not a cell.',
  badtool: 'Unknown tool.',
  none: 'This hillside is decided.',
  cabin: "That's a cabin — protect it, don't touch it.",
  burnt: 'Already burnt.',
  wet: 'Already wet.',
  emptytank: 'Tank is empty — refill at water.',
  tankfull: 'Tank is full.',
};
const DENIED_TOOL_TEXT = {
  cut: {
    rock: "Rock won't cut.",
    water: "That's water — nothing to cut.",
    tanker: "That's the water tanker.",
    burning: "It's burning — douse it.",
    cut: 'Already a firebreak.',
  },
  douse: {
    rock: 'Nothing to douse on rock.',
    water: "That's water already.",
    cut: 'Already a firebreak.',
  },
};
function deniedText(tool, reason) {
  return (DENIED_TOOL_TEXT[tool] && DENIED_TOOL_TEXT[tool][reason])
    || DENIED_TEXT[reason]
    || 'That action is blocked.';
}

// ------------------------------------------------------------------ audio
let audioCtx = null;
let masterGain = null;
let musicOn = settings.music !== false;
let musicTimer = null;
let musicBeat = 0;
let musicPlaying = false;
function ensureAudio() {
  if (audioCtx) {
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    return true;
  }
  try {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    masterGain = audioCtx.createGain();
    masterGain.gain.value = settings.muted ? 0 : (settings.volume ?? 0.8);
    masterGain.connect(audioCtx.destination);
    return true;
  } catch {
    return false;
  }
}
function tone(freq, dur, type = 'sine', vol = 0.2, slideTo = null, delay = 0) {
  if (!audioCtx || settings.sfx === false) return;
  const t0 = audioCtx.currentTime + delay;
  const osc = audioCtx.createOscillator();
  const g = audioCtx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(vol, t0 + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g); g.connect(masterGain);
  osc.start(t0); osc.stop(t0 + dur + 0.05);
}
function noiseBurst(dur, vol, freq, delay = 0) {
  if (!audioCtx || settings.sfx === false) return;
  const t0 = audioCtx.currentTime + delay;
  const len = Math.max(1, Math.floor(audioCtx.sampleRate * dur));
  const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = audioCtx.createBufferSource();
  src.buffer = buf;
  const filter = audioCtx.createBiquadFilter();
  filter.type = 'bandpass'; filter.frequency.value = freq; filter.Q.value = 0.9;
  const g = audioCtx.createGain();
  g.gain.setValueAtTime(vol, t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(filter); filter.connect(g); g.connect(masterGain);
  src.start(t0);
}
const SFX = {
  cut() { noiseBurst(0.12, 0.16, 700); tone(160, 0.1, 'triangle', 0.12, 110, 0.03); noiseBurst(0.08, 0.08, 300, 0.08); },
  douse() { noiseBurst(0.35, 0.2, 2400); noiseBurst(0.3, 0.12, 900, 0.05); tone(300, 0.2, 'sine', 0.06, 180, 0.02); },
  wet() { noiseBurst(0.22, 0.14, 1800); tone(420, 0.14, 'sine', 0.07, 300, 0.02); },
  refill() { tone(330, 0.2, 'sine', 0.12, 440); noiseBurst(0.25, 0.08, 1200); },
  denied() { tone(120, 0.14, 'square', 0.16, 85); noiseBurst(0.1, 0.12, 350); },
  // Each denial sounds like what refused you — stone clunk for
  // rock, open-slope whoosh off-hillside, dull thud otherwise. The
  // toast still names it in words.
  'denied-rock'() { noiseBurst(0.16, 0.18, 280); tone(85, 0.16, 'square', 0.14, 60); noiseBurst(0.08, 0.1, 900, 0.05); },
  'denied-offboard'() { noiseBurst(0.28, 0.08, 1400); tone(196, 0.2, 'sine', 0.05, 147); },
  'denied-cabin'() { tone(392, 0.18, 'triangle', 0.14, 330); tone(294, 0.22, 'triangle', 0.1, null, 0.08); },
  'denied-emptytank'() { tone(147, 0.16, 'square', 0.12, 110); noiseBurst(0.18, 0.08, 800, 0.04); },
  'denied-burning'() { noiseBurst(0.2, 0.16, 600); tone(110, 0.18, 'sawtooth', 0.1, 80); },
  'denied-burnt'() { noiseBurst(0.14, 0.1, 350); tone(98, 0.14, 'square', 0.08, 75); },
  'denied-cut'() { tone(165, 0.12, 'triangle', 0.1, 130); },
  'denied-water'() { noiseBurst(0.24, 0.1, 1600); tone(262, 0.16, 'sine', 0.07, 196); },
  'denied-tanker'() { tone(220, 0.14, 'triangle', 0.1, 185); noiseBurst(0.1, 0.08, 500, 0.05); },
  'denied-wet'() { noiseBurst(0.16, 0.09, 1500); },
  'denied-tankfull'() { tone(330, 0.14, 'sine', 0.1, 392); },
  ignition() { noiseBurst(0.3, 0.18, 500); tone(98, 0.3, 'sawtooth', 0.1, 65); },
  ember() { noiseBurst(0.22, 0.16, 1100); tone(587, 0.2, 'sine', 0.09, 880, 0.04); noiseBurst(0.3, 0.12, 500, 0.1); },
  cabinLost() { tone(660, 0.5, 'triangle', 0.16, 440); tone(440, 0.7, 'triangle', 0.14, 220, 0.12); noiseBurst(0.5, 0.14, 400); },
  burntOut() { noiseBurst(0.18, 0.07, 700); tone(196, 0.14, 'sine', 0.05, 147); },
  clear() { [523, 659, 784, 1046, 1318].forEach((f, i) => tone(f, 0.45, 'sine', 0.16, null, i * 0.09)); tone(392, 0.8, 'triangle', 0.12, null, 0.05); },
  fail() { tone(220, 0.6, 'sawtooth', 0.14, 60); noiseBurst(0.5, 0.1, 400); },
  restart() { noiseBurst(0.2, 0.1, 1400); tone(330, 0.14, 'sine', 0.08, 440); },
  lowturns() { tone(440, 0.08, 'sine', 0.1); tone(440, 0.08, 'sine', 0.08, null, 0.12); },
  ui() { tone(520, 0.07, 'sine', 0.08); },
};
function playSfx(name) {
  if (!ensureAudio()) return;
  try { (SFX[name] || SFX.ui)(); } catch { /* audio is best-effort */ }
}
// Generative lookout music: slow plucks + pads; density and
// brightness lift as the fire is contained (world-visible
// progression has an audible twin).
const MUSIC_SCALE = [196, 233.1, 261.6, 293.7, 349.2, 392, 466.2];
function containmentFrac() {
  if (!state.run || state.demo || state.peakBurning <= 0) return 0;
  return clamp(1 - state.run.burningCount / state.peakBurning, 0, 1);
}
// Danger: burning cells adjacent to standing cabins (state the
// player can already see — the music just breathes with it).
function dangerCount() {
  const run = state.run;
  if (!run || state.demo) return 0;
  let n = 0;
  for (const ci of run.board.cabins) {
    if (run.state[ci] === S.BURNING || run.state[ci] === S.BURNT) continue;
    const { x, y } = cellXY(run.board, ci);
    for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= run.board.cols || ny >= run.board.rows) continue;
      if (run.state[idx(run.board, nx, ny)] === S.BURNING) { n++; break; }
    }
  }
  return n;
}
function musicTick() {
  if (!audioCtx || !musicOn) return;
  const frac = containmentFrac();
  const voices = 1 + Math.min(2, Math.floor(frac * 3));
  const beat = musicBeat++;
  const root = MUSIC_SCALE[(beat >> 2) % 4];
  tone(root / 2, 1.6, 'triangle', 0.05);
  if (voices >= 2 && beat % 2 === 0) tone(root * 1.5, 0.8, 'sine', 0.045);
  if (voices >= 3) tone(MUSIC_SCALE[(beat * 3 + 2) % MUSIC_SCALE.length] * 2, 0.35, 'sine', 0.05);
  if (frac >= 0.99 && beat % 2 === 1) {
    tone(MUSIC_SCALE[(beat + 4) % MUSIC_SCALE.length] * 3, 0.25, 'sine', 0.04);
  }
  if (dangerCount() > 0 && beat % 2 === 0) tone(73.4, 0.5, 'sine', 0.07); // low warning pulse
  if (beat % 4 === 0) noiseBurst(0.3, 0.015, 600);
}
function startMusic() {
  if (!ensureAudio() || !musicOn) return;
  if (musicTimer) return;
  musicPlaying = true;
  musicTimer = setInterval(musicTick, 480);
}
function stopMusic() {
  musicPlaying = false;
  if (musicTimer) { clearInterval(musicTimer); musicTimer = null; }
}
function audioInfo() {
  const frac = containmentFrac();
  return {
    hasAudio: !!audioCtx,
    musicOn,
    musicPlaying,
    lift: Math.round(frac * 4),
    voices: 1 + Math.min(2, Math.floor(frac * 3)),
    containment: frac,
    danger: dangerCount(),
  };
}

// ------------------------------------------------------------------ three
let renderer = null;
let composer = null; // M5: selective bloom chain (flames/windows only)
let scene = null;
let camera = null;
let boardGroup = null;
let cellViews = []; // per-cell { group, ground, prop, charred, stump, flames, flameLight? }
let cursorRing = null;
let hoverRing = null;
let lookout = null; // { group, flag, vane, lamp, lampLight }
let smokePool = null;
let emberPool = null;
let waterPool = null; // douse/wet/refill stream (M4: water reads as water)
let fireLight = null;
let camBase = new THREE.Vector3(0, 10, 12);
let camTarget = new THREE.Vector3(0, 0, 0);
let fpsSamples = [];
let webglOk = false;
let hoverCell = null;

function canvasTexture(size, draw) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
function groundTexture(base, fleck, seed) {
  return canvasTexture(256, (g, s) => {
    g.fillStyle = base; g.fillRect(0, 0, s, s);
    const rng = mulberry32(seed);
    for (let i = 0; i < 1600; i++) {
      g.fillStyle = fleck(rng);
      g.fillRect(rng() * s, rng() * s, 1.6, 1.6);
    }
    g.strokeStyle = 'rgba(10,16,12,0.35)';
    for (let i = 0; i < 6; i++) {
      g.beginPath();
      let x = rng() * s, y = rng() * s;
      g.moveTo(x, y);
      for (let j = 0; j < 3; j++) { x += (rng() - 0.5) * 70; y += (rng() - 0.5) * 70; g.lineTo(x, y); }
      g.stroke();
    }
  });
}

function cellToWorld(board, x, y) {
  return {
    wx: x - (board.cols - 1) / 2,
    wz: y - (board.rows - 1) / 2,
    wy: (board.rows - 1 - y) * 0.14, // hillside rises to the north
  };
}

function initThree() {
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true });
  } catch {
    $('webgl-error').classList.remove('hidden');
    return;
  }
  webglOk = true;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  $('game-container').appendChild(renderer.domElement);

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x16282e);
  scene.fog = new THREE.Fog(0x16282e, 22, 55);

  // M5 software-rasteriser detection (SwiftShader/llvmpipe, e.g.
  // headless CI): per-fragment IBL sampling and bloom run at ~1fps
  // there, so software GL gets the direct-light scene at pixel
  // ratio 1. Real GPUs get the full stack; the adaptive drop in the
  // loop covers weak hardware.
  let softwareGL = false;
  try {
    const gl = renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererStr = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
    softwareGL = /swiftshader|llvmpipe|software/i.test(rendererStr);
  } catch { /* unknown renderer: assume hardware */ }
  // ?fullfx=1 forces the full stack even on software GL (evidence
  // captures of the hardware path; not in player-facing UI).
  if (params.get('fullfx') === '1') softwareGL = false;
  if (softwareGL) {
    renderer.setPixelRatio(1);
    renderer.setSize(window.innerWidth, window.innerHeight);
    // The shadow pass doubles draw cost on a CPU rasteriser; the
    // dusk key light still models form without it.
    renderer.shadowMap.enabled = false;
  }

  // M5 environment lighting: room IBL at low intensity so wood, brass
  // and rock pick up soft reflections instead of reading flat.
  if (!softwareGL) {
    try {
      const pmrem = new THREE.PMREMGenerator(renderer);
      scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      pmrem.dispose();
    } catch { /* IBL is an enhancement; direct lights still carry the scene */ }
  }

  // M5 dusk sky dome: vertical gradient (deep teal zenith → ember
  // horizon band → dark ground haze), painted on a canvas so the
  // sky carries the theme instead of a flat clear colour.
  const skyCanvas = document.createElement('canvas');
  skyCanvas.width = 16; skyCanvas.height = 256;
  const sctx2 = skyCanvas.getContext('2d');
  const skyGrad = sctx2.createLinearGradient(0, 0, 0, 256);
  skyGrad.addColorStop(0, '#0d2129');
  skyGrad.addColorStop(0.38, '#1d3d3a');
  skyGrad.addColorStop(0.55, '#7a4a30');
  skyGrad.addColorStop(0.62, '#c97a3e');
  skyGrad.addColorStop(0.7, '#3a3230');
  skyGrad.addColorStop(1, '#101d19');
  sctx2.fillStyle = skyGrad;
  sctx2.fillRect(0, 0, 16, 256);
  const skyTex = new THREE.CanvasTexture(skyCanvas);
  skyTex.colorSpace = THREE.SRGBColorSpace;
  const skyDome = new THREE.Mesh(
    new THREE.SphereGeometry(72, 24, 16),
    new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false, depthWrite: false }),
  );
  skyDome.renderOrder = -10;
  scene.add(skyDome);
  camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.1, 160);

  // M5 selective bloom: threshold above 1.0 so only HDR emissives
  // (flame cores, lit windows, the lookout lamp) glow — never the
  // terrain or UI. Falls back to a plain render if the chain fails.
  // Software rasterisers skip the composer entirely (see above).
  try {
    if (softwareGL) throw new Error('software GL: plain render');
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    const bloom = new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth, window.innerHeight), 0.55, 0.55, 1.0,
    );
    composer.addPass(bloom);
    composer.addPass(new OutputPass());
  } catch {
    composer = null;
  }

  const hemi = new THREE.HemisphereLight(0x7fa8b8, 0x1c2a20, 0.85);
  scene.add(hemi);
  const dusk = new THREE.DirectionalLight(0xffc490, 1.6);
  dusk.position.set(-9, 10, 6);
  dusk.castShadow = true;
  dusk.shadow.mapSize.set(1024, 1024);
  dusk.shadow.camera.left = -12; dusk.shadow.camera.right = 12;
  dusk.shadow.camera.top = 12; dusk.shadow.camera.bottom = -12;
  scene.add(dusk);
  const cool = new THREE.DirectionalLight(0x6a90a8, 0.35);
  cool.position.set(8, 5, -7);
  scene.add(cool);
  fireLight = new THREE.PointLight(0xff8a3a, 0, 9, 1.6);
  scene.add(fireLight);

  // Distant ridge silhouettes + dusk sun disc.
  const backdrop = new THREE.Group();
  const ridgeMat = new THREE.MeshStandardMaterial({ color: 0x1d3330, roughness: 1 });
  const rng = mulberry32(42);
  for (let i = 0; i < 9; i++) {
    const h = 4 + rng() * 7;
    const ridge = new THREE.Mesh(new THREE.ConeGeometry(5 + rng() * 6, h, 5), ridgeMat);
    const ang = (i / 9) * Math.PI * 2 + rng() * 0.4;
    const dist = 24 + rng() * 14;
    ridge.position.set(Math.cos(ang) * dist, h / 2 - 1.2, Math.sin(ang) * dist - 8);
    ridge.rotation.y = rng() * Math.PI;
    backdrop.add(ridge);
  }
  // M5 far ridge layer: taller, paler silhouettes behind the near
  // ridges so the horizon reads in three depths (board / near ridge
  // / far ridge) instead of one ring of cones.
  const farRidgeMat = new THREE.MeshStandardMaterial({ color: 0x33534c, roughness: 1 });
  for (let i = 0; i < 7; i++) {
    const h = 9 + rng() * 9;
    const ridge = new THREE.Mesh(new THREE.ConeGeometry(9 + rng() * 8, h, 5), farRidgeMat);
    const ang = (i / 7) * Math.PI * 2 + rng() * 0.5 + 0.3;
    const dist = 40 + rng() * 12;
    ridge.position.set(Math.cos(ang) * dist, h / 2 - 1.6, Math.sin(ang) * dist - 10);
    ridge.rotation.y = rng() * Math.PI;
    backdrop.add(ridge);
  }
  const sunDisc = new THREE.Mesh(
    new THREE.CircleGeometry(2.4, 32),
    new THREE.MeshBasicMaterial({ color: 0xffb46b, fog: false }),
  );
  sunDisc.position.set(-16, 7, -36);
  sunDisc.lookAt(0, 3, 0);
  backdrop.add(sunDisc);
  scene.add(backdrop);

  // Soft round sprite texture so smoke/embers read as puffs, not squares.
  const spriteCanvas = document.createElement('canvas');
  spriteCanvas.width = 64; spriteCanvas.height = 64;
  const sctx = spriteCanvas.getContext('2d');
  const grad = sctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.55, 'rgba(255,255,255,0.55)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  sctx.fillStyle = grad;
  sctx.fillRect(0, 0, 64, 64);
  const spriteTex = new THREE.CanvasTexture(spriteCanvas);

  // Smoke particle pool (rises from burning cells).
  const smokeCount = 420;
  const smokePos = new Float32Array(smokeCount * 3);
  const smokeGeo = new THREE.BufferGeometry();
  smokeGeo.setAttribute('position', new THREE.BufferAttribute(smokePos, 3));
  const smokePoints = new THREE.Points(smokeGeo, new THREE.PointsMaterial({ color: 0x848f88, size: 0.52, map: spriteTex, transparent: true, opacity: 0.30, depthWrite: false }));
  smokePoints.frustumCulled = false;
  scene.add(smokePoints);
  smokePool = {
    points: smokePoints,
    parts: Array.from({ length: smokeCount }, () => ({ x: 0, y: -99, z: 0, vx: 0, vy: 0, vz: 0, life: 0 })),
    cursor: 0,
  };
  // Ember particle pool (feel bursts).
  const embCount = 300;
  const embPos = new Float32Array(embCount * 3);
  const embGeo = new THREE.BufferGeometry();
  embGeo.setAttribute('position', new THREE.BufferAttribute(embPos, 3));
  const embPoints = new THREE.Points(embGeo, new THREE.PointsMaterial({ color: 0xff9a4a, size: 0.13, map: spriteTex, transparent: true, opacity: 0.9, depthWrite: false }));
  embPoints.frustumCulled = false;
  scene.add(embPoints);
  emberPool = {
    points: embPoints,
    parts: Array.from({ length: embCount }, () => ({ x: 0, y: -99, z: 0, vx: 0, vy: 0, vz: 0, life: 0 })),
    cursor: 0,
  };
  // Water stream pool (M4): douse/wet/refill spray in creek-blue so
  // water never reads as fire. Same soft sprite, falling arc.
  const watCount = 300;
  const watPos = new Float32Array(watCount * 3);
  const watGeo = new THREE.BufferGeometry();
  watGeo.setAttribute('position', new THREE.BufferAttribute(watPos, 3));
  const watPoints = new THREE.Points(watGeo, new THREE.PointsMaterial({ color: 0x7fc8e8, size: 0.12, map: spriteTex, transparent: true, opacity: 0.9, depthWrite: false }));
  watPoints.frustumCulled = false;
  scene.add(watPoints);
  waterPool = {
    points: watPoints,
    parts: Array.from({ length: watCount }, () => ({ x: 0, y: -99, z: 0, vx: 0, vy: 0, vz: 0, life: 0 })),
    cursor: 0,
  };

  window.addEventListener('resize', onResize);
  renderer.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); });
}

function onResize() {
  if (!renderer || !camera) return;
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  if (composer) composer.setSize(window.innerWidth, window.innerHeight);
  fitCamera();
}

function fitCamera() {
  if (!camera || !state.run) return;
  const board = state.run.board;
  const span = Math.max(board.cols, board.rows);
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  let dist = span * 1.08;
  if (aspect < 1) {
    // Portrait: the horizontal FOV is the binding constraint — fit
    // the full board width (camBase sits ~1.25x dist from centre).
    const hHalf = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * aspect);
    dist = Math.max(span * 1.75, (board.cols / 2 + 0.8) / (1.25 * Math.tan(hHalf)));
  }
  camBase.set(0, dist * 1.02, dist * 0.72); // steep isometric: every cell reads
  const menuOffset = state.demo && aspect >= 1 ? -span * 0.34 : 0;
  camTarget.set(menuOffset, 0.6, 0.4);
}

function spawnEmbers(wx, wy, wz, n, spread = 0.35, up = 1.1) {
  if (!emberPool) return;
  const rng = Math.random;
  for (let i = 0; i < n; i++) {
    const p = emberPool.parts[emberPool.cursor];
    emberPool.cursor = (emberPool.cursor + 1) % emberPool.parts.length;
    p.x = wx + (rng() - 0.5) * spread;
    p.y = wy + 0.3 + rng() * 0.4;
    p.z = wz + (rng() - 0.5) * spread;
    p.vx = (rng() - 0.5) * 0.35;
    p.vy = up * (0.6 + rng() * 0.7);
    p.vz = (rng() - 0.5) * 0.35;
    p.life = 0.7 + rng() * 0.8;
  }
}
function spawnWater(wx, wy, wz, n, spread = 0.35) {
  if (!waterPool) return;
  const rng = Math.random;
  for (let i = 0; i < n; i++) {
    const p = waterPool.parts[waterPool.cursor];
    waterPool.cursor = (waterPool.cursor + 1) % waterPool.parts.length;
    p.x = wx + (rng() - 0.5) * spread;
    p.y = wy + 0.85 + rng() * 0.3;
    p.z = wz + (rng() - 0.5) * spread;
    p.vx = (rng() - 0.5) * 0.3;
    p.vy = -0.4 - rng() * 0.5;
    p.vz = (rng() - 0.5) * 0.3;
    p.life = 0.55 + rng() * 0.5;
  }
}
function waterAlive() {
  if (!waterPool) return 0;
  return waterPool.parts.filter((p) => p.life > 0).length;
}
// Wind drift in world units (M4): smoke and embers lean with the
// wind so the compass direction reads in motion, not only in the
// HUD. World: +x east, +z south (cellToWorld: wz grows southward).
function windDrift() {
  if (!state.run) return { vx: 0.1, vz: 0 };
  const w = windAt(state.run.board, state.run.turn + 1);
  const base = { vx: 0.08, vz: 0 };
  if (!w) return base;
  const push = 0.42;
  if (w === 'E') return { vx: push, vz: 0 };
  if (w === 'W') return { vx: -push, vz: 0 };
  if (w === 'S') return { vx: 0, vz: push };
  return { vx: 0, vz: -push }; // N
}
function embersAlive() {
  if (!emberPool) return 0;
  return emberPool.parts.filter((p) => p.life > 0).length;
}
function smokeAlive() {
  if (!smokePool) return 0;
  return smokePool.parts.filter((p) => p.life > 0).length;
}

// ---- authored props -------------------------------------------------
const MATS = {};
function initMats() {
  if (MATS.pine) return;
  MATS.pine = new THREE.MeshStandardMaterial({ color: 0x1e4a3e, roughness: 0.95 });
  MATS.pineDark = new THREE.MeshStandardMaterial({ color: 0x14332a, roughness: 0.95 });
  MATS.trunk = new THREE.MeshStandardMaterial({ color: 0x4a3421, roughness: 1 });
  MATS.scrub = new THREE.MeshStandardMaterial({ color: 0x3d6a4a, roughness: 1 });
  MATS.scrubLight = new THREE.MeshStandardMaterial({ color: 0x5a8a5e, roughness: 1 });
  MATS.rock = new THREE.MeshStandardMaterial({ color: 0x7d868e, roughness: 1, flatShading: true });
  MATS.water = new THREE.MeshStandardMaterial({ color: 0x2a5a6e, roughness: 0.25, metalness: 0.15 });
  MATS.cabinWall = new THREE.MeshStandardMaterial({ color: 0x6a4a30, roughness: 0.9 });
  MATS.cabinRoof = new THREE.MeshStandardMaterial({ color: 0x3a2a20, roughness: 0.95 });
  MATS.windowLit = new THREE.MeshStandardMaterial({ color: 0xffd9a0, emissive: 0xffb46b, emissiveIntensity: 1.8 });
  MATS.windowDark = new THREE.MeshStandardMaterial({ color: 0x1a1410, roughness: 0.6 });
  MATS.charred = new THREE.MeshStandardMaterial({ color: 0x141210, roughness: 1 });
  MATS.flameOuter = new THREE.MeshStandardMaterial({ color: 0xff5a1a, emissive: 0xe64d00, emissiveIntensity: 1.7, transparent: true, opacity: 0.92 });
  MATS.flameInner = new THREE.MeshStandardMaterial({ color: 0xffb84a, emissive: 0xff9a2a, emissiveIntensity: 2.1, transparent: true, opacity: 0.95 });
  MATS.tanker = new THREE.MeshStandardMaterial({ color: 0x8a3a2a, metalness: 0.4, roughness: 0.5 });
  MATS.wood = new THREE.MeshStandardMaterial({ color: 0x5a4230, roughness: 0.95 });
  MATS.brass = new THREE.MeshStandardMaterial({ color: 0xc9a24a, metalness: 0.7, roughness: 0.35 });
  // M5: keep the IBL subtle — it should model form, not wash the dusk out.
  for (const m of Object.values(MATS)) m.envMapIntensity = 0.4;
  MATS.brass.envMapIntensity = 0.9;
  MATS.tanker.envMapIntensity = 0.7;
  MATS.water.envMapIntensity = 0.8;
}

function buildPine(rng, charred = false) {
  const g = new THREE.Group();
  const trunkMat = charred ? MATS.charred : MATS.trunk;
  const leafMat = charred ? MATS.charred : MATS.pine;
  const leafMat2 = charred ? MATS.charred : MATS.pineDark;
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.08, 0.5, 7), trunkMat);
  trunk.position.y = 0.25; trunk.castShadow = true;
  g.add(trunk);
  // M5: four tiers with per-instance jitter so no two pines share a
  // silhouette; a bare leader spike tops the tree.
  const tiers = [
    { r: 0.44, h: 0.55, y: 0.6 },
    { r: 0.35, h: 0.5, y: 0.92 },
    { r: 0.26, h: 0.44, y: 1.2 },
    { r: 0.16, h: 0.36, y: 1.44 },
  ];
  tiers.forEach((t, i) => {
    const cone = new THREE.Mesh(
      new THREE.ConeGeometry(t.r * (0.92 + rng() * 0.16), t.h, 10),
      i % 2 ? leafMat2 : leafMat,
    );
    cone.position.set((rng() - 0.5) * 0.05, t.y, (rng() - 0.5) * 0.05);
    cone.castShadow = true;
    g.add(cone);
  });
  const leader = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.03, 0.22, 6), trunkMat);
  leader.position.y = 1.66;
  g.add(leader);
  g.rotation.y = rng() * Math.PI * 2;
  const s = 0.85 + rng() * 0.35;
  g.scale.setScalar(s);
  return g;
}
function buildScrub(rng, charred = false) {
  const g = new THREE.Group();
  const mat = charred ? MATS.charred : MATS.scrub;
  const mat2 = charred ? MATS.charred : MATS.scrubLight;
  const n = 2 + Math.floor(rng() * 2);
  for (let i = 0; i < n; i++) {
    const blob = new THREE.Mesh(new THREE.IcosahedronGeometry(0.16 + rng() * 0.1, 0), i % 2 ? mat2 : mat);
    blob.position.set((rng() - 0.5) * 0.4, 0.14 + rng() * 0.08, (rng() - 0.5) * 0.4);
    blob.scale.y = 0.7;
    blob.castShadow = true;
    g.add(blob);
  }
  return g;
}
function buildRock(rng) {
  const g = new THREE.Group();
  const big = new THREE.Mesh(new THREE.DodecahedronGeometry(0.34, 0), MATS.rock);
  big.position.y = 0.22; big.scale.y = 0.75; big.rotation.y = rng() * Math.PI;
  big.castShadow = true; big.receiveShadow = true;
  g.add(big);
  const small = new THREE.Mesh(new THREE.DodecahedronGeometry(0.18, 0), MATS.rock);
  small.position.set(0.26, 0.1, -0.18); small.scale.y = 0.7; small.castShadow = true;
  g.add(small);
  // M5: moss cap — a flattened scrub-green patch on the outcrop so
  // rock reads as hillside stone, not a grey primitive.
  const moss = new THREE.Mesh(new THREE.IcosahedronGeometry(0.2, 0), MATS.scrub);
  moss.position.set(-0.06, 0.44, 0.05); moss.scale.set(1, 0.35, 1);
  g.add(moss);
  const shard = new THREE.Mesh(new THREE.DodecahedronGeometry(0.11, 0), MATS.rock);
  shard.position.set(-0.28, 0.06, 0.2); shard.scale.y = 0.6; shard.castShadow = true;
  g.add(shard);
  return g;
}
function buildCabin(charred = false) {
  const g = new THREE.Group();
  const wall = charred ? MATS.charred : MATS.cabinWall;
  const roof = charred ? MATS.charred : MATS.cabinRoof;
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.42, 0.52), wall);
  body.position.y = 0.21; body.castShadow = true;
  g.add(body);
  const roofMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.52, 0.3, 4, 1), roof);
  roofMesh.rotation.y = Math.PI / 4;
  roofMesh.scale.set(1, 1, 0.78);
  roofMesh.position.y = 0.57; roofMesh.castShadow = true;
  g.add(roofMesh);
  const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.22, 0.1), charred ? MATS.charred : MATS.rock);
  chimney.position.set(0.18, 0.66, -0.1); chimney.castShadow = true;
  g.add(chimney);
  const winMat = charred ? MATS.windowDark : MATS.windowLit;
  for (const sx of [-0.16, 0.16]) {
    const win = new THREE.Mesh(new THREE.PlaneGeometry(0.12, 0.14), winMat);
    win.position.set(sx, 0.24, 0.265);
    g.add(win);
    // M5: window cross-frames so lit windows read as cabin windows,
    // not glowing rectangles.
    const frameMat = charred ? MATS.charred : MATS.wood;
    const fv = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.15, 0.012), frameMat);
    fv.position.set(sx, 0.24, 0.272);
    g.add(fv);
    const fh = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.018, 0.012), frameMat);
    fh.position.set(sx, 0.24, 0.272);
    g.add(fh);
  }
  const door = new THREE.Mesh(new THREE.PlaneGeometry(0.14, 0.26), charred ? MATS.charred : MATS.wood);
  door.position.set(0, 0.16, 0.265);
  g.add(door);
  if (!charred) {
    // M5: porch posts + woodpile — the cabin is a home, not a box.
    for (const sx of [-0.26, 0.26]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.34, 6), MATS.wood);
      post.position.set(sx, 0.17, 0.36); post.castShadow = true;
      g.add(post);
    }
    const porchRoof = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.03, 0.22), MATS.cabinRoof);
    porchRoof.position.set(0, 0.36, 0.32); porchRoof.rotation.x = 0.18; porchRoof.castShadow = true;
    g.add(porchRoof);
    for (let i = 0; i < 3; i++) {
      const log = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.3, 7), MATS.trunk);
      log.rotation.z = Math.PI / 2;
      log.position.set(-0.42, 0.05 + (i === 2 ? 0.08 : 0), -0.05 + (i % 2) * 0.1);
      g.add(log);
    }
  }
  return g;
}
function buildTanker() {
  const g = new THREE.Group();
  const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.62, 12), MATS.tanker);
  tank.rotation.z = Math.PI / 2;
  tank.position.y = 0.32; tank.castShadow = true;
  g.add(tank);
  const frame = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.06, 0.3), MATS.charred);
  frame.position.y = 0.14;
  g.add(frame);
  for (const sx of [-0.22, 0.22]) {
    for (const sz of [-0.16, 0.16]) {
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.05, 10), MATS.charred);
      wheel.rotation.x = Math.PI / 2;
      wheel.position.set(sx, 0.09, sz);
      g.add(wheel);
    }
  }
  const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.3, 6), MATS.brass);
  pipe.position.set(0.36, 0.4, 0); pipe.rotation.z = 0.4;
  g.add(pipe);
  return g;
}
function buildFlames() {
  const g = new THREE.Group();
  const outer = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.85, 9), MATS.flameOuter);
  outer.position.y = 0.45;
  g.add(outer);
  const inner = new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.55, 8), MATS.flameInner);
  inner.position.y = 0.34;
  g.add(inner);
  // M5: white-hot core — the hottest part of the flame, and the one
  // element bright enough to bloom hard.
  const core = new THREE.Mesh(
    new THREE.ConeGeometry(0.08, 0.3, 7),
    new THREE.MeshStandardMaterial({ color: 0xfff2d8, emissive: 0xffd9a0, emissiveIntensity: 3.2, transparent: true, opacity: 0.95 }),
  );
  core.position.y = 0.24;
  g.add(core);
  g.visible = false;
  return { group: g, outer, inner, core };
}
function buildLookout() {
  const g = new THREE.Group();
  const legMat = MATS.wood;
  for (const [sx, sz] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 2.6, 6), legMat);
    leg.position.set(sx * 0.8, 1.3, sz * 0.8);
    leg.rotation.z = -sx * 0.18;
    leg.rotation.x = sz * 0.18;
    leg.castShadow = true;
    g.add(leg);
  }
  // M5: cross-bracing between the legs — a real tower silhouette.
  for (const [ry, rz] of [[0, 0.42], [0, -0.42]]) {
    const brace = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.9, 6), legMat);
    brace.position.set(0, 1.5, rz);
    brace.rotation.z = 0.62;
    brace.castShadow = true;
    g.add(brace);
    const brace2 = brace.clone();
    brace2.rotation.z = -0.62;
    g.add(brace2);
  }
  const cab = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.7, 1.1), MATS.cabinWall);
  cab.position.y = 2.9; cab.castShadow = true;
  g.add(cab);
  // M5: catwalk railing around the cab.
  const railMat = MATS.wood;
  for (const [x, z, w, d] of [[0, 0.68, 1.45, 0.05], [0, -0.68, 1.45, 0.05], [0.68, 0, 0.05, 1.45], [-0.68, 0, 0.05, 1.45]]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(w, 0.05, d), railMat);
    rail.position.set(x, 3.05, z);
    g.add(rail);
  }
  for (const [x, z] of [[-0.68, -0.68], [0.68, -0.68], [-0.68, 0.68], [0.68, 0.68], [0, -0.68], [0, 0.68], [-0.68, 0], [0.68, 0]]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.42, 0.045), railMat);
    post.position.set(x, 2.85, z);
    g.add(post);
  }
  const deck = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.07, 1.5), railMat);
  deck.position.y = 2.62; deck.castShadow = true;
  g.add(deck);
  const roof = new THREE.Mesh(new THREE.ConeGeometry(0.95, 0.5, 4), MATS.cabinRoof);
  roof.rotation.y = Math.PI / 4;
  roof.position.y = 3.5; roof.castShadow = true;
  g.add(roof);
  const winMat = MATS.windowLit;
  for (let i = 0; i < 4; i++) {
    const win = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.3), winMat);
    const ang = (i / 4) * Math.PI * 2;
    win.position.set(Math.sin(ang) * 0.56, 2.95, Math.cos(ang) * 0.56);
    win.rotation.y = ang;
    g.add(win);
  }
  const lamp = new THREE.Mesh(
    new THREE.SphereGeometry(0.09, 10, 8),
    new THREE.MeshStandardMaterial({ color: 0xffd9a0, emissive: 0xffb46b, emissiveIntensity: 1.4 }),
  );
  lamp.position.y = 3.85;
  g.add(lamp);
  const lampLight = new THREE.PointLight(0xffb46b, 6, 8, 1.6);
  lampLight.position.y = 3.85;
  g.add(lampLight);
  // Wind vane (seeded at M1: calm air, slow idle sway).
  const vaneGroup = new THREE.Group();
  const vanePole = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.5, 6), MATS.brass);
  vanePole.position.y = 0.25;
  vaneGroup.add(vanePole);
  const arrow = new THREE.Group();
  const shaft = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.03, 0.03), MATS.brass);
  arrow.add(shaft);
  const tip = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.16, 6), MATS.brass);
  tip.rotation.z = -Math.PI / 2;
  tip.position.x = 0.32;
  arrow.add(tip);
  const fin = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, 0.02), MATS.brass);
  fin.position.x = -0.28;
  arrow.add(fin);
  arrow.position.y = 0.5;
  vaneGroup.add(arrow);
  vaneGroup.position.set(0.55, 3.2, 0.55);
  g.add(vaneGroup);
  // Lookout flag (raised on containment).
  const flagPole = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 1.1, 6), MATS.wood);
  flagPole.position.set(-0.55, 3.3, -0.55);
  g.add(flagPole);
  const flagMat = new THREE.MeshStandardMaterial({ color: 0xe06a2a, roughness: 0.9, emissive: 0x5a2410, emissiveIntensity: 0.4, side: THREE.DoubleSide });
  const flag = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.3), flagMat);
  flag.position.set(-0.3, 3.7, -0.55);
  g.add(flag);
  return { group: g, flag, flagMat, vane: arrow, lamp, lampLight };
}

function buildHillsideView(board) {
  if (!scene) return;
  initMats();
  if (boardGroup) {
    scene.remove(boardGroup);
    boardGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
  }
  boardGroup = new THREE.Group();
  cellViews = [];
  // Terrain apron under the board so the hillside sits on ground, not void.
  const apron = new THREE.Mesh(
    new THREE.CircleGeometry(Math.max(board.cols, board.rows) * 1.15, 40),
    new THREE.MeshStandardMaterial({ color: 0x1a2e26, roughness: 1 }),
  );
  apron.rotation.x = -Math.PI / 2;
  apron.position.y = -0.09;
  apron.receiveShadow = true;
  boardGroup.add(apron);
  const pineGroundTex = groundTexture('#24473c', (r) => `rgb(${30 + Math.floor(r() * 20)},${66 + Math.floor(r() * 26)},${52 + Math.floor(r() * 20)})`, 1234);
  const scrubGroundTex = groundTexture('#3a5a44', (r) => `rgb(${52 + Math.floor(r() * 24)},${88 + Math.floor(r() * 30)},${62 + Math.floor(r() * 22)})`, 777);
  const rockGroundTex = groundTexture('#5a6066', (r) => `rgb(${84 + Math.floor(r() * 24)},${90 + Math.floor(r() * 24)},${96 + Math.floor(r() * 24)})`, 31);
  const dirtTex = groundTexture('#5a4632', (r) => `rgb(${84 + Math.floor(r() * 26)},${66 + Math.floor(r() * 22)},${46 + Math.floor(r() * 18)})`, 99);
  const groundMats = {
    pine: new THREE.MeshStandardMaterial({ map: pineGroundTex, roughness: 1 }),
    scrub: new THREE.MeshStandardMaterial({ map: scrubGroundTex, roughness: 1 }),
    rock: new THREE.MeshStandardMaterial({ map: rockGroundTex, roughness: 1 }),
    water: new THREE.MeshStandardMaterial({ color: 0x2a5a6e, roughness: 0.25, metalness: 0.15 }),
    cabin: new THREE.MeshStandardMaterial({ map: dirtTex, roughness: 1 }),
    tanker: new THREE.MeshStandardMaterial({ map: rockGroundTex, roughness: 1 }),
  };
  for (const m of Object.values(groundMats)) m.envMapIntensity = 0.25; // M5: ground stays matte
  const wetMats = {};
  const burntMats = {};
  const cutMats = {};
  for (const t of Object.keys(groundMats)) {
    wetMats[t] = groundMats[t].clone();
    wetMats[t].color = new THREE.Color(0x5a6a72);
    burntMats[t] = new THREE.MeshStandardMaterial({ color: 0x17140f, roughness: 1 });
    cutMats[t] = new THREE.MeshStandardMaterial({ map: dirtTex, color: 0xb89878, roughness: 1 });
  }
  boardGroup.userData.groundMats = groundMats;
  boardGroup.userData.wetMats = wetMats;
  boardGroup.userData.burntMats = burntMats;
  boardGroup.userData.cutMats = cutMats;

  const groundGeo = new THREE.BoxGeometry(0.98, 0.16, 0.98);
  const rng = mulberry32(board.id * 31 + 7);
  for (let y = 0; y < board.rows; y++) {
    for (let x = 0; x < board.cols; x++) {
      const i = idx(board, x, y);
      const terrain = board.terrain[i];
      const { wx, wz, wy } = cellToWorld(board, x, y);
      const cellGroup = new THREE.Group();
      cellGroup.position.set(wx, wy, wz);
      cellGroup.userData.cellIndex = i;
      const ground = new THREE.Mesh(groundGeo, groundMats[terrain]);
      ground.position.y = -0.08;
      ground.receiveShadow = true;
      ground.name = 'floor';
      ground.userData.cellIndex = i;
      cellGroup.add(ground);
      let prop = null;
      let charred = null;
      if (terrain === 'pine') { prop = buildPine(rng); charred = buildPine(rng, true); }
      else if (terrain === 'scrub') { prop = buildScrub(rng); charred = buildScrub(rng, true); }
      else if (terrain === 'rock') { prop = buildRock(rng); }
      else if (terrain === 'cabin') { prop = buildCabin(); charred = buildCabin(true); }
      else if (terrain === 'tanker') { prop = buildTanker(); }
      if (prop) cellGroup.add(prop);
      if (charred) { charred.visible = false; cellGroup.add(charred); }
      // Cut stump (shown when the cell is a firebreak).
      const stump = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 0.14, 8), MATS.trunk);
      stump.position.y = 0.07;
      stump.visible = false;
      cellGroup.add(stump);
      // Scorch disc (M3): scorched fuel darkens toward ignition —
      // opacity scales with heat so "about to catch" reads in a
      // still frame, not only in the HUD count.
      const scorch = new THREE.Mesh(
        new THREE.CircleGeometry(0.46, 20),
        new THREE.MeshBasicMaterial({ color: 0x1a0f08, transparent: true, opacity: 0, depthWrite: false }),
      );
      scorch.rotation.x = -Math.PI / 2;
      scorch.position.y = 0.015;
      scorch.renderOrder = 1;
      scorch.visible = false;
      cellGroup.add(scorch);
      const flames = buildFlames();
      flames.group.position.y = 0.05;
      cellGroup.add(flames.group);
      boardGroup.add(cellGroup);
      cellViews.push({
        group: cellGroup, ground, prop, charred, stump, scorch,
        flames: flames.group, flameOuter: flames.outer, flameInner: flames.inner,
        terrain, phase: rng() * Math.PI * 2,
      });
    }
  }
  const outer = new THREE.Mesh(
    new THREE.PlaneGeometry(110, 110),
    new THREE.MeshStandardMaterial({ color: 0x1d3028, roughness: 1 }),
  );
  outer.rotation.x = -Math.PI / 2;
  outer.position.y = -0.25;
  outer.receiveShadow = true;
  boardGroup.add(outer);

  // Cursor + hover rings (where the crew is aiming — state, not advice).
  cursorRing = new THREE.Mesh(
    new THREE.RingGeometry(0.36, 0.48, 4),
    new THREE.MeshBasicMaterial({ color: 0xfaf6ec, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }),
  );
  cursorRing.rotation.x = -Math.PI / 2;
  cursorRing.rotation.z = Math.PI / 4;
  cursorRing.renderOrder = 3;
  boardGroup.add(cursorRing);
  hoverRing = new THREE.Mesh(
    new THREE.RingGeometry(0.4, 0.5, 24),
    new THREE.MeshBasicMaterial({ color: 0xe8c878, transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthWrite: false }),
  );
  hoverRing.rotation.x = -Math.PI / 2;
  hoverRing.renderOrder = 3;
  hoverRing.visible = false;
  boardGroup.add(hoverRing);

  // Cursor beam (M3): a thin shaft of light above the ring so the
  // selected cell reads even under tall pines and flames.
  cursorBeam = new THREE.Mesh(
    new THREE.CylinderGeometry(0.045, 0.045, 1.9, 8, 1, true),
    new THREE.MeshBasicMaterial({ color: 0xfaf6ec, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide }),
  );
  cursorBeam.renderOrder = 4;
  cursorBeam.visible = false;
  boardGroup.add(cursorBeam);

  // Denial marker (M3): red X flashed where an action was refused.
  denialMarker = new THREE.Group();
  const xMat = new THREE.MeshBasicMaterial({ color: 0xe0483a, transparent: true, opacity: 0.95, depthWrite: false, side: THREE.DoubleSide });
  for (const rot of [Math.PI / 4, -Math.PI / 4]) {
    const bar = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.11), xMat);
    bar.rotation.x = -Math.PI / 2;
    bar.rotation.z = rot;
    denialMarker.add(bar);
  }
  denialMarker.renderOrder = 5;
  denialMarker.visible = false;
  boardGroup.add(denialMarker);

  // Lookout tower at the NW shoulder of the hillside.
  lookout = buildLookout();
  lookout.group.position.set(-board.cols / 2 - 2.2, 0.8, -board.rows / 2 - 0.6);
  boardGroup.add(lookout.group);

  // M5 layered foreground/background: tall framing pines at the two
  // south corners (between camera and board, at the frame edges) and
  // a dark silhouette row along the north shoulder behind the board,
  // so the hillside sits in a forest instead of on a disc.
  const frameRng = mulberry32(board.id * 97 + 5);
  for (const sx of [-1, 1]) {
    const fg = buildPine(frameRng);
    fg.scale.setScalar(2.1);
    fg.position.set(sx * (board.cols / 2 + 1.6), 0.2, board.rows / 2 + 1.4);
    boardGroup.add(fg);
  }
  for (let i = 0; i < 7; i++) {
    const bg = buildPine(frameRng);
    bg.scale.setScalar(1.5 + frameRng() * 0.7);
    bg.position.set(
      -board.cols / 2 + (i / 6) * board.cols + (frameRng() - 0.5),
      1.4 + frameRng() * 0.5,
      -board.rows / 2 - 2.4 - frameRng() * 1.2,
    );
    boardGroup.add(bg);
  }

  scene.add(boardGroup);
  syncCellVisuals();
  fitCamera();
}

function syncCellVisuals() {
  if (!state.run || !boardGroup) return;
  const run = state.run;
  const { groundMats, wetMats, burntMats, cutMats } = boardGroup.userData;
  let fireX = 0, fireY = 0, fireZ = 0, fireN = 0;
  for (let i = 0; i < cellViews.length; i++) {
    const cv = cellViews[i];
    const st = run.state[i];
    const t = cv.terrain;
    if (st === S.BURNT) cv.ground.material = burntMats[t];
    else if (st === S.CUT) cv.ground.material = cutMats[t];
    else if (st === S.WET) cv.ground.material = wetMats[t];
    else cv.ground.material = groundMats[t];
    const showCharred = st === S.BURNT || st === S.BURNING;
    if (cv.prop) cv.prop.visible = !showCharred && st !== S.CUT;
    if (cv.charred) cv.charred.visible = showCharred;
    cv.stump.visible = st === S.CUT && (t === 'pine' || t === 'scrub');
    // Scorch disc: heat fraction toward catch (scrub 2, pine/cabin 3).
    if (cv.scorch) {
      const heat = st === S.FUEL ? run.timer[i] : 0;
      if (heat > 0 && isFuelTerrain(t)) {
        const frac = clamp(heat / Math.max(1, FUEL[t].catch), 0, 1);
        cv.scorch.visible = true;
        cv.scorch.material.opacity = 0.32 + frac * 0.6;
        cv.scorch.material.color.setHex(frac >= 0.66 ? 0x3a1508 : 0x1a0f08);
      } else {
        cv.scorch.visible = false;
      }
    }
    cv.flames.visible = st === S.BURNING;
    if (st === S.BURNING) {
      fireX += cv.group.position.x;
      fireY += cv.group.position.y;
      fireZ += cv.group.position.z;
      fireN += 1;
    }
  }
  if (fireLight) {
    if (fireN > 0) {
      fireLight.position.set(fireX / fireN, fireY / fireN + 1.2, fireZ / fireN);
      fireLight.intensity = 14;
    } else {
      fireLight.intensity = 0;
    }
  }
  if (lookout) {
    const won = run.phase === 'won';
    lookout.flagMat.emissiveIntensity = won ? 1.6 : 0.4;
    lookout.lamp.material.emissiveIntensity = (won ? 3.2 : 1.4) + state.containedFlare * 3;
    lookout.lampLight.intensity = (won ? 14 : 6) + state.containedFlare * 16;
  }
}

// ------------------------------------------------------------------ feel
function fireFx(kind, opts = {}) {
  const spec = FEEDBACK[kind] || FEEDBACK.cut;
  fxCounts[kind] = (fxCounts[kind] || 0) + 1;
  const shakeSetting = (settings.shake ?? 100) / 100;
  state.trauma = clamp(state.trauma + spec.trauma * shakeSetting, 0, 1);
  if (spec.hitStop > 0) {
    state.timeScale = 0.05;
    state.hitStopUntil = performance.now() + spec.hitStop * 1000;
  }
  if (spec.flash > 0 && settings.flash !== false) {
    state.flashT = spec.flash;
    $('hit-flash').style.opacity = String(spec.flash);
  }
  if (opts.cell && state.run) {
    const { wx, wz, wy } = cellToWorld(state.run.board, opts.cell.x, opts.cell.y);
    const spread = kind === 'clear' ? 1.6 : kind === 'fail' ? 1.0 : 0.4;
    const up = kind === 'clear' ? 2.0 : 1.1;
    // Water kinds spray creek-blue; everything else sparks ember.
    if (kind === 'douse' || kind === 'wet' || kind === 'refill') {
      spawnWater(wx, wy, wz, spec.particles, spread);
    } else {
      spawnEmbers(wx, wy, wz, spec.particles, spread, up);
    }
  }
  if (opts.pop) showPop(opts.pop, opts.popKind || 'info');
  playSfx(opts.sfx || spec.sfx);
}
let popSeq = 0;
function showPop(text, kind = 'info') {
  const el = document.createElement('div');
  el.className = `pop pop-${kind}`;
  el.textContent = text;
  // Stagger simultaneous pops (action + ignition + score) so they
  // never stack into one unreadable blob.
  const slot = popSeq++ % 3;
  el.style.left = `${42 + slot * 7 + Math.random() * 3}%`;
  el.style.top = `${33 + slot * 5}%`;
  el.style.fontSize = '1.4em';
  $('pops').appendChild(el);
  setTimeout(() => el.remove(), 950);
}
function showToast(text, ms = 1800) {
  const toast = $('hud-toast');
  toast.textContent = text;
  toast.classList.remove('hidden', 'toast-out');
  state.toastUntil = performance.now() + ms;
  $('sr-status').textContent = text;
}
// Cursor readout: WHERE the crew is aiming and WHAT is there —
// pure state (terrain, heat, wet/burning), never advice.
function cellStateText(run, x, y) {
  if (!run || x < 0 || y < 0 || x >= run.board.cols || y >= run.board.rows) return 'open slope';
  const i = idx(run.board, x, y);
  const t = run.board.terrain[i];
  const st = run.state[i];
  const name = { pine: 'Pine', scrub: 'Scrub', rock: 'Rock', water: 'Water', cabin: 'Cabin', tanker: 'Tanker' }[t] || t;
  if (st === S.BURNING) return `${name} — burning`;
  if (st === S.BURNT) return `${name} — burnt`;
  if (st === S.CUT) return 'Firebreak';
  if (st === S.WET) return `${name} — wet (${run.timer[i]} turn${run.timer[i] === 1 ? '' : 's'} left)`;
  if (st === S.FUEL && run.timer[i] > 0 && isFuelTerrain(t)) return `${name} — smoking ${run.timer[i]}/${FUEL[t].catch}`;
  return name;
}
function cursorReadoutText() {
  const run = state.run;
  if (!run || state.demo) return '';
  const cell = hoverCell || state.cursor;
  const col = String.fromCharCode(65 + cell.x);
  return `Cursor ${col}${cell.y + 1} · ${cellStateText(run, cell.x, cell.y)} · ${state.tool === 'cut' ? 'CUT' : 'DOUSE'} ready`;
}
function feelInfo() {
  return {
    fxCounts: { ...fxCounts },
    particlesAlive: embersAlive(),
    waterAlive: waterAlive(),
    smokeAlive: smokeAlive(),
    trauma: state.trauma,
    flashT: state.flashT,
    zoomT: 0,
    shakeSetting: (settings.shake ?? 100) / 100,
    flashEnabled: settings.flash !== false,
    flames: cellViews.filter((c) => c.flames.visible).length,
    scorchedVisible: cellViews.filter((c) => c.scorch && c.scorch.visible).length,
    cursor: { ...state.cursor },
    cursorReadout: cursorReadoutText(),
    tool: state.tool,
    lastDenied: state.lastDenied,
    denialMarkerVisible: !!(denialMarker && denialMarker.visible),
    wind: state.run ? windAt(state.run.board, state.run.turn + 1) : null,
    danger: dangerCount(),
    toastVisible: !$('hud-toast').classList.contains('hidden'),
    flagPhase: state.flagPhase,
    flagSway: lookout ? lookout.flag.rotation.y : 0,
    vaneAngle: state.vaneAngle,
    lookoutLamp: lookout ? lookout.lamp.material.emissiveIntensity : 0,
    containedFlare: state.containedFlare,
    lowTurns: !!(state.run && !state.demo && (state.run.board.budget - state.run.turn) <= 3 && state.run.phase === 'playing'),
  };
}

// ------------------------------------------------------------------ screens
const SCREENS = ['menu', 'hillsides', 'howto', 'settings', 'pause', 'complete', 'gameover'];
function showScreen(name) {
  for (const s of SCREENS) $(s).classList.toggle('hidden', s !== name);
  const inGame = name === null;
  $('hud').classList.toggle('hidden', !inGame && name !== 'pause');
}
function pushScreen(name) {
  state.screenStack.push(name);
  showScreen(name);
  const focusId = {
    menu: 'btn-play', hillsides: 'btn-hillsides-back', howto: 'btn-howto-close',
    settings: 'btn-settings-close', pause: 'btn-resume',
    complete: 'btn-next', gameover: 'btn-retry',
  }[name];
  if (focusId) setTimeout(() => { const el = $(focusId); if (el) el.focus(); }, 30);
}
function popScreen() {
  state.screenStack.pop();
  const top = state.screenStack[state.screenStack.length - 1];
  if (top) showScreen(top);
  else showScreen(null);
}
function resetScreens(name) {
  state.screenStack = name ? [name] : [];
  showScreen(name);
}

function renderHillsideCards() {
  const grid = $('hillside-grid');
  grid.innerHTML = '';
  for (const board of HILLSIDES) {
    const unlocked = isHillsideUnlocked(save, board.id) || urlUnlock;
    const best = save.best[board.id];
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'level-card';
    card.disabled = !unlocked;
    const windTxt = board.windSchedule
      ? `wind ${board.windSchedule.map((e) => e.dir).join('→')}${board.emberEvery ? ` · embers/${board.emberEvery}` : ''}`
      : 'calm';
    const tankTxt = board.waterEnabled ? `tank ${board.tankCap}` : 'tank sealed';
    card.innerHTML = unlocked
      ? `${best ? '<span class="card-flag">⚑</span> ' : ''}Hillside ${board.id} — ${board.name} · ${board.cols}×${board.rows} · ${board.cabins.length} cabin${board.cabins.length === 1 ? '' : 's'} · par ${board.parActions} · ${windTxt} · ${tankTxt}${best ? ` · Best ${best.score} <span class="card-rank">RANK ${best.rank || ''}</span>` : ''}`
      : `Hillside ${board.id} — Locked`;
    card.addEventListener('click', () => { playSfx('ui'); startHillsideById(board.id); });
    grid.appendChild(card);
  }
  $('hillsides-hint').textContent = 'Contain a hillside to unlock the next. Ranks: S within 1 action of par · A within 4 · B any clear.';
}

function updateMenuLines() {
  const cleared = Object.keys(save.best).length;
  $('menu-best').textContent = cleared > 0
    ? `${cleared} of ${HILLSIDES.length} hillsides contained — best scores saved per hillside.`
    : `${HILLSIDES.length} hillsides to hold. Cut, douse, contain.`;
}

function nextUnclearedId() {
  for (const board of HILLSIDES) {
    if (!save.best[board.id]) return board.id;
  }
  return HILLSIDES.length;
}

// ------------------------------------------------------------------ game flow
function startDemo() {
  state.demo = true;
  state.demoHillside = 1;
  startDemoHillside(1);
}
function startDemoHillside(id) {
  const run = startRun(id);
  if (!run) return;
  state.run = run;
  state.demoHillside = id;
  state.demoPath = run.board.parPath || [];
  state.demoIndex = 0;
  state.demoTimer = 0;
  state.peakBurning = run.burningCount;
  buildHillsideView(run.board);
}
function startHillsideById(id) {
  const run = startRun(id);
  if (!run) return false;
  state.demo = false;
  state.hillsideId = id;
  state.run = run;
  state.phase = 'playing';
  state.runTime = 0;
  state.autopilot = false;
  state.autoIndex = 0;
  state.peakBurning = run.burningCount;
  prevScore = run.score;
  prevBurning = run.burningCount;
  state.containedFlare = 0;
  state.cursor = { x: Math.floor(run.board.cols / 2), y: Math.floor(run.board.rows / 2) };
  buildHillsideView(run.board);
  resetScreens(null);
  updateHud();
  ensureAudio();
  startMusic();
  showToast(`${run.board.name} — ${run.board.hint}`, 4200);
  return true;
}
function restartHillside() {
  if (state.demo || !state.run) return;
  const id = state.hillsideId;
  startHillsideById(id);
  fireFx('restart');
  showToast('Hillside reset — fresh crew, full budget.', 1400);
}
function quitToMenu() {
  document.body.classList.remove('low-turns');
  state.phase = 'menu';
  state.autopilot = false;
  resetScreens('menu');
  renderHillsideCards();
  updateMenuLines();
  startDemo();
}
function pauseGame() {
  if (state.phase !== 'playing') return;
  state.phase = 'pause';
  stopMusic(); // the crew holds its breath
  pushScreen('pause');
}
function resumeGame() {
  if (state.phase !== 'pause') return;
  state.phase = 'playing';
  state.screenStack = [];
  showScreen(null);
  startMusic();
}

function onRunEnd() {
  document.body.classList.remove('low-turns');
  const run = state.run;
  if (run.phase === 'won') {
    state.containedFlare = 1;
    fireFx('clear', { pop: `+${run.score}`, cell: { x: Math.floor(run.board.cols / 2), y: Math.floor(run.board.rows / 2) } });
    const rank = rankFor(run);
    recordBest(save, run.board.id, { score: run.score, actions: run.turn, rank, won: true });
    persistSave();
    state.phase = 'complete';
    $('hud-toast').classList.add('hidden'); state.toastUntil = 0;
    $('complete-title').textContent = `${run.board.name} Contained`;
    $('complete-score').textContent = `Score ${run.score}`;
    const p = run.scoreParts;
    $('complete-parts').textContent = `Containment ${p.clear} + Cabins ${p.cabins} + Forest ${p.forest} + Turns spare ${p.spare} = ${run.score}`;
    $('complete-detail').textContent = `Contained in ${run.turn} actions (par ${run.board.parActions}) with ${run.board.budget - run.turn} turns to spare. ${run.cabinsStanding}/${run.board.cabins.length} cabins standing, ${run.forestLeft} forest cells left.`;
    $('complete-rank').textContent = `RANK ${rank}`;
    $('btn-next').disabled = run.board.id >= HILLSIDES.length;
    pushScreen('complete');
  } else if (run.phase === 'lost') {
    fireFx('fail');
    stopMusic(); // the music dies with the hillside
    state.phase = 'gameover';
    $('hud-toast').classList.add('hidden'); state.toastUntil = 0;
    if (run.failReason === 'cabin') {
      $('gameover-title').textContent = 'A Cabin Burned';
      $('gameover-detail').textContent = 'The fire reached a cabin. Seal the gaps earlier, and douse anything that catches near the cabins.';
    } else {
      $('gameover-title').textContent = 'The Fire Ran Free';
      $('gameover-detail').textContent = `The turn budget ran out with ${run.burningCount} cells still burning. Cut the gaps before the front arrives — chasing flames loses.`;
    }
    pushScreen('gameover');
  }
}

function doAct(tool, x, y) {
  if (!state.run || state.demo) return false;
  if (state.phase !== 'playing') return false;
  const run = state.run;
  const ok = simAct(run, tool, x, y);
  if (!ok) {
    state.lastDenied = run.deniedReason;
    const cellOk = typeof x === 'number' && typeof y === 'number' && x >= 0 && y >= 0 && x < run.board.cols && y < run.board.rows;
    fireFx('denied', { sfx: `denied-${run.deniedReason}`, cell: cellOk ? { x, y } : null, pop: deniedText(tool, run.deniedReason), popKind: 'bad' });
    // Red X at the refused cell + a short named toast (M3: the
    // toast no longer lingers — 1.4s, cleared by the next act).
    if (cellOk && denialMarker) {
      const { wx, wz, wy } = cellToWorld(run.board, x, y);
      denialMarker.position.set(wx, wy + 0.06, wz);
      denialMarker.visible = true;
      denialMarkerT = 0.7;
    }
    showToast(deniedText(tool, run.deniedReason), 1400);
    updateHud();
    return false;
  }
  state.lastDenied = null;
  // A successful action clears any lingering denial toast at once.
  $('hud-toast').classList.add('hidden');
  state.toastUntil = 0;
  state.cursor = { x, y };
  state.peakBurning = Math.max(state.peakBurning, run.burningCount);
  const ev = run.lastEvent;
  syncCellVisuals();
  if (ev) {
    if (ev.kind === 'cut') fireFx('cut', { cell: { x, y }, pop: 'Firebreak', popKind: 'good' });
    else if (ev.kind === 'douse') fireFx('douse', { cell: { x, y }, pop: 'Out!', popKind: 'good' });
    else if (ev.kind === 'wet') fireFx('wet', { cell: { x, y }, pop: 'Wet ground', popKind: 'good' });
    else if (ev.kind === 'refill') fireFx('refill', { cell: { x, y }, pop: 'Tank full', popKind: 'good' });
    // Ember jumps first (they caused the ignitions), then one burst
    // per ignited cell so the spread reads cell by cell.
    if (ev.emberJumps && ev.emberJumps.length > 0) {
      fireFx('ember', { cell: ev.emberJumps[0], pop: ev.emberJumps.length > 1 ? `${ev.emberJumps.length} ember jumps!` : 'Ember jump!', popKind: 'bad' });
      for (const c of ev.emberJumps.slice(1, 4)) {
        const { wx, wz, wy } = cellToWorld(run.board, c.x, c.y);
        spawnEmbers(wx, wy, wz, 10, 0.3, 1.4);
      }
    }
    if (ev.ignited && ev.ignited.length > 0) {
      const cabinHit = ev.ignited.find((c) => run.board.terrain[idx(run.board, c.x, c.y)] === 'cabin');
      if (cabinHit) {
        fireFx('cabinLost', { cell: cabinHit, pop: 'Cabin lost!', popKind: 'bad' });
      } else {
        fireFx('ignition', { cell: ev.ignited[0], pop: ev.ignited.length > 1 ? `${ev.ignited.length} ignited!` : 'Ignition!', popKind: 'bad' });
      }
      for (const c of ev.ignited.slice(1, 5)) {
        const { wx, wz, wy } = cellToWorld(run.board, c.x, c.y);
        spawnEmbers(wx, wy, wz, 12, 0.35, 1.2);
      }
    }
    if (ev.burntOut && ev.burntOut.length > 0) {
      fireFx('burntOut', { cell: ev.burntOut[0] });
    }
  }
  // Score delta pop (state, not advice): the crew sees the number move.
  const delta = run.score - prevScore;
  if (delta !== 0 && run.phase === 'playing') showPop(`${delta > 0 ? '+' : ''}${delta}`, delta > 0 ? 'good' : 'bad');
  prevScore = run.score;
  prevBurning = run.burningCount;
  updateHud();
  if (run.phase !== 'playing') onRunEnd();
  return true;
}

function setTool(tool) {
  if (tool !== 'cut' && tool !== 'douse') return;
  state.tool = tool;
  $('tool-cut').classList.toggle('selected', tool === 'cut');
  $('tool-douse').classList.toggle('selected', tool === 'douse');
  $('tool-cut').setAttribute('aria-pressed', String(tool === 'cut'));
  $('tool-douse').setAttribute('aria-pressed', String(tool === 'douse'));
}

function updateHud() {
  const run = state.run;
  if (!run || state.demo) return;
  const turnsLeft = run.board.budget - run.turn;
  $('hud-hillside').textContent = `Hillside ${run.board.id} — ${run.board.name} · ${run.board.cols}×${run.board.rows}`;
  const t = Math.floor(state.runTime);
  $('hud-time').textContent = `Time ${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  $('hud-score').textContent = `Score ${run.score}`;
  $('hud-actions').textContent = `Actions ${run.turn} · par ${run.board.parActions}`;
  const turnsEl = $('hud-turns');
  turnsEl.textContent = `TURNS ${turnsLeft}`;
  turnsEl.classList.toggle('low', turnsLeft <= 3 && run.phase === 'playing');
  document.body.classList.toggle('low-turns', turnsLeft <= 3 && run.phase === 'playing');
  const fill = $('hud-turns-fill');
  if (fill) {
    const pct = Math.max(0, Math.min(100, (turnsLeft / Math.max(1, run.board.budget)) * 100));
    fill.style.width = `${pct}%`;
    fill.classList.toggle('low', turnsLeft <= 3 && run.phase === 'playing');
  }
  const trend = run.burningCount > prevBurning ? ' ▲' : run.burningCount < prevBurning ? ' ▼' : '';
  $('hud-burning-count').textContent = `${run.burningCount}${trend}`;
  const smokingEl = $('hud-smoking-count');
  if (smokingEl) smokingEl.textContent = String(run.hotCount);
  $('hud-cabins-count').textContent = `${run.cabinsStanding}/${run.board.cabins.length}`;
  // Water tank gauge (M3): fill + count, sealed state named when locked.
  const waterFill = $('hud-water-fill');
  const waterCount = $('hud-water-count');
  if (waterFill && waterCount) {
    if (run.board.waterEnabled) {
      waterFill.style.width = `${Math.max(0, Math.min(100, (run.water / Math.max(1, run.board.tankCap)) * 100))}%`;
      waterCount.textContent = `${run.water}/${run.board.tankCap}`;
      waterFill.classList.toggle('empty', run.water <= 0);
    } else {
      waterFill.style.width = '100%';
      waterCount.textContent = 'SEALED';
      waterFill.classList.remove('empty');
    }
  }
  // Wind compass (M3): needle points where the wind blows TOWARD;
  // calm air reads CALM. State only — never advice.
  const needle = $('compass-needle');
  const compassLabel = $('compass-label');
  if (needle && compassLabel) {
    const windNow = windAt(run.board, run.turn + 1);
    const angles = { N: 0, E: 90, S: 180, W: 270 };
    needle.style.transform = `rotate(${windNow ? angles[windNow] : 0}deg)`;
    needle.classList.toggle('calm', !windNow);
    compassLabel.textContent = windNow ? `WIND ${windNow}` : 'CALM';
  }
  const cursorEl = $('hud-cursor');
  if (cursorEl) cursorEl.textContent = cursorReadoutText();
  const pips = $('hud-cabins-pips');
  pips.innerHTML = '';
  run.board.cabins.forEach((ci) => {
    const pip = document.createElement('span');
    const lost = run.state[ci] === S.BURNING || run.state[ci] === S.BURNT;
    pip.className = 'cabin-pip' + (lost ? ' lost' : ' lit');
    pips.appendChild(pip);
  });
  $('hud-hint').textContent = run.phase === 'playing'
    ? `${run.burningCount} cell${run.burningCount === 1 ? '' : 's'} burning · ${run.hotCount} smoking (dark ground = about to catch) · ${run.forestLeft} forest standing — contain it in ${turnsLeft} turn${turnsLeft === 1 ? '' : 's'}.`
    : '';
  // Depth-system chips: locked at M1 (calm air, sealed tank).
  const wChip = $('chip-wind');
  const wind = windAt(run.board, run.turn + 1);
  if (run.board.windSchedule) {
    wChip.textContent = wind ? `WIND ${wind}` : 'WIND CALM';
    wChip.classList.remove('locked');
    wChip.setAttribute('aria-label', `Wind blowing ${wind || 'calm'}`);
  } else {
    wChip.textContent = '? WIND';
    wChip.classList.add('locked');
    wChip.setAttribute('aria-label', 'Wind (calm on this hillside — locked)');
  }
  const tChip = $('chip-water');
  if (run.board.waterEnabled) {
    tChip.textContent = `TANK ${run.water}/${run.board.tankCap}`;
    tChip.classList.remove('locked');
    tChip.setAttribute('aria-label', `Water tank ${run.water} of ${run.board.tankCap}`);
  } else {
    tChip.textContent = '? TANK';
    tChip.classList.add('locked');
    tChip.setAttribute('aria-label', 'Water tank (sealed on this hillside — locked)');
  }
}
function updateHudTimeOnly() {
  const run = state.run;
  if (!run || state.demo) return;
  const t = Math.floor(state.runTime);
  $('hud-time').textContent = `Time ${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

// ------------------------------------------------------------------ input
function wireUi() {
  $('btn-play').addEventListener('click', () => { playSfx('ui'); startHillsideById(nextUnclearedId()); });
  $('btn-hillsides').addEventListener('click', () => { playSfx('ui'); renderHillsideCards(); pushScreen('hillsides'); });
  $('btn-hillsides-back').addEventListener('click', () => { playSfx('ui'); popScreen(); });
  $('btn-howto').addEventListener('click', () => { playSfx('ui'); pushScreen('howto'); });
  $('btn-howto-close').addEventListener('click', () => { playSfx('ui'); popScreen(); });
  $('btn-settings').addEventListener('click', () => { playSfx('ui'); pushScreen('settings'); });
  $('btn-settings-close').addEventListener('click', () => { playSfx('ui'); popScreen(); });
  $('btn-next').addEventListener('click', () => { playSfx('ui'); startHillsideById(Math.min(HILLSIDES.length, state.hillsideId + 1)); });
  $('btn-replay').addEventListener('click', () => { playSfx('ui'); startHillsideById(state.hillsideId); });
  $('btn-menu-complete').addEventListener('click', () => { playSfx('ui'); quitToMenu(); });
  $('btn-retry').addEventListener('click', () => { playSfx('ui'); startHillsideById(state.hillsideId); });
  $('btn-menu-gameover').addEventListener('click', () => { playSfx('ui'); quitToMenu(); });
  $('btn-resume').addEventListener('click', () => { playSfx('ui'); resumeGame(); });
  $('btn-restart').addEventListener('click', () => { playSfx('ui'); resumeGame(); restartHillside(); });
  $('btn-quit').addEventListener('click', () => { playSfx('ui'); quitToMenu(); });
  $('btn-pause').addEventListener('click', () => { playSfx('ui'); pauseGame(); });
  $('tool-cut').addEventListener('click', () => { playSfx('ui'); setTool('cut'); });
  $('tool-douse').addEventListener('click', () => { playSfx('ui'); setTool('douse'); });
  const toggleMute = () => {
    settings.muted = !settings.muted;
    if (masterGain) masterGain.gain.value = settings.muted ? 0 : (settings.volume ?? 0.8);
    persistSave();
    applySettings();
  };
  $('btn-mute-menu').addEventListener('click', toggleMute);
  $('btn-mute-hud').addEventListener('click', toggleMute);
  $('btn-mute-pause').addEventListener('click', toggleMute);
  $('chip-wind').addEventListener('click', () => {
    playSfx('ui');
    const run = state.run;
    if (run && run.board.windSchedule) {
      showToast('Wind biases the spread downwind, and embers jump two cells on ember turns. Watch the compass.', 3400);
    } else {
      showToast('The air is calm on this hillside — wind and ember jumps arrive in later hillsides.', 2600);
    }
  });
  $('chip-water').addEventListener('click', () => {
    playSfx('ui');
    const run = state.run;
    if (run && run.board.waterEnabled) {
      showToast('Each douse costs 1 water. Refill by dousing a water or tanker cell.', 3200);
    } else {
      showToast('The tank is sealed on this hillside — douse freely for now. The water economy arrives in later hillsides.', 2600);
    }
  });
  document.querySelectorAll('.btn, .level-card, .chip, .icon-btn, .tool-btn').forEach((el) => {
    el.addEventListener('mouseenter', () => { if (audioCtx) tone(700, 0.05, 'sine', 0.04); });
  });
}

function wireSettings() {
  const vol = $('volume-range');
  const shake = $('shake-range');
  vol.value = String(Math.round((settings.volume ?? 0.8) * 100));
  $('volume-value').textContent = `${vol.value}%`;
  shake.value = String(settings.shake ?? 100);
  $('shake-value').textContent = `${shake.value}%`;
  $('music-toggle').checked = settings.music !== false;
  $('sfx-toggle').checked = settings.sfx !== false;
  $('reduce-flashing').checked = settings.flash === false;
  $('text-size-select').value = settings.textSize || 'normal';
  $('high-contrast-toggle').checked = !!settings.contrast;
  vol.addEventListener('input', () => {
    settings.volume = Number(vol.value) / 100;
    $('volume-value').textContent = `${vol.value}%`;
    if (masterGain && !settings.muted) masterGain.gain.value = settings.volume;
    persistSave();
  });
  shake.addEventListener('input', () => {
    settings.shake = Number(shake.value);
    $('shake-value').textContent = `${shake.value}%`;
    persistSave();
  });
  $('music-toggle').addEventListener('change', (e) => {
    settings.music = e.target.checked;
    musicOn = settings.music;
    persistSave();
    if (musicOn) startMusic(); else stopMusic();
  });
  $('sfx-toggle').addEventListener('change', (e) => { settings.sfx = e.target.checked; persistSave(); });
  $('reduce-flashing').addEventListener('change', (e) => { settings.flash = !e.target.checked; persistSave(); applySettings(); });
  $('text-size-select').addEventListener('change', (e) => { settings.textSize = e.target.value; persistSave(); applySettings(); });
  $('high-contrast-toggle').addEventListener('change', (e) => { settings.contrast = e.target.checked; persistSave(); applySettings(); });
}
function applySettings() {
  document.body.classList.toggle('text-large', settings.textSize === 'large');
  document.body.classList.toggle('text-xlarge', settings.textSize === 'xlarge');
  document.body.classList.toggle('high-contrast', !!settings.contrast);
  document.body.classList.toggle('reduce-flashing', settings.flash === false);
  const label = settings.muted ? 'Sound: Off' : 'Sound: On';
  for (const id of ['btn-mute-menu', 'btn-mute-hud', 'btn-mute-pause']) {
    const el = $(id);
    if (el) el.textContent = label;
  }
  if (settings.flash === false) { state.flashT = 0; $('hit-flash').style.opacity = '0'; }
}

function pickCell(e) {
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
  pointer.y = -(e.clientY / window.innerHeight) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  if (!boardGroup) return null;
  const hits = raycaster.intersectObjects(boardGroup.children, true);
  for (const hit of hits) {
    let obj = hit.object;
    while (obj && obj.userData.cellIndex === undefined) obj = obj.parent;
    if (obj && obj.userData.cellIndex !== undefined) {
      return cellXY(state.run.board, obj.userData.cellIndex);
    }
  }
  return null;
}

function wirePointer() {
  renderer.domElement.addEventListener('pointerdown', (e) => {
    if (state.phase !== 'playing' || state.demo || !state.run) return;
    const cell = pickCell(e);
    if (!cell) {
      // Click into the open slope: name it, never silence.
      doAct(state.tool, -1, -1);
      return;
    }
    doAct(state.tool, cell.x, cell.y);
  });
  renderer.domElement.addEventListener('pointermove', (e) => {
    if (state.phase !== 'playing' || state.demo || !state.run) { hoverCell = null; return; }
    hoverCell = pickCell(e);
  });
}

window.addEventListener('keydown', (e) => {
  const key = e.key;
  if (state.phase === 'playing') {
    const moves = {
      ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0],
      w: [0, -1], s: [0, 1], a: [-1, 0], d: [1, 0],
      W: [0, -1], S: [0, 1], A: [-1, 0], D: [1, 0],
    };
    if (moves[key] && state.run) {
      e.preventDefault();
      const board = state.run.board;
      state.cursor.x = clamp(state.cursor.x + moves[key][0], 0, board.cols - 1);
      state.cursor.y = clamp(state.cursor.y + moves[key][1], 0, board.rows - 1);
      return;
    }
    if (key === 'Enter' || key === ' ') {
      e.preventDefault();
      doAct(state.tool, state.cursor.x, state.cursor.y);
      return;
    }
    if (key === 'c' || key === 'C') { setTool('cut'); return; }
    if (key === 'x' || key === 'X') { setTool('douse'); return; }
    if (key === 'Tab') { e.preventDefault(); setTool(state.tool === 'cut' ? 'douse' : 'cut'); return; }
    if (key === 'r' || key === 'R') { restartHillside(); return; }
    if (key === 'p' || key === 'P') { pauseGame(); return; }
    if (key === 'Escape') { pauseGame(); return; }
  } else if (state.phase === 'pause') {
    if (key === 'Enter' || key === 'Escape' || key === 'p' || key === 'P') { resumeGame(); return; }
  } else {
    if (key === 'Escape' && state.screenStack.length > 1) { popScreen(); return; }
  }
  if (key === 'm' || key === 'M') {
    settings.muted = !settings.muted;
    if (masterGain) masterGain.gain.value = settings.muted ? 0 : (settings.volume ?? 0.8);
    persistSave();
    applySettings();
  }
});

// ------------------------------------------------------------------ hooks
function info() {
  const run = state.run;
  const W = window.innerWidth;
  const H = window.innerHeight;
  if (!run) return { phase: state.phase, turn: 0, layout: { W, H, portrait: H > W } };
  return {
    phase: run.phase,
    turn: run.turn,
    turnsLeft: run.board.budget - run.turn,
    budget: run.board.budget,
    parActions: run.board.parActions,
    burning: run.burningCount,
    hot: run.hotCount,
    cabinsStanding: run.cabinsStanding,
    cabinsTotal: run.board.cabins.length,
    forest: run.forestLeft,
    score: run.score,
    tool: state.tool,
    cursor: { ...state.cursor },
    wind: windAt(run.board, run.turn + 1),
    emberEvery: run.board.emberEvery,
    water: run.water,
    tankCap: run.board.tankCap,
    waterEnabled: run.board.waterEnabled,
    lastEvent: run.lastEvent,
    contained: run.phase === 'playing' ? isContained(run.board, run.state, run.timer, run.turn) : run.phase === 'won',
    layout: { W, H, portrait: H > W },
  };
}
function cellScreen(x, y) {
  if (!state.run || !camera) return { x: 0, y: 0 };
  const { wx, wz, wy } = cellToWorld(state.run.board, x, y);
  const v = new THREE.Vector3(wx, wy + 0.3, wz).project(camera);
  return { x: (v.x * 0.5 + 0.5) * window.innerWidth, y: (-v.y * 0.5 + 0.5) * window.innerHeight };
}

window.__ember = {
  version: VERSION,
  hillsides: () => HILLSIDES.map((b) => ({
    id: b.id, name: b.name, cabins: b.cabins.length,
    budget: b.budget, parActions: b.parActions,
    cols: b.cols, rows: b.rows,
    windSchedule: b.windSchedule, emberEvery: b.emberEvery,
    waterEnabled: b.waterEnabled, tankCap: b.tankCap,
  })),
  solution: (n) => {
    const board = hillsideById(n);
    if (!board) return null;
    // Solver-certified par path (tests re-verify with solve()).
    if (board.parPath) return { actions: board.parActions, path: board.parPath };
    const sol = solve(board);
    if (!sol) return null;
    return { actions: sol.actions, path: sol.path };
  },
  get state() {
    return {
      phase: state.phase, hillsideId: state.hillsideId, run: state.run,
      demo: state.demo, demoHillside: state.demoHillside,
      screenStack: [...state.screenStack],
    };
  },
  get save() { return save; },
  info,
  startHillside: (n) => startHillsideById(n),
  act: (tool, x, y) => doAct(tool, x, y),
  setTool: (t) => setTool(t),
  restart: () => restartHillside(),
  cellScreen,
  autopilot: (on) => {
    state.autopilot = !!on;
    if (on && state.run) {
      state.autoPath = state.run.turn === 0 && state.run.board.parPath
        ? state.run.board.parPath
        : (() => { const sol = solve(state.run.board); return sol ? sol.path : []; })();
      state.autoIndex = 0;
      state.autoTimer = 0.2;
    }
  },
  pause: () => pauseGame(),
  resume: () => resumeGame(),
  quitToMenu: () => quitToMenu(),
  feel: feelInfo,
  audio: audioInfo,
  setShake: (v) => { settings.shake = Math.round(v * 100); persistSave(); applySettings(); },
  setFlash: (on) => { settings.flash = !!on; persistSave(); applySettings(); },
  setMusic: (on) => { settings.music = !!on; musicOn = !!on; persistSave(); if (on) startMusic(); else stopMusic(); },
  setTextSize: (v) => { settings.textSize = v; persistSave(); applySettings(); },
  setContrast: (on) => { settings.contrast = !!on; persistSave(); applySettings(); },
};

// ------------------------------------------------------------------ loop
let lastNow = performance.now();
let lowTurnsTick = 0;
function loop(now) {
  requestAnimationFrame(loop);
  const rawDt = Math.min(0.1, (now - lastNow) / 1000);
  lastNow = now;
  fpsSamples.push(1 / Math.max(rawDt, 0.0001));
  if (fpsSamples.length > 60) fpsSamples.shift();
  // M5 adaptive quality: bloom is a luxury. If the frame rate stays
  // low (software rendering, weak GPU), drop the composer and cap
  // the pixel ratio so the game stays playable instead of pretty-
  // but-stuck. One-way per session; the plain renderer carries on.
  if (composer && fpsSamples.length >= 60) {
    const avgFps = fpsSamples.reduce((a, b) => a + b, 0) / fpsSamples.length;
    if (avgFps < 20) {
      composer = null;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.25));
      renderer.setSize(window.innerWidth, window.innerHeight);
    }
  }
  if (state.hitStopUntil && now > state.hitStopUntil) {
    state.timeScale = 1;
    state.hitStopUntil = 0;
  }
  const dt = rawDt * state.timeScale;

  state.trauma = Math.max(0, state.trauma - rawDt * 1.8);
  if (state.flashT > 0) {
    state.flashT = Math.max(0, state.flashT - rawDt * 2.2);
    $('hit-flash').style.opacity = String(state.flashT);
  }
  if (state.toastUntil && now > state.toastUntil) {
    $('hud-toast').classList.add('hidden');
    state.toastUntil = 0;
  }
  const perf = $('perf-readout');
  if (perf && fpsSamples.length) {
    const avg = fpsSamples.reduce((a, b) => a + b, 0) / fpsSamples.length;
    perf.textContent = `Performance: ${Math.round(avg)} fps`;
  }

  if (state.phase === 'playing' && !state.demo) {
    state.runTime += dt;
    if (state.run) state.run.time = state.runTime;
    updateHudTimeOnly();
    const cursorEl = $('hud-cursor');
    if (cursorEl) cursorEl.textContent = cursorReadoutText();
  }

  // Demo crew: solver-route replay behind the menu.
  if (state.demo && state.run) {
    state.demoTimer += dt;
    if (state.demoTimer > 0.7) {
      state.demoTimer = 0;
      if (state.demoIndex < state.demoPath.length && state.run.phase === 'playing') {
        const mv = state.demoPath[state.demoIndex++];
        simAct(state.run, mv.tool, mv.x, mv.y);
        state.peakBurning = Math.max(state.peakBurning, state.run.burningCount);
        syncCellVisuals();
        if (state.run.lastEvent && state.run.lastEvent.ignited.length) {
          const c = state.run.lastEvent.ignited[0];
          const { wx, wz, wy } = cellToWorld(state.run.board, c.x, c.y);
          spawnEmbers(wx, wy, wz, 10);
        }
      } else {
        const next = (state.demoHillside % HILLSIDES.length) + 1;
        startDemoHillside(next);
      }
    }
  }

  // Autopilot: par route through public acts (playtest hook).
  if (state.autopilot && state.phase === 'playing' && !state.demo && state.run) {
    state.autoTimer += dt;
    if (state.autoTimer > 0.32) {
      state.autoTimer = 0;
      if (state.autoIndex < state.autoPath.length && state.run.phase === 'playing') {
        const mv = state.autoPath[state.autoIndex++];
        doAct(mv.tool, mv.x, mv.y);
      } else {
        state.autopilot = false;
      }
    }
  }

  // Flames flicker; smoke rises from burning cells.
  if (state.run) {
    for (const cv of cellViews) {
      if (cv.flames.visible) {
        const f = 1 + Math.sin(now * 0.02 + cv.phase * 2.1) * 0.16 + Math.sin(now * 0.047 + cv.phase) * 0.09;
        cv.flameOuter.scale.set(f, 1 + (f - 1) * 1.5, f);
        cv.flameInner.scale.set(2 - f, 1 + (f - 1) * 1.2, 2 - f);
      }
    }
    if (smokePool && dt > 0) {
      const burningCells = [];
      for (let i = 0; i < state.run.state.length; i++) {
        if (state.run.state[i] === S.BURNING) burningCells.push(i);
      }
      const emit = Math.min(burningCells.length * 2, 10);
      for (let k = 0; k < emit; k++) {
        const ci = burningCells[Math.floor(Math.random() * burningCells.length)];
        if (ci === undefined) break;
        const cv = cellViews[ci];
        const p = smokePool.parts[smokePool.cursor];
        smokePool.cursor = (smokePool.cursor + 1) % smokePool.parts.length;
        p.x = cv.group.position.x + (Math.random() - 0.5) * 0.3;
        p.y = cv.group.position.y + 0.9;
        p.z = cv.group.position.z + (Math.random() - 0.5) * 0.3;
        const drift = windDrift();
        p.vx = drift.vx + (Math.random() - 0.5) * 0.1;
        p.vy = 0.55 + Math.random() * 0.4;
        p.vz = drift.vz + (Math.random() - 0.5) * 0.08;
        p.life = 1.6 + Math.random() * 1.4;
      }
    }
    if (fireLight && fireLight.intensity > 0) {
      fireLight.intensity = 14 * (1 + Math.sin(now * 0.03) * 0.15 + Math.sin(now * 0.11) * 0.08);
    }
    // Cursor + hover rings follow their cells.
    if (cursorRing && !state.demo) {
      const { wx, wz, wy } = cellToWorld(state.run.board, state.cursor.x, state.cursor.y);
      cursorRing.position.set(wx, wy + 0.04, wz);
      cursorRing.visible = state.phase === 'playing';
      if (cursorBeam) {
        cursorBeam.position.set(wx, wy + 1.0, wz);
        cursorBeam.visible = state.phase === 'playing';
        cursorBeam.material.opacity = 0.28 + Math.sin(now * 0.006) * 0.1;
      }
    } else if (cursorRing) {
      cursorRing.visible = false;
      if (cursorBeam) cursorBeam.visible = false;
    }
    // Denial X fades out.
    if (denialMarker && denialMarker.visible) {
      denialMarkerT -= rawDt;
      denialMarker.children.forEach((bar) => { bar.material.opacity = clamp(denialMarkerT / 0.7, 0, 1) * 0.95; });
      if (denialMarkerT <= 0) denialMarker.visible = false;
    }
    // Scorched cells wisp thin smoke so "smoking" reads in motion too.
    if (smokePool && dt > 0) {
      const hotCells = [];
      for (let i = 0; i < state.run.state.length; i++) {
        if (state.run.state[i] === S.FUEL && state.run.timer[i] > 0) hotCells.push(i);
      }
      const wisps = Math.min(hotCells.length, 4);
      for (let k = 0; k < wisps; k++) {
        if (Math.random() > 0.35) continue;
        const ci = hotCells[Math.floor(Math.random() * hotCells.length)];
        const cv = cellViews[ci];
        const p = smokePool.parts[smokePool.cursor];
        smokePool.cursor = (smokePool.cursor + 1) % smokePool.parts.length;
        p.x = cv.group.position.x + (Math.random() - 0.5) * 0.25;
        p.y = cv.group.position.y + 0.55;
        p.z = cv.group.position.z + (Math.random() - 0.5) * 0.25;
        const wispDrift = windDrift();
        p.vx = wispDrift.vx * 0.6; p.vy = 0.35 + Math.random() * 0.2; p.vz = wispDrift.vz * 0.6;
        p.life = 0.9 + Math.random() * 0.6;
      }
    }
    if (hoverRing) {
      if (hoverCell && !state.demo && state.phase === 'playing') {
        const { wx, wz, wy } = cellToWorld(state.run.board, hoverCell.x, hoverCell.y);
        hoverRing.position.set(wx, wy + 0.045, wz);
        hoverRing.visible = true;
      } else {
        hoverRing.visible = false;
      }
    }
  }

  // Lookout flag wave + vane: points with the wind when a schedule
  // is live (M4), slow idle sway in calm air.
  if (lookout) {
    state.flagPhase += rawDt * 1.4;
    lookout.flag.rotation.y = Math.sin(state.flagPhase) * 0.3;
    lookout.flag.rotation.x = Math.sin(state.flagPhase * 0.7 + 1.2) * 0.08;
    const windNow = state.run ? windAt(state.run.board, state.run.turn + 1) : null;
    if (windNow) {
      const target = { N: Math.PI, E: Math.PI / 2, S: 0, W: -Math.PI / 2 }[windNow] + Math.sin(now * 0.004) * 0.08;
      state.vaneAngle += (target - state.vaneAngle) * Math.min(1, rawDt * 4);
    } else {
      state.vaneAngle = Math.sin(now * 0.0004) * 0.4;
    }
    lookout.vane.rotation.y = state.vaneAngle;
  }
  if (state.containedFlare > 0) {
    state.containedFlare = Math.max(0, state.containedFlare - rawDt * 0.8);
    syncCellVisuals();
  }

  // Low-turns heartbeat.
  if (state.run && !state.demo && state.run.phase === 'playing' && (state.run.board.budget - state.run.turn) <= 3) {
    lowTurnsTick += dt;
    if (lowTurnsTick > 1.1) {
      lowTurnsTick = 0;
      playSfx('lowturns');
    }
  }

  // Smoke + ember pools.
  if (smokePool) {
    const pos = smokePool.points.geometry.attributes.position;
    smokePool.parts.forEach((p, i) => {
      if (p.life > 0) {
        p.life -= dt;
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        if (p.life <= 0) p.y = -99;
      }
      pos.setXYZ(i, p.x, p.y, p.z);
    });
    pos.needsUpdate = true;
  }
  if (emberPool) {
    const pos = emberPool.points.geometry.attributes.position;
    emberPool.parts.forEach((p, i) => {
      if (p.life > 0) {
        p.life -= dt;
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        p.vy += dt * 0.3;
        if (p.life <= 0) p.y = -99;
      }
      pos.setXYZ(i, p.x, p.y, p.z);
    });
    pos.needsUpdate = true;
  }
  if (waterPool) {
    const pos = waterPool.points.geometry.attributes.position;
    waterPool.parts.forEach((p, i) => {
      if (p.life > 0) {
        p.life -= dt;
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        p.vy -= dt * 1.6; // spray arcs down onto the cell
        if (p.life <= 0) p.y = -99;
      }
      pos.setXYZ(i, p.x, p.y, p.z);
    });
    pos.needsUpdate = true;
  }

  // Camera + trauma shake (visual only).
  if (camera) {
    const shake = state.trauma * state.trauma;
    const sx = (Math.random() - 0.5) * shake * 0.5;
    const sy = (Math.random() - 0.5) * shake * 0.4;
    camera.position.set(camBase.x + sx, camBase.y + sy, camBase.z);
    camera.lookAt(camTarget);
  }

  if (composer) composer.render();
  else if (renderer && scene && camera) renderer.render(scene, camera);
}

// ------------------------------------------------------------------ boot
initThree();
wireUi();
wireSettings();
applySettings();
setTool('cut');
if (webglOk && renderer) wirePointer();
renderHillsideCards();
updateMenuLines();
if (urlHillside >= 1 && urlHillside <= HILLSIDES.length) {
  startHillsideById(urlHillside);
} else {
  startDemo();
}
requestAnimationFrame(loop);
