/**
 * MindGuard – intervention.js
 * Powers the 4-7-8 breathing animation, cat image display,
 * cycle tracking, and close-button unlock logic.
 * Runs inside the intervention.html iframe.
 */

'use strict';

// ─── DOM References ────────────────────────────────────────────────────────────
const catFrame       = document.getElementById('catFrame');
const siteBadge      = document.getElementById('siteBadge');
const breathProgress = document.getElementById('breathProgress');
const breathInner    = document.getElementById('breathInner');
const phaseLabel     = document.getElementById('phaseLabel');
const phaseTimer     = document.getElementById('phaseTimer');
const phaseFill      = document.getElementById('phaseFill');
const phaseNameStrip = document.getElementById('phaseNameStrip');
const dot = {
  inhale: document.getElementById('dot-inhale'),
  hold:   document.getElementById('dot-hold'),
  exhale: document.getElementById('dot-exhale'),
};
const pips       = [document.getElementById('pip0'), document.getElementById('pip1'), document.getElementById('pip2')];
const cycleText  = document.getElementById('cycleText');
const btnClose   = document.getElementById('btnClose');
const btnBreak   = document.getElementById('btnBreak');

// ─── Breathing State ──────────────────────────────────────────────────────────
const PHASES = [
  { name: 'Inhale',  label: 'inhale',  seconds: 4,  expand: true,  dotKey: 'inhale' },
  { name: 'Hold',    label: 'hold',    seconds: 7,  expand: true,  dotKey: 'hold'   },
  { name: 'Exhale',  label: 'exhale',  seconds: 8,  expand: false, dotKey: 'exhale' },
];

// SVG circle circumference for r=70: 2π×70 ≈ 439.82
const CIRCUMFERENCE = 2 * Math.PI * 70;

const breathState = {
  phaseIndex: 0,
  elapsed: 0,        // seconds elapsed in current phase
  totalElapsed: 0,   // total seconds across all phases
  cyclesCompleted: 0,
  unlocked: false,
  animFrame: null,
  lastTick: null,
};

// ─── Init ──────────────────────────────────────────────────────────────────────
function init(catImageUrl, hostname) {
  // Update site badge
  if (hostname) {
    siteBadge.textContent = `📱 ${hostname}`;
  }

  // Load cat image
  loadCatImage(catImageUrl);

  // Start breathing animation
  requestAnimationFrame(breathTick);
}

// ─── Cat Image ─────────────────────────────────────────────────────────────────
function loadCatImage(url) {
  if (!url) return;

  const img = document.createElement('img');
  img.alt = 'Cute cat for stress relief';
  img.style.opacity = '0';

  img.onload = () => {
    catFrame.innerHTML = '';
    catFrame.appendChild(img);
    // Fade in
    requestAnimationFrame(() => { img.style.opacity = '1'; });
  };

  img.onerror = () => {
    // Keep the emoji fallback; just style it nicely
    catFrame.innerHTML = '<span class="cat-placeholder" style="font-size:72px;">🐱</span>';
  };

  img.src = url;
}

// ─── Breathing Engine ──────────────────────────────────────────────────────────

function breathTick(timestamp) {
  if (!breathState.lastTick) breathState.lastTick = timestamp;
  const delta = (timestamp - breathState.lastTick) / 1000; // seconds
  breathState.lastTick = timestamp;

  breathState.elapsed       += delta;
  breathState.totalElapsed  += delta;

  const phase    = PHASES[breathState.phaseIndex];
  const progress = Math.min(breathState.elapsed / phase.seconds, 1);
  const remaining = Math.max(Math.ceil(phase.seconds - breathState.elapsed), 0);

  // Update timer display
  phaseTimer.textContent = remaining;

  // Update arc
  const dashOffset = CIRCUMFERENCE * (1 - progress);
  breathProgress.style.strokeDashoffset = dashOffset;

  // Update fill strip
  phaseFill.style.width = `${progress * 100}%`;

  // Update circle expand/contract
  if (phase.expand) {
    breathInner.classList.add('expanding');
  } else {
    breathInner.classList.remove('expanding');
  }

  // Phase complete?
  if (breathState.elapsed >= phase.seconds) {
    breathState.elapsed = 0;
    breathState.phaseIndex = (breathState.phaseIndex + 1) % PHASES.length;

    // Completed one full cycle?
    if (breathState.phaseIndex === 0) {
      onCycleComplete();
    }

    updatePhaseUI();
  }

  breathState.animFrame = requestAnimationFrame(breathTick);
}

