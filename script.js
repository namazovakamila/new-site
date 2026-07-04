/**
 * ═══════════════════════════════════════════════════════════
 *  NEOHAND — Futuristic Hand-Tracking HUD
 *  script.js — Main application logic
 *
 *  Architecture:
 *    1. Loader & camera bootstrap
 *    2. MediaPipe Hands integration
 *    3. Gesture detection engine
 *    4. Trail / neon drawing system
 *    5. Virtual shapes & grab physics
 *    6. Radar mini-map
 *    7. HUD state updater
 *    8. Audio feedback
 *    9. Keyboard shortcuts
 * ═══════════════════════════════════════════════════════════
 */

'use strict';

/* ════════════════════════════════════════
   §1  DOM REFERENCES
════════════════════════════════════════ */
const video       = document.getElementById('video');
const canvas      = document.getElementById('canvas');
const ctx         = canvas.getContext('2d');
const radarCanvas = document.getElementById('radarCanvas');
const radarCtx    = radarCanvas.getContext('2d');

const loaderEl     = document.getElementById('loader');
const loaderBar    = document.getElementById('loaderBar');
const loaderStatus = document.getElementById('loaderStatus');
const appEl        = document.getElementById('app');

const fpsValue    = document.getElementById('fpsValue');
const handsValue  = document.getElementById('handsValue');
const camValue    = document.getElementById('camValue');
const gestureValue= document.getElementById('gestureValue');
const modeValue   = document.getElementById('modeValue');
const grabValue   = document.getElementById('grabValue');
const fpsPill     = document.getElementById('fpsPill');
const handsPill   = document.getElementById('handsPill');
const camPill     = document.getElementById('camPill');
const shapeItems  = document.getElementById('shapeItems');
const toastCont   = document.getElementById('toast-container');

const legItems = {
  open:  document.getElementById('leg-open'),
  fist:  document.getElementById('leg-fist'),
  point: document.getElementById('leg-point'),
  pinch: document.getElementById('leg-pinch'),
};

/* ════════════════════════════════════════
   §2  CONSTANTS & CONFIGURATION
════════════════════════════════════════ */
const CONFIG = {
  trail: {
    maxPoints:     80,      // max trail points per hand
    fadeDelay:     500,     // ms before trail fades (no movement)
    fadeDuration:  600,     // ms to fully fade
    minDist:       3,       // px — minimum movement to add point
    smoothAlpha:   0.35,    // EMA smoothing (lower = smoother)
  },
  neon: {
    colors: ['#00f5ff', '#bf00ff', '#ff007f', '#39ff14', '#ffb800'],
    colorIndex: 0,
    lineWidth: 3,
    glowBlur:  18,
    glowLayers: 3,          // multi-pass glow
  },
  pinch: {
    threshold: 0.07,        // normalized distance for pinch detection
    releaseThreshold: 0.10,
  },
  shapes: {
    snapDistance: 60,       // px — how close finger must be to grab
  },
};

/* ════════════════════════════════════════
   §3  APPLICATION STATE
════════════════════════════════════════ */
const STATE = {
  cameraReady:  false,
  handsCount:   0,
  fps:          0,
  gesture:      'none',     // 'open' | 'fist' | 'point' | 'pinch' | 'none'
  mode:         'draw',     // 'draw' | 'grab' | 'idle'
  grabbedShape: null,
  colorIndex:   0,
};

// FPS tracking
let lastFrameTime = performance.now();
let frameCount = 0;
let fpsDisplay = 0;

/* ════════════════════════════════════════
   §4  TRAIL SYSTEM
   Each hand has its own trail: an array of {x, y, t} points.
   When the finger stops moving, the trail fades.
════════════════════════════════════════ */
class Trail {
  constructor(color) {
    this.points     = [];   // [{x, y, t}]
    this.color      = color;
    this.smoothX    = null;
    this.smoothY    = null;
    this.lastMoveT  = 0;
    this.opacity    = 0;
    this.fading     = false;
  }

