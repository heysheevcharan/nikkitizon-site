// ============================================================================
// DIY Vintage Photobooth — Configuration (easy to customize!)
// ============================================================================
const STRIP_WIDTH = 380;
const STRIP_HEIGHT = 1520; // 3-shot classic narrow vintage strip
const PHOTO_COUNT = 3;
const COUNTDOWN_SECONDS = 5;
const BETWEEN_SHOT_DELAY_MS = 850;

const TEMPLATES = {
  'plain-black': {
    bg: '#161514',
    border: '#35322e',
    frameStroke: '#3c3833',
    textColor: '#f3eedb',
    subTextColor: '#aca396',
    defaultCaption: 'Self Studio',
    style: 'plain-top',
  },
  'christmas-polka': {
    bg: '#fbf5e8',
    frameStroke: '#8c1b23',
    textColor: '#fbf5e8',
    defaultCaption: 'Stories Christmas 2026',
    style: 'christmas-polka',
  },
  'burgundy-stars': {
    bg: '#450d0d',
    frameStroke: '#fbf6eb',
    textColor: '#450d0d',
    outlineColor: '#f5efe0',
    defaultCaption: 'My Starlight',
    style: 'burgundy-stars',
  },
};

const FILTERS = {
  color: 'contrast(1.14) saturate(1.12) brightness(1.08) sepia(16%) hue-rotate(-3deg)',
  'bw-silver': 'grayscale(100%) sepia(14%) contrast(1.12) brightness(1.04)',
  'bw-antique': 'grayscale(100%) sepia(26%) contrast(1.18) brightness(1.05)',
};

// ============================================================================
// DOM Elements & App State
// ============================================================================
const landingView = document.getElementById('landingView');
const captureView = document.getElementById('captureView');
const stripView = document.getElementById('stripView');
const enterBoothBtn = document.getElementById('enterBoothBtn');
const backToBoothBtn = document.getElementById('backToBoothBtn');
const toStripBtn = document.getElementById('toStripBtn');
const backToCaptureBtn = document.getElementById('backToCaptureBtn');
const takeMoreBtn = document.getElementById('takeMoreBtn');

const video = document.getElementById('video');
const cameraStatus = document.getElementById('cameraStatus');
const cameraStatusText = document.getElementById('cameraStatusText');
const retryCameraBtn = document.getElementById('retryCameraBtn');
const countdownOverlay = document.getElementById('countdownOverlay');
const countdownNumber = document.getElementById('countdownNumber');
const shotCounterPill = document.getElementById('shotCounterPill');
const flashOverlay = document.getElementById('flashOverlay');
const thumbSlots = Array.from(document.querySelectorAll('.thumb-slot'));

const allFilterButtons = Array.from(document.querySelectorAll('#filterGroup .pill-btn, #stripFilterGroup .choice-btn'));
const templateButtons = Array.from(document.querySelectorAll('#templateGroup .strip-option'));
const footerInput = document.getElementById('footerInput');
const startBtn = document.getElementById('startBtn');
const retakeBtn = document.getElementById('retakeBtn');
const downloadBtn = document.getElementById('downloadBtn');
const downloadPhotosBtn = document.getElementById('downloadPhotosBtn');
const downloadVideoBtn = document.getElementById('downloadVideoBtn');
const emailInput = document.getElementById('emailInput');
const sendEmailBtn = document.getElementById('sendEmailBtn');
const emailStatus = document.getElementById('emailStatus');
const soundToggleBtn = document.getElementById('soundToggleBtn');
const soundIcon = document.getElementById('soundIcon');

const stripCanvas = document.getElementById('stripCanvas');
const stripCtx = stripCanvas.getContext('2d');

let state = {
  stream: null,
  isCapturing: false,
  soundEnabled: true,
  filter: 'color',
  template: 'christmas-polka',
  capturedFrames: [], // Array of offscreen HTMLCanvasElement (raw mirrored portrait)
  recordedVideoBlob: null,
  recordedVideoExt: 'webm',
};

let mediaRecorder = null;
let recordedChunks = [];
let recordRafId = null;
let recordOverlay = null; // { frame, expiresAt, flashUntil }

let audioCtx = null;

