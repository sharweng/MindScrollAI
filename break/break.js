// ── Get the return URL from query params ─────────────────────────────────
const params   = new URLSearchParams(location.search);
const returnTo = params.get('return') || null;
const totalSec = parseInt(params.get('duration') || '300'); // default 5 min

// ── Generate floating particles ──────────────────────────────────────────
const particleContainer = document.getElementById('particles');
for (let i = 0; i < 18; i++) {
  const p = document.createElement('div');
  p.className = 'particle';
  const size = Math.random() * 4 + 2;
  p.style.cssText = `
    width: ${size}px; height: ${size}px;
    left: ${Math.random() * 100}%;
    animation-duration: ${Math.random() * 12 + 8}s;
    animation-delay: ${Math.random() * 8}s;
    opacity: ${Math.random() * 0.5 + 0.2};
  `;
  particleContainer.appendChild(p);
}

// ── Progress ring setup ──────────────────────────────────────────────────
const progressFill = document.getElementById('progress-fill');
const RADIUS       = 130;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
progressFill.style.strokeDasharray  = CIRCUMFERENCE;
progressFill.style.strokeDashoffset = 0;

// ── Messages at different stages ─────────────────────────────────────────
const stages = [
  { at: 300, title: 'Take a Breath',          sub: 'Step away from the screen. Your mind is resetting.' },
  { at: 240, title: 'Close Your Eyes',         sub: 'Give your eyes a rest. Breathe in slowly, breathe out.' },
  { at: 180, title: 'Halfway There',           sub: 'You\'re doing great. Feel the tension release.' },
  { at: 120, title: 'Almost Done',             sub: 'Your mind is clearing. Prepare to return refreshed.' },
  { at:  60, title: 'Last Minute',             sub: 'One more minute. Breathe deeply and come back present.' },
  { at:   0, title: 'Welcome Back',            sub: 'Your break is over. Return with fresh eyes and intention.' },
];

function updateMessage(remaining) {
  for (const stage of stages) {
    if (remaining <= stage.at) {
      document.getElementById('msg-title').textContent = stage.title;
      document.getElementById('msg-sub').textContent   = stage.sub;
      break;
    }
  }
}

// ── Countdown logic ───────────────────────────────────────────────────────
let remaining = totalSec;

function formatTime(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function tick() {
  // Update countdown display
  document.getElementById('countdown').textContent = formatTime(remaining);

  // Update ring progress
  const pct    = remaining / totalSec;
  const offset = CIRCUMFERENCE * (1 - pct);
  progressFill.style.strokeDashoffset = offset;

  // Update linear bar
  document.getElementById('progress-bar').style.width = `${pct * 100}%`;

  // Update message
  updateMessage(remaining);

  if (remaining <= 0) {
    // Break done!
    showDoneState();
    return;
  }

  remaining--;
  setTimeout(tick, 1000);
}

function showDoneState() {
  document.getElementById('done-overlay').classList.add('visible');
  // Auto-return after 3 seconds
  setTimeout(() => goBack(), 3000);
}

function goBack() {
  // Tell the SW the break is over
  chrome.runtime.sendMessage({ type: 'END_BREAK' });
  
  if (returnTo) {
    location.href = returnTo;
  } else {
    // Fallback
    location.href = 'chrome://newtab';
  }
}

// ── Start ─────────────────────────────────────────────────────────────────
tick();

// Tell SW we are on a break
chrome.runtime.sendMessage({ type: 'START_BREAK' });

// ── End early button ──────────────────────────────────────────────────────
document.getElementById('btn-end-early').addEventListener('click', () => {
  goBack();
});

document.getElementById('done-return').addEventListener('click', () => {
  goBack();
});

// ── Prevent back navigation accidentally during break ─────────────────────
history.pushState(null, '', location.href);
window.addEventListener('popstate', () => {
  history.pushState(null, '', location.href);
});