  /** Add a raw (mirrored screen) point with EMA smoothing */
  addPoint(rawX, rawY) {
    // EMA smoothing
    if (this.smoothX === null) {
      this.smoothX = rawX; this.smoothY = rawY;
    } else {
      this.smoothX += CONFIG.trail.smoothAlpha * (rawX - this.smoothX);
      this.smoothY += CONFIG.trail.smoothAlpha * (rawY - this.smoothY);
    }

    const now = performance.now();
    const last = this.points[this.points.length - 1];
    const dx = last ? this.smoothX - last.x : Infinity;
    const dy = last ? this.smoothY - last.y : Infinity;

    if (Math.hypot(dx, dy) > CONFIG.trail.minDist) {
      this.points.push({ x: this.smoothX, y: this.smoothY, t: now });
      this.lastMoveT = now;
      this.fading    = false;
      this.opacity   = 1;
    }

    // Trim to max length
    while (this.points.length > CONFIG.trail.maxPoints) this.points.shift();
  }

  /** Update fading state; call each frame */
  update() {
    const now  = performance.now();
    const idle = now - this.lastMoveT;

    if (idle > CONFIG.trail.fadeDelay) {
      this.fading = true;
      const progress = Math.min(1, (idle - CONFIG.trail.fadeDelay) / CONFIG.trail.fadeDuration);
      this.opacity = 1 - progress;
      if (this.opacity <= 0) {
        this.points = [];
        this.opacity = 0;
        this.fading  = false;
      }
    }
  }