// ============================================================================
// Audio Synthesis (Countdown Beeps + Camera Shutter)
// ============================================================================
function getAudioContext() {
  if (!audioCtx) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (AudioContextClass) {
      audioCtx = new AudioContextClass();
    }
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playBeep(frequency = 660, duration = 0.09) {
  if (!state.soundEnabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(frequency, ctx.currentTime);

  gain.gain.setValueAtTime(0.12, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start();
  osc.stop(ctx.currentTime + duration);
}

function playShutterSound() {
  if (!state.soundEnabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  // Short filtered noise burst for a mechanical shutter click
  const bufferSize = Math.floor(ctx.sampleRate * 0.08);
  const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < bufferSize; i++) {
    data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.28));
  }

  const noise = ctx.createBufferSource();
  noise.buffer = buffer;

  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(1800, ctx.currentTime);

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.4, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.08);

  noise.connect(filter);
  filter.connect(gain);
  gain.connect(ctx.destination);
  noise.start();
}

// ============================================================================
// MacBook Camera Initialization
// ============================================================================
async function initCamera() {
  cameraStatus.classList.remove('hidden');
  retryCameraBtn.classList.add('hidden');
  cameraStatusText.textContent = 'Starting MacBook camera…';

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    cameraStatusText.textContent =
      'Camera API unavailable. Please open this site via http://localhost (not file://) in Safari or Chrome.';
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: 'user',
        width: { ideal: 1280 },
        height: { ideal: 960 },
      },
      audio: false,
    });

    state.stream = stream;
    video.srcObject = stream;
    await video.play();
    cameraStatus.classList.add('hidden');
    startBtn.disabled = false;
  } catch (err) {
    console.error('Camera access error:', err);
    cameraStatusText.textContent =
      'Camera permission was denied or no webcam was found. Allow camera access and try again.';
    retryCameraBtn.classList.remove('hidden');
    startBtn.disabled = true;
  }
}

// ============================================================================
// Photo Capture & Countdown Sequence
// ============================================================================
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function triggerFlash() {
  flashOverlay.classList.remove('active');
  void flashOverlay.offsetWidth; // Restart CSS animation
  flashOverlay.classList.add('active');
}

function captureMirroredFrame() {
  const vw = video.videoWidth || 1280;
  const vh = video.videoHeight || 960;
  const targetRatio = 328 / 430;
  const sourceRatio = vw / vh;

  let sx = 0;
  let sy = 0;
  let sw = vw;
  let sh = vh;

  if (sourceRatio > targetRatio) {
    sw = vh * targetRatio;
    sx = (vw - sw) / 2;
  } else {
    sh = vw / targetRatio;
    sy = (vh - sh) / 2;
  }

  const offscreen = document.createElement('canvas');
  offscreen.width = 656;
  offscreen.height = 860;
  const ctx = offscreen.getContext('2d');

  // Mirror horizontally to match live webcam preview
  ctx.translate(offscreen.width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, offscreen.width, offscreen.height);

  return offscreen;
}

function updateThumbnails() {
  thumbSlots.forEach((slot, idx) => {
    slot.innerHTML = '';
    const frame = state.capturedFrames[idx];
    if (frame) {
      slot.classList.add('filled');
      const img = document.createElement('img');
      img.src = frame.toDataURL('image/jpeg', 0.85);
      img.alt = `Captured pose ${idx + 1}`;
      img.style.filter = FILTERS[state.filter];
      slot.appendChild(img);

      const retakeSingle = document.createElement('button');
      retakeSingle.type = 'button';
      retakeSingle.className = 'thumb-retake-btn';
      retakeSingle.textContent = 'Retake';
      retakeSingle.addEventListener('click', () => retakeSingleShot(idx));
      slot.appendChild(retakeSingle);
    } else {
      slot.classList.remove('filled');
      const span = document.createElement('span');
      span.textContent = `Pose ${idx + 1}`;
      slot.appendChild(span);
    }
  });
}

async function runCountdownForShot(label) {
  shotCounterPill.textContent = label;
  countdownOverlay.classList.remove('hidden');

  for (let sec = COUNTDOWN_SECONDS; sec >= 1; sec--) {
    countdownNumber.textContent = String(sec);
    countdownNumber.style.animation = 'none';
    void countdownNumber.offsetWidth;
    countdownNumber.style.animation = '';

    playBeep(sec === 1 ? 880 : 620, 0.1);
    await sleep(900);
  }

  countdownOverlay.classList.add('hidden');
  triggerFlash();
  playShutterSound();
}