function updatePhaseUI() {
  const phase = PHASES[breathState.phaseIndex];

  phaseLabel.textContent   = phase.name;
  phaseNameStrip.textContent = phase.label;

  // Reset arc colour per phase
  const colours = { inhale: '#A8D5C2', hold: '#F0C070', exhale: '#A0C8E0' };
  breathProgress.style.stroke = colours[phase.dotKey] || '#A8D5C2';

  // Update step dots
  Object.values(dot).forEach(d => d.classList.remove('active'));
  dot[phase.dotKey]?.classList.add('active');
}

function onCycleComplete() {
  breathState.cyclesCompleted++;

  // Light up a pip
  const pipIndex = Math.min(breathState.cyclesCompleted - 1, pips.length - 1);
  if (pips[pipIndex]) pips[pipIndex].classList.add('done');

  // Update cycle text
  if (breathState.cyclesCompleted >= 3) {
    cycleText.textContent = 'Excellent! Deeply relaxed 🌿';
  } else if (breathState.cyclesCompleted >= 1) {
    cycleText.textContent = `${breathState.cyclesCompleted} done – feeling better?`;
  }

  // Unlock close button after 1 cycle
  if (!breathState.unlocked && breathState.cyclesCompleted >= 1) {
    unlockClose();
  }
}

// ─── Unlock Close Button ───────────────────────────────────────────────────────
function unlockClose() {
  breathState.unlocked = true;
  btnClose.disabled = false;
  btnClose.removeAttribute('data-countdown');
  btnClose.textContent = '✓ I feel better – close this';
  btnClose.classList.add('unlocked');

  // Brief celebratory animation on the card
  const card = document.getElementById('card');
  card.style.transition = 'box-shadow 0.5s ease';
  card.style.boxShadow  = '0 0 0 2px rgba(168,213,194,0.6), 0 8px 40px rgba(0,0,0,0.28)';
  setTimeout(() => { card.style.boxShadow = ''; }, 1500);
}

// ─── Button Handlers ───────────────────────────────────────────────────────────
btnClose.addEventListener('click', () => {
  if (!btnClose.disabled) {
    cancelAnimationFrame(breathState.animFrame);
    // Signal parent page to remove the overlay
    window.parent.postMessage({ type: 'MINDGUARD_CLOSE' }, '*');
  }
});

btnBreak.addEventListener('click', () => {
  cancelAnimationFrame(breathState.animFrame);
  // Close the tab entirely
  window.parent.postMessage({ type: 'MINDGUARD_CLOSE_TAB' }, '*');
  // Also try closing from within (works if opened via script)
  try { window.parent.close(); } catch (_) {}
});

// ─── Message Listener (from content.js parent frame) ─────────────────────────
window.addEventListener('message', (event) => {
  if (event.data?.type === 'MINDGUARD_INIT') {
    init(event.data.catImageUrl, event.data.hostname);
  }
});

// ─── Countdown display while locked ───────────────────────────────────────────
// Shows remaining seconds until unlock on the button
setInterval(() => {
  if (breathState.unlocked) return;
  const CYCLE_TOTAL = 19; // 4 + 7 + 8
  const elapsed = breathState.totalElapsed;
  const remaining = Math.max(0, Math.ceil(CYCLE_TOTAL - elapsed));
  if (remaining > 0) {
    btnClose.setAttribute('data-countdown', `${remaining}s`);
  }
}, 500);

// Initialise phase UI immediately
updatePhaseUI();
