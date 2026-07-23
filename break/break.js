// ── Apply saved theme immediately ─────────────────────────────────────────────
chrome.storage.local.get('ui_theme', (result) => {
  const theme = result.ui_theme ||
    (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  document.documentElement.setAttribute('data-theme', theme);
});

// ── Read URL params (fallback values only; actual timer comes from SW state) ──
const params         = new URLSearchParams(location.search);
const urlReturnTo    = params.get('return') || null;
const urlDurationSec = parseInt(params.get('duration') || '300');

// ── Generate floating particles ───────────────────────────────────────────────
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

// ── Progress ring setup ───────────────────────────────────────────────────────
const progressFill  = document.getElementById('progress-fill');
const RADIUS        = 130;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
progressFill.style.strokeDasharray  = CIRCUMFERENCE;
progressFill.style.strokeDashoffset = 0;

// ── Stage-based messages ──────────────────────────────────────────────────────
const stages = [
  { at: 300, title: 'Take a Breath',  sub: 'Step away from the screen. Your mind is resetting.' },
  { at: 240, title: 'Close Your Eyes', sub: 'Give your eyes a rest. Breathe in slowly, breathe out.' },
  { at: 180, title: 'Halfway There',  sub: "You're doing great. Feel the tension release." },
  { at: 120, title: 'Almost Done',    sub: 'Your mind is clearing. Prepare to return refreshed.' },
  { at:  60, title: 'Last Minute',    sub: 'One more minute. Breathe deeply and come back present.' },
  { at:   0, title: 'Welcome Back',   sub: 'Your break is over. Return with fresh eyes and intention.' },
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

// ── Runtime state (set after reading SW session) ──────────────────────────────
let remaining  = urlDurationSec;
let totalSec   = urlDurationSec;
let returnTo   = urlReturnTo;
let tickHandle = null;

function formatTime(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function tick() {
  document.getElementById('countdown').textContent = formatTime(remaining);

  const pct    = remaining / totalSec;
  const offset = CIRCUMFERENCE * (1 - pct);
  progressFill.style.strokeDashoffset = offset;
  document.getElementById('progress-bar').style.width = `${pct * 100}%`;

  updateMessage(remaining);

  if (remaining <= 0) {
    showDoneState();
    return;
  }

  remaining--;
  tickHandle = setTimeout(tick, 1000);
}

function showDoneState() {
  document.getElementById('done-overlay').classList.add('visible');
  setTimeout(() => goBack(), 3000);
}

function goBack() {
  clearTimeout(tickHandle);
  // Tell SW the break is over — clears break state and lifts tab restrictions
  chrome.runtime.sendMessage({ type: 'END_BREAK' });
  setTimeout(() => {
    if (returnTo) {
      location.href = returnTo;
    } else {
      history.back();
    }
  }, 100);
}

// ── Main entry: sync with SW session storage, then start ─────────────────────
chrome.tabs.getCurrent((currentTab) => {
  const myTabId = currentTab?.id ?? null;

  chrome.storage.session.get('mindscroll_break', (result) => {
    const existing = result.mindscroll_break;

    if (existing && existing.active && existing.endTime > Date.now()) {
      // There is already a running break — sync to it
      remaining = Math.max(0, Math.round((existing.endTime - Date.now()) / 1000));
      totalSec  = existing.durationSec || urlDurationSec;
      returnTo  = existing.returnUrl   || urlReturnTo;
      // Tell SW this tab is now hosting the break (update breakTabId)
      chrome.runtime.sendMessage({
        type: 'START_BREAK',
        payload: {
          breakTabId:  myTabId,
          endTime:     existing.endTime,
          durationSec: existing.durationSec,
          returnUrl:   existing.returnUrl,
        },
      });
    } else {
      // First time — register this as the break session
      const endTime = Date.now() + remaining * 1000;
      chrome.runtime.sendMessage({
        type: 'START_BREAK',
        payload: {
          breakTabId:  myTabId,
          endTime,
          durationSec: remaining,
          returnUrl:   returnTo,
        },
      });
    }

    // Start the countdown
    tick();
  });
});

// ── Buttons ───────────────────────────────────────────────────────────────────
document.getElementById('btn-end-early').addEventListener('click', goBack);
document.getElementById('done-return').addEventListener('click', goBack);

// ── Prevent browser back-button during break ──────────────────────────────────
// (URL bar changes are handled by the SW via chrome.tabs.onUpdated)
history.pushState(null, '', location.href);
window.addEventListener('popstate', () => {
  history.pushState(null, '', location.href);
});