function startSessionRecording() {
  state.recordedVideoBlob = null;
  recordOverlay = null;
  downloadVideoBtn.disabled = true;
  if (!window.MediaRecorder || !state.stream) return;

  // 9:16 vertical HD canvas for Instagram Stories & Reels
  const recCanvas = document.createElement('canvas');
  recCanvas.width = 720;
  recCanvas.height = 1280;
  const rctx = recCanvas.getContext('2d');

  const drawFrame = () => {
    if (!state.isCapturing) return;
    const vw = video.videoWidth || 1280;
    const vh = video.videoHeight || 960;
    const targetRatio = 9 / 16;
    const sourceRatio = vw / vh;
    let sx = 0, sy = 0, sw = vw, sh = vh;
    if (sourceRatio > targetRatio) {
      sw = vh * targetRatio;
      sx = (vw - sw) / 2;
    } else {
      sh = vw / targetRatio;
      sy = (vh - sh) / 2;
    }

    // 1. Live full-bleed 9:16 mirrored webcam background
    rctx.save();
    rctx.translate(recCanvas.width, 0);
    rctx.scale(-1, 1);
    rctx.drawImage(video, sx, sy, sw, sh, 0, 0, recCanvas.width, recCanvas.height);
    rctx.restore();

    const now = performance.now();

    // 2. Pop-up framed snapshot in center right after each snap
    if (recordOverlay && now < recordOverlay.expiresAt) {
      const cardW = 540;
      const cardH = Math.round(cardW * (430 / 328)); // Matches 328:430 portrait frame
      const border = 22;
      const boxW = cardW + border * 2;
      const boxH = cardH + border * 2;
      const boxX = (recCanvas.width - boxW) / 2;
      const boxY = (recCanvas.height - boxH) / 2;

      rctx.save();
      rctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
      rctx.shadowBlur = 28;
      rctx.fillStyle = '#141210';
      rctx.fillRect(boxX, boxY, boxW, boxH);
      rctx.restore();

      rctx.save();
      rctx.filter = FILTERS[state.filter];
      rctx.drawImage(recordOverlay.frame, boxX + border, boxY + border, cardW, cardH);
      rctx.filter = 'none';
      rctx.restore();
    }

    // 3. Brief white shutter flash
    if (recordOverlay && now < recordOverlay.flashUntil) {
      const alpha = Math.max(0, (recordOverlay.flashUntil - now) / 180) * 0.85;
      rctx.fillStyle = `rgba(255, 255, 255, ${alpha.toFixed(2)})`;
      rctx.fillRect(0, 0, recCanvas.width, recCanvas.height);
    }

    recordRafId = requestAnimationFrame(drawFrame);
  };

  try {
    const stream = recCanvas.captureStream(24);
    const mimeCandidates = ['video/mp4', 'video/webm;codecs=vp9', 'video/webm'];
    const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
    state.recordedVideoExt = mimeType.includes('mp4') ? 'mp4' : 'webm';
    recordedChunks = [];
    try {
      const opts = mimeType
        ? { mimeType, videoBitsPerSecond: 650_000 }
        : { videoBitsPerSecond: 650_000 };
      mediaRecorder = new MediaRecorder(stream, opts);
    } catch {
      mediaRecorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    }
    mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) recordedChunks.push(e.data);
    };
    mediaRecorder.onstop = () => {
      if (recordedChunks.length > 0) {
        state.recordedVideoBlob = new Blob(recordedChunks, { type: mimeType || 'video/webm' });
        downloadVideoBtn.disabled = false;
      }
    };
    mediaRecorder.start(250);
    drawFrame();
  } catch (err) {
    console.warn('Video recording unavailable in this browser:', err);
  }
}

function stopSessionRecording() {
  if (recordRafId) {
    cancelAnimationFrame(recordRafId);
    recordRafId = null;
  }
  recordOverlay = null;
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    mediaRecorder.stop();
  }
}