  /** Draw the glowing neon trail on ctx */
  draw(ctx) {
    if (this.points.length < 2 || this.opacity <= 0) return;

    const color = this.color;

    // Multi-pass glow: draw from most blurred to sharpest
    for (let pass = CONFIG.neon.glowLayers; pass >= 0; pass--) {
      ctx.save();
      ctx.globalAlpha = this.opacity * (pass === 0 ? 0.9 : 0.15 / pass);
      ctx.strokeStyle = color;
      ctx.lineWidth   = CONFIG.neon.lineWidth + pass * 6;
      ctx.lineCap     = 'round';
      ctx.lineJoin    = 'round';
      ctx.shadowColor = color;
      ctx.shadowBlur  = CONFIG.neon.glowBlur * (pass + 1);
      ctx.filter      = `blur(${pass * 1.5}px)`;

      ctx.beginPath();
      ctx.moveTo(this.points[0].x, this.points[0].y);

      for (let i = 1; i < this.points.length - 1; i++) {
        const mx = (this.points[i].x + this.points[i + 1].x) / 2;
        const my = (this.points[i].y + this.points[i + 1].y) / 2;
        ctx.quadraticCurveTo(this.points[i].x, this.points[i].y, mx, my);
      }

      const lp = this.points[this.points.length - 1];
      ctx.lineTo(lp.x, lp.y);
      ctx.stroke();
      ctx.restore();
    }

    // Bright tip dot
    const tip = this.points[this.points.length - 1];
    ctx.save();
    ctx.globalAlpha = this.opacity;
    ctx.fillStyle   = '#ffffff';
    ctx.shadowColor = color;
    ctx.shadowBlur  = 20;
    ctx.beginPath();
    ctx.arc(tip.x, tip.y, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  clear() {
    this.points  = [];
    this.smoothX = null; this.smoothY = null;
    this.opacity = 0;
  }
}

// Per-hand trails (keyed by hand index 0 or 1)
const trails = [
  new Trail(CONFIG.neon.colors[0]),
  new Trail(CONFIG.neon.colors[1]),
];

/* ════════════════════════════════════════
   §5  VIRTUAL SHAPES
   Geometric objects the user can grab and drag with pinch gesture.
════════════════════════════════════════ */
const SHAPE_DEFS = [
  { id: 'cube',    label: 'Куб',         color: '#00f5ff', type: 'rect',    size: 60  },
  { id: 'circle',  label: 'Орбита',      color: '#bf00ff', type: 'circle',  size: 40  },
  { id: 'hex',     label: 'Гексагон',    color: '#39ff14', type: 'polygon', size: 44, sides: 6 },
  { id: 'triangle',label: 'Пирамида',    color: '#ffb800', type: 'polygon', size: 48, sides: 3 },
  { id: 'diamond', label: 'Кристалл',    color: '#ff007f', type: 'polygon', size: 46, sides: 4 },
];

class Shape {
  constructor(def, x, y) {
    this.id       = def.id;
    this.label    = def.label;
    this.color    = def.color;
    this.type     = def.type;
    this.size     = def.size;
    this.sides    = def.sides || 4;
    this.x        = x; this.y = y;
    this.targetX  = x; this.targetY = y;
    this.rotation = 0;
    this.grabbed  = false;
    this.scale    = 1;
    this.targetScale = 1;
    // Pulse phase
    this.phase    = Math.random() * Math.PI * 2;
    // Velocity for momentum
    this.vx = 0; this.vy = 0;
  }

  /** Smoothly move toward target (set during grab) */
  update(dt) {
    const lerp = Math.min(1, 18 * dt);
    this.x += (this.targetX - this.x) * lerp;
    this.y += (this.targetY - this.y) * lerp;
    this.scale += (this.targetScale - this.scale) * lerp;
    this.rotation += this.grabbed ? 0.5 * dt : 0.8 * dt;
    this.phase += 2 * dt;
  }

  draw(ctx) {
    const pulse = 1 + 0.04 * Math.sin(this.phase);
    const s     = this.size * this.scale * pulse;
    const glow  = this.grabbed ? 40 : 18;

    ctx.save();
    ctx.translate(this.x, this.y);
    ctx.rotate(this.rotation);
    ctx.globalAlpha = 0.92;
    ctx.strokeStyle = this.color;
    ctx.lineWidth   = this.grabbed ? 2.5 : 1.5;
    ctx.shadowColor = this.color;
    ctx.shadowBlur  = glow;
    ctx.fillStyle   = `${this.color}18`;

    // Draw shape
    if (this.type === 'rect') {
      this._drawRect(ctx, s);
    } else if (this.type === 'circle') {
      this._drawCircle(ctx, s);
    } else {
      this._drawPolygon(ctx, s, this.sides);
    }

    // Label
    ctx.rotate(-this.rotation);
    ctx.globalAlpha  = 0.7;
    ctx.fillStyle    = this.color;
    ctx.font         = `bold 9px "Share Tech Mono", monospace`;
    ctx.textAlign    = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowBlur   = 6;
    ctx.fillText(this.label.toUpperCase(), 0, s + 14);

    ctx.restore();
  }

  _drawRect(ctx, s) {
    const h = s * 0.6;
    // Front face
    ctx.strokeRect(-s / 2, -h / 2, s, h);
    ctx.fillRect(-s / 2, -h / 2, s, h);
    // Isometric top
    ctx.beginPath();
    ctx.moveTo(-s / 2, -h / 2);
    ctx.lineTo(-s / 2 + 14, -h / 2 - 10);
    ctx.lineTo(s / 2 + 14, -h / 2 - 10);
    ctx.lineTo(s / 2, -h / 2);
    ctx.closePath(); ctx.stroke(); ctx.fill();
    // Isometric right
    ctx.beginPath();
    ctx.moveTo(s / 2, -h / 2);
    ctx.lineTo(s / 2 + 14, -h / 2 - 10);
    ctx.lineTo(s / 2 + 14, h / 2 - 10);
    ctx.lineTo(s / 2, h / 2);
    ctx.closePath(); ctx.stroke(); ctx.fill();
  }

  _drawCircle(ctx, s) {
    ctx.beginPath();
    ctx.arc(0, 0, s, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
    // Inner ring
    ctx.globalAlpha *= 0.4;
    ctx.beginPath(); ctx.arc(0, 0, s * 0.6, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(0, 0, s * 0.3, 0, Math.PI * 2); ctx.stroke();
  }

  _drawPolygon(ctx, s, sides) {
    ctx.beginPath();
    for (let i = 0; i < sides; i++) {
      const angle = (i / sides) * Math.PI * 2 - Math.PI / 2;
      const x = s * Math.cos(angle);
      const y = s * Math.sin(angle);
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.closePath(); ctx.fill(); ctx.stroke();
  }
}

/* Spawn shapes in center area */
function spawnShapes() {
  const W = window.innerWidth, H = window.innerHeight;
  const cx = W / 2, cy = H / 2;

  shapes.length = 0;
  SHAPE_DEFS.forEach((def, i) => {
    const angle = (i / SHAPE_DEFS.length) * Math.PI * 2;
    const r = Math.min(W, H) * 0.22;
    const x = cx + r * Math.cos(angle);
    const y = cy + r * Math.sin(angle);
    shapes.push(new Shape(def, x, y));
  });

  renderShapeList();
}

const shapes = [];

function renderShapeList() {
  shapeItems.innerHTML = '';
  shapes.forEach(s => {
    const div = document.createElement('div');
    div.className = 'shape-item';
    div.id = `shape-${s.id}`;
    div.innerHTML = `
      <span class="shape-dot" style="background:${s.color};box-shadow:0 0 6px ${s.color}"></span>
      <span>${s.label}</span>`;
    shapeItems.appendChild(div);
  });
}

/* ════════════════════════════════════════
   §6  GESTURE DETECTION
   Uses MediaPipe landmark indices:
     4 = thumb tip, 8 = index tip, 12 = middle tip, etc.
════════════════════════════════════════ */
const LM = {
  WRIST: 0,
  THUMB_TIP: 4,
  INDEX_MCP: 5, INDEX_PIP: 6, INDEX_TIP: 8,
  MIDDLE_MCP: 9, MIDDLE_TIP: 12,
  RING_TIP: 16, PINKY_TIP: 20,
};

/** Euclidean distance between two landmarks (normalized coords) */
function lmDist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** Is the given finger extended? Compare tip to MCP y (normalized) */
function isFingerUp(lm, tipIdx, mcpIdx) {
  return lm[tipIdx].y < lm[mcpIdx].y - 0.02;
}

/**
 * Detect gesture for one hand's landmarks.
 * Returns: 'pinch' | 'fist' | 'open' | 'point' | 'none'
 */
function detectGesture(lm) {
  const pinchDist = lmDist(lm[LM.THUMB_TIP], lm[LM.INDEX_TIP]);
  const isPinch   = pinchDist < CONFIG.pinch.threshold;

  if (isPinch) return 'pinch';

  const indexUp  = isFingerUp(lm, LM.INDEX_TIP, LM.INDEX_MCP);
  const middleUp = isFingerUp(lm, LM.MIDDLE_TIP, LM.MIDDLE_MCP);
  const ringUp   = lm[LM.RING_TIP].y  < lm[9].y + 0.02;
  const pinkyUp  = lm[LM.PINKY_TIP].y < lm[13].y + 0.02;

  const allUp = indexUp && middleUp && ringUp && pinkyUp;
  const noneUp = !indexUp && !middleUp && !ringUp && !pinkyUp;

  if (allUp)    return 'open';
  if (noneUp)   return 'fist';
  if (indexUp && !middleUp) return 'point';

  return 'none';
}

/* ════════════════════════════════════════
   §7  AUDIO SYSTEM
   Web Audio API — synth grab/release sounds
════════════════════════════════════════ */
let audioCtx = null;

function ensureAudio() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
}

function playGrabSound() {
  ensureAudio();
  const osc  = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.connect(gain); gain.connect(audioCtx.destination);
  osc.type = 'sine';
  osc.frequency.setValueAtTime(440, audioCtx.currentTime);
  osc.frequency.exponentialRampToValueAtTime(880, audioCtx.currentTime + 0.12);
  gain.gain.setValueAtTime(0.18, audioCtx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.25);
  osc.start(); osc.stop(audioCtx.currentTime + 0.25);
}

function playReleaseSound() {
  ensureAudio();
  const osc  = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.connect(gain); gain.connect(audioCtx.destination);
  osc.type = 'sine';
  osc.frequency.setValueAtTime(660, audioCtx.currentTime);
  osc.frequency.exponentialRampToValueAtTime(220, audioCtx.currentTime + 0.18);
  gain.gain.setValueAtTime(0.12, audioCtx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.3);
  osc.start(); osc.stop(audioCtx.currentTime + 0.3);
}

/* ════════════════════════════════════════
   §8  TOAST NOTIFICATIONS
════════════════════════════════════════ */
function showToast(msg) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  toastCont.appendChild(el);
  setTimeout(() => el.remove(), 2400);
}

/* ════════════════════════════════════════
   §9  RADAR MINI-MAP
════════════════════════════════════════ */
function drawRadar(handPoints) {
  const W = radarCanvas.width, H = radarCanvas.height;
  radarCtx.clearRect(0, 0, W, H);

  // Grid rings
  radarCtx.strokeStyle = 'rgba(0,245,255,0.2)';
  radarCtx.lineWidth = 0.5;
  for (let r = 1; r <= 3; r++) {
    radarCtx.beginPath();
    radarCtx.arc(W / 2, H / 2, (r / 3) * W * 0.45, 0, Math.PI * 2);
    radarCtx.stroke();
  }
  radarCtx.beginPath();
  radarCtx.moveTo(W / 2, 4); radarCtx.lineTo(W / 2, H - 4);
  radarCtx.moveTo(4, H / 2); radarCtx.lineTo(W - 4, H / 2);
  radarCtx.stroke();

  // Sweep
  const sweep = (performance.now() / 1000) % (Math.PI * 2);
  const grad  = radarCtx.createConicalGradient
    ? null : null; // fallback: skip conic
  radarCtx.save();
  radarCtx.translate(W / 2, H / 2);
  radarCtx.rotate(sweep);
  const g = radarCtx.createLinearGradient(0, 0, W / 2, 0);
  g.addColorStop(0, 'rgba(0,245,255,0.5)');
  g.addColorStop(1, 'rgba(0,245,255,0)');
  radarCtx.fillStyle = g;
  radarCtx.beginPath();
  radarCtx.moveTo(0, 0);
  radarCtx.arc(0, 0, W / 2, 0, Math.PI / 3);
  radarCtx.closePath();
  radarCtx.fill();
  radarCtx.restore();

  // Hand blips
  handPoints.forEach((pt, i) => {
    const bx = (1 - pt.x) * W; // mirrored
    const by = pt.y * H;
    radarCtx.save();
    radarCtx.fillStyle   = i === 0 ? '#00f5ff' : '#bf00ff';
    radarCtx.shadowColor = radarCtx.fillStyle;
    radarCtx.shadowBlur  = 8;
    radarCtx.beginPath();
    radarCtx.arc(bx, by, 4, 0, Math.PI * 2);
    radarCtx.fill();
    radarCtx.restore();
  });
}

/* ════════════════════════════════════════
   §10  CANVAS RESIZE
════════════════════════════════════════ */
function resizeCanvas() {
  canvas.width  = window.innerWidth;
  canvas.height = window.innerHeight;
}
window.addEventListener('resize', () => { resizeCanvas(); spawnShapes(); });
resizeCanvas();

/* ════════════════════════════════════════
   §11  COORDINATE HELPER
   MediaPipe gives normalized [0,1] coords.
   We mirror X (because video is mirrored).
════════════════════════════════════════ */
function toScreen(lm) {
  return {
    x: (1 - lm.x) * canvas.width,
    y: lm.y * canvas.height,
  };
}

/* ════════════════════════════════════════
   §12  MAIN MEDIAPIPE RESULT HANDLER
════════════════════════════════════════ */
let lastResults = null;
let lastDt      = 1 / 60;
let lastHandPos = [];           // wrist positions for radar

function onResults(results) {
  const now = performance.now();
  lastDt = (now - lastFrameTime) / 1000;
  lastFrameTime = now;
  frameCount++;

  // FPS averaging every 30 frames
  if (frameCount % 30 === 0) {
    fpsDisplay = Math.round(1 / lastDt);
  }

  lastResults   = results;
  const handsLm = results.multiHandLandmarks || [];
  STATE.handsCount = handsLm.length;

  // Build wrist positions for radar
  lastHandPos = handsLm.map(lm => lm[LM.WRIST]);

  // Clear canvas
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Process each hand
  handsLm.forEach((lm, i) => {
    processHand(lm, i);
  });

  // Clear unused trails
  for (let i = handsLm.length; i < trails.length; i++) {
    trails[i].update();
    trails[i].draw(ctx);
  }

  // Draw shapes
  drawShapes(lastDt, handsLm);

  // Draw trails (on top of shapes but below landmark dots)
  trails.forEach(t => t.draw(ctx));

  // Draw radar
  drawRadar(lastHandPos);

  // Update HUD
  updateHUD();
}

/** Process one detected hand */
function processHand(lm, handIndex) {
  const trail   = trails[handIndex];
  const color   = CONFIG.neon.colors[(STATE.colorIndex + handIndex) % CONFIG.neon.colors.length];
  trail.color   = color;

  const gesture = detectGesture(lm);
  if (handIndex === 0) STATE.gesture = gesture;

  // Update legend highlight
  updateLegend(gesture);

  const indexTip = toScreen(lm[LM.INDEX_TIP]);
  const thumbTip = toScreen(lm[LM.THUMB_TIP]);

  // Determine mode by gesture
  switch (gesture) {
    case 'point':
      STATE.mode = 'draw';
      trail.addPoint(indexTip.x, indexTip.y);
      break;
    case 'pinch':
      STATE.mode = 'grab';
      const pinchMid = {
        x: (indexTip.x + thumbTip.x) / 2,
        y: (indexTip.y + thumbTip.y) / 2,
      };
      handlePinch(pinchMid, handIndex);
      trail.addPoint(pinchMid.x, pinchMid.y);
      break;
    case 'fist':
      STATE.mode = 'idle';
      releaseShape(handIndex);
      // Fist: clear drawing trail
      trail.clear();
      break;
    case 'open':
      STATE.mode = 'idle';
      releaseShape(handIndex);
      break;
    default:
      STATE.mode = 'idle';
      releaseShape(handIndex);
  }

  trail.update();

  // Draw minimal landmark skeleton
  drawLandmarks(ctx, lm, color, gesture);
}

/* ════════════════════════════════════════
   §13  SKELETON DRAWING
   Draws only fingertip dots + index line for clarity.
════════════════════════════════════════ */
function drawLandmarks(ctx, lm, color, gesture) {
  const tips = [LM.THUMB_TIP, LM.INDEX_TIP, LM.MIDDLE_TIP, LM.RING_TIP, LM.PINKY_TIP];

  tips.forEach(idx => {
    const pt = toScreen(lm[idx]);
    ctx.save();
    ctx.fillStyle   = color;
    ctx.shadowColor = color;
    ctx.shadowBlur  = 12;
    ctx.globalAlpha = 0.75;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, idx === LM.INDEX_TIP ? 5 : 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  });

  // Pinch indicator: line between thumb & index
  if (gesture === 'pinch') {
    const t = toScreen(lm[LM.THUMB_TIP]);
    const i = toScreen(lm[LM.INDEX_TIP]);
    ctx.save();
    ctx.strokeStyle = '#ff007f';
    ctx.lineWidth   = 2;
    ctx.shadowColor = '#ff007f';
    ctx.shadowBlur  = 20;
    ctx.globalAlpha = 0.8;
    ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(t.x, t.y); ctx.lineTo(i.x, i.y); ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }
}

/* ════════════════════════════════════════
   §14  PINCH / GRAB LOGIC
════════════════════════════════════════ */
// Map hand index → grabbed shape id
const grabMap = {};

function handlePinch(mid, handIndex) {
  if (grabMap[handIndex]) {
    // Already grabbed — move the shape
    const shape = shapes.find(s => s.id === grabMap[handIndex]);
    if (shape) {
      shape.targetX = mid.x;
      shape.targetY = mid.y;
    }
    return;
  }

  // Try to grab nearest shape
  let nearest = null, minDist = CONFIG.shapes.snapDistance;
  shapes.forEach(s => {
    if (s.grabbed) return; // already grabbed by other hand
    const d = Math.hypot(s.x - mid.x, s.y - mid.y);
    if (d < minDist) { minDist = d; nearest = s; }
  });

  if (nearest) {
    nearest.grabbed      = true;
    nearest.targetScale  = 1.25;
    grabMap[handIndex]   = nearest.id;
    STATE.grabbedShape   = nearest.label;
    showToast(`⟨ ${nearest.label.toUpperCase()} ЗАХВАЧЕН ⟩`);
    playGrabSound();
    document.getElementById(`shape-${nearest.id}`)?.classList.add('grabbed');
  }
}

function releaseShape(handIndex) {
  const id = grabMap[handIndex];
  if (!id) return;
  const shape = shapes.find(s => s.id === id);
  if (shape) {
    shape.grabbed     = false;
    shape.targetScale = 1;
    document.getElementById(`shape-${shape.id}`)?.classList.remove('grabbed');
    playReleaseSound();
  }
  delete grabMap[handIndex];
  STATE.grabbedShape = null;
}

/* ════════════════════════════════════════
   §15  SHAPE DRAWING
════════════════════════════════════════ */
function drawShapes(dt, handsLm) {
  shapes.forEach(shape => {
    shape.update(dt);
    shape.draw(ctx);
  });
}

/* ════════════════════════════════════════
   §16  HUD STATE UPDATER
════════════════════════════════════════ */
const GESTURE_LABELS = {
  open:  'ЛАДОНЬ',
  fist:  'КУЛАК',
  point: 'УКАЗАТЕЛЬ',
  pinch: 'ЩЕПОТКА',
  none:  '—',
};

function updateHUD() {
  fpsValue.textContent   = fpsDisplay || '—';
  handsValue.textContent = STATE.handsCount;
  gestureValue.textContent = GESTURE_LABELS[STATE.gesture] || '—';
  modeValue.textContent  = STATE.mode.toUpperCase();
  grabValue.textContent  = STATE.grabbedShape || 'NONE';

  // Color code FPS
  const fps = fpsDisplay;
  fpsValue.style.color = fps >= 50 ? 'var(--neon-green)' : fps >= 30 ? '#ffb800' : '#ff4040';

  // Hands pill glow
  handsPill.classList.toggle('active', STATE.handsCount > 0);

  // Gesture color
  gestureValue.style.color = {
    open:  'var(--neon-primary)',
    fist:  'var(--neon-orange)',
    point: 'var(--neon-green)',
    pinch: 'var(--neon-pink)',
    none:  'var(--text-dim)',
  }[STATE.gesture] || 'var(--text-dim)';
}

function updateLegend(gesture) {
  Object.entries(legItems).forEach(([key, el]) => {
    el.classList.toggle('active', key === gesture);
  });
}

/* ════════════════════════════════════════
   §17  KEYBOARD SHORTCUTS
════════════════════════════════════════ */
window.addEventListener('keydown', e => {
  switch (e.code) {
    case 'Space':
      e.preventDefault();
      trails.forEach(t => t.clear());
      showToast('✦ РИСУНОК ОЧИЩЕН');
      break;
    case 'KeyR':
      spawnShapes();
      showToast('✦ ОБЪЕКТЫ СБРОШЕНЫ');
      break;
    case 'KeyC':
      STATE.colorIndex = (STATE.colorIndex + 1) % CONFIG.neon.colors.length;
      showToast(`✦ ЦВЕТ: ${CONFIG.neon.colors[STATE.colorIndex]}`);
      break;
  }
});

/* ════════════════════════════════════════
   §18  LOADER & BOOTSTRAP
════════════════════════════════════════ */

function wait(ms) { return new Promise(r => setTimeout(r, ms)); }

/** Динамически загружает JS-скрипт и ждёт его загрузки */
function loadScript(src) {
  return new Promise((resolve, reject) => {
    // Если уже загружен — пропускаем
    if (document.querySelector(`script[src="${src}"]`)) { resolve(); return; }
    const s = document.createElement('script');
    s.src = src;
    s.crossOrigin = 'anonymous';
    s.onload  = resolve;
    s.onerror = () => reject(new Error(`Не удалось загрузить: ${src}`));
    document.head.appendChild(s);
  });
}

/** Обновить прогресс-бар и статус */
function setProgress(pct, msg) {
  loaderBar.style.width = pct + '%';
  loaderStatus.textContent = msg;
}

/** Показать ошибку в загрузчике */
function showLoaderError(msg) {
  const errEl = document.getElementById('loaderError');
  if (errEl) {
    errEl.textContent = '❌ ' + msg;
    errEl.style.display = 'block';
  }
  loaderStatus.textContent = 'Ошибка запуска';
  loaderBar.style.background = '#ff4040';
  // Показать кнопку снова чтобы можно было попробовать ещё раз
  const btn = document.getElementById('startBtn');
  if (btn) { btn.textContent = '↺ ПОПРОБОВАТЬ СНОВА'; btn.disabled = false; }
}

/** Основная функция инициализации — вызывается по кнопке */
async function init() {
  const startBtn = document.getElementById('startBtn');
  const hintEl   = document.getElementById('loaderHint');
  const errEl    = document.getElementById('loaderError');

  // Скрыть подсказку и ошибку, заблокировать кнопку
  if (startBtn)  { startBtn.disabled = true; startBtn.textContent = 'ЗАГРУЗКА…'; }
  if (hintEl)    hintEl.style.display = 'none';
  if (errEl)     errEl.style.display  = 'none';

  // ── Шаг 1: Загрузка MediaPipe скриптов ──
  setProgress(5, 'Загрузка MediaPipe…');

  const MP_VERSION = '0.4.1646424915';
  const CDN_BASES = [
    `https://cdn.jsdelivr.net/npm/@mediapipe/hands@${MP_VERSION}`,
    `https://cdn.jsdelivr.net/npm/@mediapipe/hands`,   // без версии (fallback)
  ];

  // Пробуем загрузить hands.js (пробуем оба CDN варианта)
  let handsLoaded = false;
  for (const base of CDN_BASES) {
    try {
      await Promise.race([
        loadScript(`${base}/hands.js`),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 12000)),
      ]);
      handsLoaded = true;
      break;
    } catch (e) {
      console.warn('CDN попытка провалилась:', base, e.message);
    }
  }

  if (!handsLoaded || typeof Hands === 'undefined') {
    showLoaderError('Не удалось загрузить MediaPipe Hands. Проверьте интернет-соединение и откройте через localhost (Live Server).');
    return;
  }

  setProgress(30, 'MediaPipe загружен…');

  // Загружаем camera_utils (опционально — используем fallback если не загрузился)
  let cameraUtilsOk = false;
  try {
    await Promise.race([
      loadScript(`https://cdn.jsdelivr.net/npm/@mediapipe/camera_utils/camera_utils.js`),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000)),
    ]);
    cameraUtilsOk = typeof Camera !== 'undefined';
  } catch (e) {
    console.warn('camera_utils не загружен, используем собственный RAF-цикл');
  }

  setProgress(50, 'Инициализация трекера…');

  // ── Шаг 2: Настройка MediaPipe Hands ──
  let handsDetector;
  try {
    handsDetector = new Hands({
      locateFile: file => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`,
    });

    handsDetector.setOptions({
      maxNumHands:            2,
      modelComplexity:        1,
      minDetectionConfidence: 0.7,
      minTrackingConfidence:  0.7,
    });

    handsDetector.onResults(onResults);
  } catch (e) {
    showLoaderError('Ошибка инициализации MediaPipe: ' + e.message);
    return;
  }

  setProgress(65, 'Открываем камеру…');

  // ── Шаг 3: Запрос камеры ──
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: 'user',
        width:  { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    });
  } catch (err) {
    let msg = err.message;
    if (err.name === 'NotAllowedError')  msg = 'Вы запретили доступ к камере. Разрешите в настройках браузера.';
    if (err.name === 'NotFoundError')    msg = 'Камера не найдена.';
    if (err.name === 'NotReadableError') msg = 'Камера занята другим приложением.';
    if (location.protocol === 'file:')   msg = 'Файл открыт напрямую (file://). Используйте Live Server (localhost).';
    showLoaderError(msg);
    return;
  }

  // ── Шаг 4: Подключение видео ──
  video.srcObject = stream;
  try {
    await Promise.race([
      new Promise(r => { video.onloadedmetadata = r; }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('video timeout')), 8000)),
    ]);
    await video.play();
  } catch (e) {
    showLoaderError('Ошибка воспроизведения видео: ' + e.message);
    return;
  }

  STATE.cameraReady = true;
  camValue.textContent = 'ONLINE';
  camPill.classList.add('active');

  setProgress(80, 'Калибровка…');
  spawnShapes();

  // ── Шаг 5: Запуск цикла обработки ──
  if (cameraUtilsOk) {
    // Стандартный путь — MediaPipe Camera utility
    try {
      const camera = new Camera(video, {
        onFrame: async () => {
          await handsDetector.send({ image: video });
        },
        width: 1280, height: 720,
      });
      camera.start();
    } catch (e) {
      console.warn('Camera utility ошибка, переключаемся на RAF:', e);
      startRAFLoop(handsDetector);
    }
  } else {
    // Fallback — собственный requestAnimationFrame цикл
    startRAFLoop(handsDetector);
  }

  setProgress(100, 'Готово.');
  await wait(350);

  // ── Шаг 6: Показываем приложение ──
  appEl.classList.remove('hidden');
  loaderEl.classList.add('fade-out');
  loaderEl.addEventListener('animationend', () => loaderEl.remove(), { once: true });

  showToast('✦ NEOHAND АКТИВИРОВАН');
}

/**
 * Fallback: запускаем цикл через requestAnimationFrame
 * вместо MediaPipe Camera utility
 */
function startRAFLoop(handsDetector) {
  let running = true;
  let sending = false;

  async function loop() {
    if (!running) return;
    if (!sending && video.readyState >= 2) {
      sending = true;
      try {
        await handsDetector.send({ image: video });
      } catch (e) {
        // игнорируем единичные ошибки кадра
      }
      sending = false;
    }
    requestAnimationFrame(loop);
  }

  requestAnimationFrame(loop);
  console.log('✓ RAF fallback loop запущен');
}

// ── Привязываем кнопку запуска ──
document.addEventListener('DOMContentLoaded', () => {
  const startBtn = document.getElementById('startBtn');
  if (startBtn) {
    startBtn.addEventListener('click', () => {
      // Инициализируем AudioContext по жесту пользователя
      ensureAudio();
      init();
    });
  }
});