async function runPhotoboothSequence() {
  if (state.isCapturing || !state.stream) return;

  state.isCapturing = true;
  state.capturedFrames = [];
  updateThumbnails();
  renderStrip();

  startBtn.disabled = true;
  retakeBtn.classList.add('hidden');
  toStripBtn.classList.add('hidden');
  downloadBtn.disabled = true;
  downloadPhotosBtn.disabled = true;
  downloadVideoBtn.disabled = true;
  sendEmailBtn.disabled = true;
  emailStatus.classList.add('hidden');

  getAudioContext();
  startSessionRecording();

  for (let shotIndex = 0; shotIndex < PHOTO_COUNT; shotIndex++) {
    await runCountdownForShot(`Photo ${shotIndex + 1} of ${PHOTO_COUNT}`);
    const frameCanvas = captureMirroredFrame();
    const now = performance.now();
    recordOverlay = {
      frame: frameCanvas,
      flashUntil: now + 180,
      expiresAt: now + 1150,
    };
    state.capturedFrames.push(frameCanvas);
    updateThumbnails();
    renderStrip();

    if (shotIndex < PHOTO_COUNT - 1) {
      await sleep(BETWEEN_SHOT_DELAY_MS);
    } else {
      // Hold briefly on final 4th pose popup before ending recording
      await sleep(1250);
    }
  }

  state.isCapturing = false;
  stopSessionRecording();
  startBtn.classList.add('hidden');
  retakeBtn.classList.remove('hidden');
  toStripBtn.classList.remove('hidden');
  downloadBtn.disabled = false;
  downloadPhotosBtn.disabled = false;
  sendEmailBtn.disabled = false;
}

async function retakeSingleShot(idx) {
  if (state.isCapturing || !state.stream) return;
  state.isCapturing = true;
  retakeBtn.disabled = true;
  toStripBtn.disabled = true;

  getAudioContext();
  await runCountdownForShot(`Retaking Pose ${idx + 1}`);
  state.capturedFrames[idx] = captureMirroredFrame();
  updateThumbnails();
  renderStrip();

  state.isCapturing = false;
  retakeBtn.disabled = false;
  toStripBtn.disabled = false;
}

function resetBooth() {
  if (state.isCapturing) return;
  state.capturedFrames = [];
  state.recordedVideoBlob = null;
  updateThumbnails();
  renderStrip();
  startBtn.classList.remove('hidden');
  startBtn.disabled = !state.stream;
  retakeBtn.classList.add('hidden');
  toStripBtn.classList.add('hidden');
  downloadBtn.disabled = true;
  downloadPhotosBtn.disabled = true;
  downloadVideoBtn.disabled = true;
  sendEmailBtn.disabled = true;
  emailStatus.classList.add('hidden');
}

// ============================================================================
// Vintage Strip Canvas Renderer & Template Artwork
// ============================================================================
function drawNotchedRectPath(ctx, x, y, w, h, notch) {
  ctx.beginPath();
  ctx.moveTo(x + notch, y);
  ctx.lineTo(x + w - notch, y);
  ctx.lineTo(x + w, y + notch);
  ctx.lineTo(x + w, y + h - notch);
  ctx.lineTo(x + w - notch, y + h);
  ctx.lineTo(x + notch, y + h);
  ctx.lineTo(x, y + h - notch);
  ctx.lineTo(x, y + notch);
  ctx.closePath();
}

function drawFivePointStar(ctx, cx, cy, r, fill, stroke = null, rot = 0) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rot);
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 === 0 ? r : r * 0.44;
    const angle = (Math.PI / 5) * i - Math.PI / 2;
    const px = Math.cos(angle) * rad;
    const py = Math.sin(angle) * rad;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 7;
    ctx.stroke();
  }
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();
}

function drawSpeckledStar(ctx, cx, cy, r, rot = 0) {
  drawFivePointStar(ctx, cx, cy, r, '#f5efe0', null, rot);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rot);
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 === 0 ? r : r * 0.44;
    const angle = (Math.PI / 5) * i - Math.PI / 2;
    const px = Math.cos(angle) * rad;
    const py = Math.sin(angle) * rad;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.clip();
  ctx.fillStyle = 'rgba(130, 82, 68, 0.28)';
  for (let k = 0; k < 55; k++) {
    const sx = Math.sin(k * 73.1 + cx) * r * 0.8;
    const sy = Math.cos(k * 41.7 + cy) * r * 0.8;
    ctx.fillRect(sx, sy, 2, 2);
  }
  ctx.restore();
}

function drawMistletoe(ctx, cx, cy, scale = 1, angle = 0) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  ctx.scale(scale, scale);
  ctx.strokeStyle = '#25472d';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(-16, 0);
  ctx.quadraticCurveTo(0, -12, 16, 0);
  ctx.stroke();
  [
    [-11, -3, -0.4],
    [11, -3, 0.4],
  ].forEach(([x, y, r]) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(r);
    ctx.fillStyle = '#2f5a38';
    ctx.beginPath();
    ctx.ellipse(0, 0, 12, 5.2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  });
  [
    [-3.5, 3.5],
    [3.5, 3.5],
    [0, -1],
  ].forEach(([bx, by]) => {
    ctx.fillStyle = '#a82029';
    ctx.beginPath();
    ctx.arc(bx, by, 4, 0, Math.PI * 2);
    ctx.fill();
  });
  ctx.restore();
}

function drawRibbonBow(ctx, cx, cy, scale = 1, angle = 0) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  ctx.scale(scale, scale);

  ctx.fillStyle = '#80161e';
  ctx.beginPath();
  ctx.moveTo(-4, 4);
  ctx.lineTo(-22, 40);
  ctx.lineTo(-10, 34);
  ctx.lineTo(-2, 8);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(4, 4);
  ctx.lineTo(22, 40);
  ctx.lineTo(10, 34);
  ctx.lineTo(2, 8);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#9c1c26';
  ctx.strokeStyle = '#5c0e14';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(-24, -22, -38, 6, -4, 6);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(24, -22, 38, 6, 4, 6);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#b0242f';
  ctx.beginPath();
  ctx.arc(0, 2, 6.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawPhotoSlot(ctx, idx, slotX, slotY, slotWidth, slotHeight, strokeColor, lineWidth = 2, placeholderBg = 'rgba(0,0,0,0.08)', placeholderTextCol = '#6f5c55') {
  const frame = state.capturedFrames[idx];
  const supportsCanvasFilter = 'filter' in ctx;

  if (frame) {
    ctx.save();
    if (supportsCanvasFilter) {
      ctx.filter = FILTERS[state.filter];
      ctx.drawImage(frame, slotX, slotY, slotWidth, slotHeight);
      ctx.filter = 'none';
    } else {
      const processed = applyPixelFilterFallback(frame, state.filter);
      ctx.drawImage(processed, slotX, slotY, slotWidth, slotHeight);
    }

    const vig = ctx.createRadialGradient(
      slotX + slotWidth / 2,
      slotY + slotHeight / 2,
      slotWidth * 0.25,
      slotX + slotWidth / 2,
      slotY + slotHeight / 2,
      slotHeight * 0.72
    );
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(20,14,10,0.22)');
    ctx.fillStyle = vig;
    ctx.fillRect(slotX, slotY, slotWidth, slotHeight);

    if (state.filter === 'color') {
      ctx.fillStyle = 'rgba(255, 224, 165, 0.07)';
      ctx.fillRect(slotX, slotY, slotWidth, slotHeight);
    }
    ctx.restore();
  } else {
    ctx.fillStyle = placeholderBg;
    ctx.fillRect(slotX, slotY, slotWidth, slotHeight);
    ctx.fillStyle = placeholderTextCol;
    ctx.font = '600 18px "The Seasons", Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`Pose ${idx + 1}`, slotX + slotWidth / 2, slotY + slotHeight / 2);
  }

  if (strokeColor) {
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = lineWidth;
    ctx.strokeRect(slotX, slotY, slotWidth, slotHeight);
  }
}

function renderStrip() {
  const tpl = TEMPLATES[state.template] || TEMPLATES['plain-black'];
  const ctx = stripCtx;
  const customCaption = footerInput.value.trim();
  const todayStr = new Date().toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).toUpperCase();

  ctx.fillStyle = tpl.bg;
  ctx.fillRect(0, 0, STRIP_WIDTH, STRIP_HEIGHT);

  if (tpl.style === 'plain-top') {
    ctx.strokeStyle = tpl.border;
    ctx.lineWidth = 2;
    ctx.strokeRect(6, 6, STRIP_WIDTH - 12, STRIP_HEIGHT - 12);

    ctx.fillStyle = tpl.textColor;
    ctx.font = '700 34px "The Seasons", Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tpl.defaultCaption, STRIP_WIDTH / 2, 48);

    ctx.fillStyle = tpl.subTextColor;
    ctx.font = '400 15px "The Seasons", Georgia, serif';
    ctx.fillText('by Nikki', STRIP_WIDTH / 2, 80);

    for (let i = 0; i < PHOTO_COUNT; i++) {
      drawPhotoSlot(ctx, i, 22, 114 + i * 440, 336, 428, tpl.frameStroke, 2, '#23211f', tpl.subTextColor);
    }

    ctx.fillStyle = '#7e776d';
    ctx.font = '500 12px "DM Sans", sans-serif';
    ctx.fillText(todayStr, STRIP_WIDTH / 2, 1474);
  } else if (tpl.style === 'christmas-polka') {
    const colStep = 44;
    const rowStep = 42;
    for (let row = 0; row * rowStep + 22 < STRIP_HEIGHT; row++) {
      const y = 22 + row * rowStep;
      const isOdd = row % 2 === 1;
      const cols = isOdd ? 8 : 9;
      const startX = STRIP_WIDTH / 2 - ((cols - 1) * colStep) / 2;
      for (let col = 0; col < cols; col++) {
        const x = startX + col * colStep;
        ctx.fillStyle = (row + col) % 2 === 0 ? '#8c1b23' : '#2f5a38';
        ctx.beginPath();
        ctx.arc(x, y, 7.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    for (let i = 0; i < PHOTO_COUNT; i++) {
      drawPhotoSlot(ctx, i, 42, 66 + i * 422, 296, 388, tpl.frameStroke, 10, '#ebe2ce', '#8c1b23');
    }

    drawRibbonBow(ctx, 72, 68, 1.75, -0.22);
    drawFivePointStar(ctx, 336, 88, 29, '#dfa038', '#fbf5e8');
    drawMistletoe(ctx, 326, 462, 1.95, 0.25);
    drawFivePointStar(ctx, 50, 492, 29, '#8c1b23', '#fbf5e8');
    drawMistletoe(ctx, 58, 896, 1.95, -0.25);
    drawFivePointStar(ctx, 332, 1288, 29, '#dfa038', '#fbf5e8');

    // Main red custom footer box
    ctx.fillStyle = '#8c1b23';
    ctx.fillRect(30, 1360, 320, 56);
    ctx.fillStyle = '#fbf5e8';
    ctx.font = '700 24px "The Seasons", Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(customCaption || tpl.defaultCaption, STRIP_WIDTH / 2, 1388);

    // Smaller branding box underneath
    ctx.fillStyle = '#8c1b23';
    ctx.fillRect(102, 1426, 176, 30);
    ctx.fillStyle = '#fbf5e8';
    ctx.font = '400 13px "The Seasons", Georgia, serif';
    ctx.fillText('Self Studio  •  by Nikki', STRIP_WIDTH / 2, 1441);
  } else if (tpl.style === 'burgundy-stars') {
    // Big speckled cream stars behind the 3 photos
    drawSpeckledStar(ctx, 88, 56, 72, -0.22);
    drawSpeckledStar(ctx, 342, 38, 92, 0.35);
    drawSpeckledStar(ctx, 46, 515, 84, 0.18);
    drawSpeckledStar(ctx, 316, 585, 58, -0.28);
    drawSpeckledStar(ctx, 58, 875, 42, 0.2);
    drawSpeckledStar(ctx, 322, 895, 82, -0.18);
    drawSpeckledStar(ctx, 14, 1395, 90, 0.4);
    drawSpeckledStar(ctx, 348, 1355, 66, -0.22);

    for (let i = 0; i < PHOTO_COUNT; i++) {
      drawPhotoSlot(ctx, i, 50, 130 + i * 382, 280, 356, tpl.frameStroke, 4, '#2d0b0b', '#f5efe0');
    }

    // Sticker-style cream-outlined title + smaller branding underneath
    const label = customCaption || tpl.defaultCaption;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.font = '700 34px "The Seasons", Georgia, serif';
    ctx.lineWidth = 10;
    ctx.strokeStyle = tpl.outlineColor;
    ctx.strokeText(label, STRIP_WIDTH / 2, 1384);
    ctx.fillStyle = tpl.textColor;
    ctx.fillText(label, STRIP_WIDTH / 2, 1384);

    ctx.font = '400 14px "The Seasons", Georgia, serif';
    ctx.lineWidth = 6;
    ctx.strokeStyle = tpl.outlineColor;
    ctx.strokeText('Self Studio  •  by Nikki', STRIP_WIDTH / 2, 1424);
    ctx.fillStyle = tpl.textColor;
    ctx.fillText('Self Studio  •  by Nikki', STRIP_WIDTH / 2, 1424);
  }
}

// ============================================================================
// Event Listeners
// ============================================================================
function setFilter(nextFilter) {
  state.filter = nextFilter;
  allFilterButtons.forEach((b) => {
    b.classList.toggle('active', b.dataset.filter === nextFilter);
  });

  video.classList.remove('filter-color', 'filter-bw-silver', 'filter-bw-antique');
  video.classList.add(`filter-${state.filter}`);

  updateThumbnails();
  renderStrip();
}

allFilterButtons.forEach((btn) => {
  btn.addEventListener('click', () => setFilter(btn.dataset.filter));
});

function triggerChuteDelivery() {
  stripCanvas.classList.remove('delivering');
  void stripCanvas.offsetWidth;
  stripCanvas.classList.add('delivering');
}

function renderFilteredPhotoCanvas(frame) {
  const out = document.createElement('canvas');
  out.width = frame.width;
  out.height = frame.height;
  const octx = out.getContext('2d');
  octx.filter = FILTERS[state.filter];
  octx.drawImage(frame, 0, 0);
  octx.filter = 'none';
  return out;
}

templateButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    templateButtons.forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.template = btn.dataset.template;
    renderStrip();
    triggerChuteDelivery();
  });
});

footerInput.addEventListener('input', () => {
  renderStrip();
});

startBtn.addEventListener('click', runPhotoboothSequence);
retakeBtn.addEventListener('click', resetBooth);
retryCameraBtn.addEventListener('click', initCamera);

soundToggleBtn.addEventListener('click', () => {
  state.soundEnabled = !state.soundEnabled;
  soundToggleBtn.setAttribute('aria-pressed', String(state.soundEnabled));
  soundIcon.textContent = state.soundEnabled ? '🔊' : '🔇';
  soundToggleBtn.querySelector('.btn-label').textContent = state.soundEnabled ? 'Sound On' : 'Muted';
});

downloadBtn.addEventListener('click', () => {
  if (state.capturedFrames.length < PHOTO_COUNT) return;
  const dateTag = new Date().toISOString().slice(0, 10);
  const link = document.createElement('a');
  link.download = `self-studio-strip-${dateTag}.png`;
  link.href = stripCanvas.toDataURL('image/png');
  link.click();
});

downloadPhotosBtn.addEventListener('click', async () => {
  if (state.capturedFrames.length < PHOTO_COUNT) return;
  const dateTag = new Date().toISOString().slice(0, 10);

  for (let i = 0; i < state.capturedFrames.length; i++) {
    const out = renderFilteredPhotoCanvas(state.capturedFrames[i]);
    const link = document.createElement('a');
    link.download = `self-studio-pose-${i + 1}-${dateTag}.png`;
    link.href = out.toDataURL('image/png');
    link.click();
    await sleep(180);
  }
});

downloadVideoBtn.addEventListener('click', () => {
  if (!state.recordedVideoBlob) return;
  const dateTag = new Date().toISOString().slice(0, 10);
  const url = URL.createObjectURL(state.recordedVideoBlob);
  const link = document.createElement('a');
  link.download = `self-studio-video-${dateTag}.${state.recordedVideoExt}`;
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
});

// ============================================================================
// Compact Client-Side ZIP Builder & Email Delivery (Composio Gmail)
// ============================================================================
const MAX_EMAIL_ZIP_BYTES = 4.3 * 1024 * 1024; // Stay safely under Vercel's 4.5 MB limit

function canvasToBlob(canvas, type = 'image/png', quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Failed to encode image'))),
      type,
      quality
    );
  });
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipBlob(entries) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBytes = encoder.encode(name);
    const fileCrc = crc32(data);

    const local = new ArrayBuffer(30 + nameBytes.length);
    const lv = new DataView(local);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 filename
    lv.setUint16(8, 0, true); // STORE (no compression needed for PNG/JPG/MP4/WebM)
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, fileCrc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    new Uint8Array(local, 30).set(nameBytes);

    localParts.push(local, data);

    const central = new ArrayBuffer(46 + nameBytes.length);
    const cv = new DataView(central);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, fileCrc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    new Uint8Array(central, 46).set(nameBytes);

    centralParts.push(central);
    offset += 30 + nameBytes.length + data.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.byteLength, 0);
  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localParts, ...centralParts, eocd], { type: 'application/zip' });
}

async function buildMemoriesZip({ includePhotos = true, includeVideo = true } = {}) {
  const dateTag = new Date().toISOString().slice(0, 10);
  const entries = [];

  const stripBlob = await canvasToBlob(stripCanvas, 'image/png');
  entries.push({
    name: `self-studio-strip-${dateTag}.png`,
    data: new Uint8Array(await stripBlob.arrayBuffer()),
  });

  if (includePhotos) {
    for (let i = 0; i < state.capturedFrames.length; i++) {
      const out = renderFilteredPhotoCanvas(state.capturedFrames[i]);
      const photoBlob = await canvasToBlob(out, 'image/jpeg', 0.9);
      entries.push({
        name: `self-studio-pose-${i + 1}-${dateTag}.jpg`,
        data: new Uint8Array(await photoBlob.arrayBuffer()),
      });
    }
  }

  if (includeVideo && state.recordedVideoBlob) {
    entries.push({
      name: `self-studio-video-${dateTag}.${state.recordedVideoExt}`,
      data: new Uint8Array(await state.recordedVideoBlob.arrayBuffer()),
    });
  }

  return buildZipBlob(entries);
}

function setEmailStatus(message, tone = '') {
  emailStatus.textContent = message;
  emailStatus.classList.remove('hidden', 'is-success', 'is-error');
  if (tone) emailStatus.classList.add(tone);
}

async function handleSendEmail() {
  if (state.capturedFrames.length < PHOTO_COUNT) return;
  const email = emailInput.value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    setEmailStatus('Please enter a valid email address.', 'is-error');
    emailInput.focus();
    return;
  }

  sendEmailBtn.disabled = true;
  sendEmailBtn.textContent = 'Sending…';
  setEmailStatus('Packaging your strip, photos & video…');

  try {
    let noteSuffix = '';
    let zipBlob = await buildMemoriesZip({ includePhotos: true, includeVideo: true });

    if (zipBlob.size > MAX_EMAIL_ZIP_BYTES) {
      zipBlob = await buildMemoriesZip({ includePhotos: true, includeVideo: false });
      noteSuffix = ' (video omitted to fit email size limit)';
    }
    if (zipBlob.size > MAX_EMAIL_ZIP_BYTES) {
      zipBlob = await buildMemoriesZip({ includePhotos: false, includeVideo: false });
      noteSuffix = ' (strip only to fit email size limit)';
    }
    if (zipBlob.size > MAX_EMAIL_ZIP_BYTES) {
      throw new Error('Memories file is too large to email.');
    }

    setEmailStatus('Sending to your inbox…');
    const res = await fetch('/api/send-strip', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/zip',
        'X-Recipient-Email': email,
      },
      body: zipBlob,
    });

    const data = await res.json().catch(() => ({}));
    if (res.status === 429) {
      throw new Error('Too many emails sent. Please wait 10 minutes and try again.');
    }
    if (!res.ok) {
      throw new Error(data.error || 'Could not send email right now.');
    }

    setEmailStatus(`Sent to ${email}! Check your inbox${noteSuffix}.`, 'is-success');
  } catch (err) {
    setEmailStatus(err.message || 'Could not send email right now.', 'is-error');
  } finally {
    sendEmailBtn.disabled = state.capturedFrames.length < PHOTO_COUNT;
    sendEmailBtn.textContent = 'Send';
  }
}

sendEmailBtn.addEventListener('click', handleSendEmail);
emailInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    handleSendEmail();
  }
});

function stopCamera() {
  if (state.stream) {
    state.stream.getTracks().forEach((track) => track.stop());
    state.stream = null;
  }
  video.srcObject = null;
}

function enterCapture() {
  landingView.classList.add('hidden');
  stripView.classList.add('hidden');
  captureView.classList.remove('hidden');
  if (!state.stream) {
    cameraStatus.classList.remove('hidden');
    cameraStatusText.textContent = "Your camera is off until you're ready.";
    retryCameraBtn.textContent = 'Turn On Camera';
    retryCameraBtn.classList.remove('hidden');
    startBtn.disabled = true;
  }
}

function exitToBooth() {
  if (state.isCapturing) return;
  stopCamera();
  captureView.classList.add('hidden');
  stripView.classList.add('hidden');
  landingView.classList.remove('hidden');
}

function goToStrip() {
  if (state.isCapturing) return;
  stopCamera();
  captureView.classList.add('hidden');
  stripView.classList.remove('hidden');
  renderStrip();
  triggerChuteDelivery();
}

enterBoothBtn.addEventListener('click', enterCapture);
backToBoothBtn.addEventListener('click', exitToBooth);
toStripBtn.addEventListener('click', goToStrip);
backToCaptureBtn.addEventListener('click', enterCapture);
takeMoreBtn.addEventListener('click', () => {
  resetBooth();
  exitToBooth();
});

// Boot
renderStrip();
