/**
 * MindScroll AI — Popup Script
 * Loads data from the background service worker and renders the popup UI.
 */

import { getScoreColor, getScoreLabel, formatDuration, generateInsights } from '../utils/analytics.js';

// ─── Messaging helper ─────────────────────────────────────────────────────────
function sendMsg(type, payload = {}) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type, payload }, (response) => {
      if (chrome.runtime.lastError) resolve(null);
      else resolve(response);
    });
  });
}

// ─── DOM refs ─────────────────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);

const els = {
  toggleBtn:        $('toggle-btn'),
  toggleTrack:      $('toggle-track'),
  toggleThumb:      $('toggle-thumb'),
  ringFill:         $('ring-fill'),
  ringNumber:       $('ring-number'),
  ringLabel:        $('ring-label'),
  scoreInsights:    $('score-insights'),
  sessionDot:       $('session-dot'),
  sessionCard:      $('session-card'),
  noSession:        $('no-session'),
  sessionData:      $('session-data'),
  statSiteVal:      $('stat-site-val'),
  statDurVal:       $('stat-dur-val'),
  statIntentVal:    $('stat-intent-val'),
  statDoomVal:      $('stat-doom-val'),
  todayScrollTime:  $('today-scroll-time'),
  todayBreaks:      $('today-breaks'),
  todayInterventions: $('today-interventions'),
  todaySessions:    $('today-sessions'),
  sensitivitySlider: $('sensitivity-slider'),
  siteToggles:      $('site-toggles'),
  openDashboardBtn: $('open-dashboard-btn'),
};

// SVG ring constants
const RING_CIRCUMFERENCE = 2 * Math.PI * 50; // r=50

// ─── Inject SVG gradient defs ─────────────────────────────────────────────────
function injectSVGDefs() {
  const svg = document.getElementById('score-ring-svg');
  const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  defs.innerHTML = `
    <linearGradient id="scoreGradient" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#7c3aed"/>
      <stop offset="100%" stop-color="#06b6d4"/>
    </linearGradient>
  `;
  svg.insertBefore(defs, svg.firstChild);
}

// ─── Render wellness score ring ───────────────────────────────────────────────
function renderScoreRing(score) {
  const clamped = Math.max(0, Math.min(100, score || 0));
  const offset = RING_CIRCUMFERENCE - (clamped / 100) * RING_CIRCUMFERENCE;

  els.ringFill.style.strokeDashoffset = offset;
  els.ringNumber.textContent = clamped;
  els.ringLabel.textContent = getScoreLabel(clamped);

  // Color the ring stroke
  const color = getScoreColor(clamped);
  // Update gradient stop colors based on score
  const startStop = document.querySelector('#scoreGradient stop:first-child');
  const endStop   = document.querySelector('#scoreGradient stop:last-child');
  if (startStop && endStop) {
    if (clamped >= 70) {
      startStop.setAttribute('stop-color', '#10b981');
      endStop.setAttribute('stop-color', '#06b6d4');
    } else if (clamped >= 50) {
      startStop.setAttribute('stop-color', '#f59e0b');
      endStop.setAttribute('stop-color', '#06b6d4');
    } else {
      startStop.setAttribute('stop-color', '#ef4444');
      endStop.setAttribute('stop-color', '#f97316');
    }
  }
}

// ─── Render insights ──────────────────────────────────────────────────────────
function renderInsights(stats, score) {
  const insights = generateInsights(stats, score);
  els.scoreInsights.innerHTML = '';
  insights.slice(0, 2).forEach((text) => {
    const div = document.createElement('div');
    div.className = 'insight-item';
    div.textContent = text;
    els.scoreInsights.appendChild(div);
  });
}

// ─── Render active session ────────────────────────────────────────────────────
function renderSession(session) {
  if (!session) {
    els.sessionDot.classList.remove('active');
    els.sessionCard.classList.remove('has-session');
    els.noSession.style.display = 'flex';
    els.sessionData.style.display = 'none';
    return;
  }

  els.sessionDot.classList.add('active');
  els.sessionCard.classList.add('has-session');
  els.noSession.style.display = 'none';
  els.sessionData.style.display = 'block';

  const intentLabels = {
    research:      '🔍 Research',
    entertainment: '🎭 Entertain.',
    habitual:      '🌀 Habitual',
    unknown:       '📱 Scrolling',
  };

  const doomPct = Math.round((session.doomScore || 0) * 100);
  const doomColor = doomPct > 70 ? '#ef4444' : doomPct > 40 ? '#f59e0b' : '#10b981';

  els.statSiteVal.textContent = session.hostname || '—';
  els.statDurVal.textContent  = formatDuration(session.duration || 0);
  els.statIntentVal.textContent = intentLabels[session.intent] || '📱 Scrolling';
  els.statDoomVal.textContent = `${doomPct}%`;
  els.statDoomVal.style.color = doomColor;
}

// ─── Render today's stats ─────────────────────────────────────────────────────
function renderTodayStats(stats) {
  els.todayScrollTime.textContent  = formatDuration(stats.totalScrollTime || 0);
  els.todayBreaks.textContent      = stats.breaksTaken || 0;
  els.todayInterventions.textContent = stats.interventionsShown || 0;
  els.todaySessions.textContent    = stats.sessionsCount || 0;
}

// ─── Render site toggles ──────────────────────────────────────────────────────
const SITE_META = {
  'tiktok.com':     { emoji: '🎵', name: 'TikTok' },
  'instagram.com':  { emoji: '📸', name: 'Instagram' },
  'facebook.com':   { emoji: '👥', name: 'Facebook' },
  'twitter.com':    { emoji: '𝕏', name: 'Twitter' },
  'x.com':          { emoji: '𝕏', name: 'X' },
  'youtube.com':    { emoji: '▶️', name: 'YouTube' },
  'reddit.com':     { emoji: '🤖', name: 'Reddit' },
  'pinterest.com':  { emoji: '📌', name: 'Pinterest' },
};

function renderSiteToggles(enabledSites) {
  els.siteToggles.innerHTML = '';
  for (const [site, meta] of Object.entries(SITE_META)) {
    const checked = enabledSites[site] !== false;
    const row = document.createElement('div');
    row.className = 'site-row';
    row.innerHTML = `
      <div class="site-name">
        <span class="site-emoji">${meta.emoji}</span>
        <span>${meta.name}</span>
      </div>
      <label class="site-toggle" aria-label="Toggle ${meta.name}">
        <input type="checkbox" data-site="${site}" ${checked ? 'checked' : ''} />
        <span class="site-toggle-track"></span>
      </label>
    `;
    els.siteToggles.appendChild(row);
  }

  // Bind change events
  els.siteToggles.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
    cb.addEventListener('change', async () => {
      const res = await sendMsg('GET_SETTINGS');
      if (!res?.settings) return;
      const settings = res.settings;
      settings.enabledSites[cb.dataset.site] = cb.checked;
      await sendMsg('SAVE_SETTINGS', { settings });
    });
  });
}

// ─── Toggle on/off ────────────────────────────────────────────────────────────
async function initToggle(settings) {
  const isOn = settings.enabled !== false;
  if (isOn) {
    els.toggleTrack.classList.add('on');
  }

  els.toggleBtn.addEventListener('click', async () => {
    const res = await sendMsg('GET_SETTINGS');
    if (!res?.settings) return;
    const newSettings = { ...res.settings, enabled: !res.settings.enabled };
    await sendMsg('SAVE_SETTINGS', { settings: newSettings });
    if (newSettings.enabled) {
      els.toggleTrack.classList.add('on');
    } else {
      els.toggleTrack.classList.remove('on');
    }
  });
}

// ─── Sensitivity slider ───────────────────────────────────────────────────────
function initSensitivitySlider(sensitivity) {
  els.sensitivitySlider.value = Math.round((sensitivity || 0.65) * 100);

  let debounceTimer;
  els.sensitivitySlider.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(async () => {
      const res = await sendMsg('GET_SETTINGS');
      if (!res?.settings) return;
      const newSettings = {
        ...res.settings,
        sensitivity: els.sensitivitySlider.value / 100,
      };
      await sendMsg('SAVE_SETTINGS', { settings: newSettings });
    }, 500);
  });
}

// ─── Dashboard button ─────────────────────────────────────────────────────────
els.openDashboardBtn.addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('dashboard/dashboard.html') });
  window.close();
});

// ─── Init ─────────────────────────────────────────────────────────────────────
async function init() {
  injectSVGDefs();

  // Load all data in parallel
  const [wellnessRes, statsRes, sessionRes, settingsRes] = await Promise.all([
    sendMsg('GET_WELLNESS_SCORE'),
    sendMsg('GET_DAILY_STATS'),
    sendMsg('GET_ALL_SESSIONS'),
    sendMsg('GET_SETTINGS'),
  ]);

  // Render wellness score
  const score = wellnessRes?.score ?? 75;
  renderScoreRing(score);

  // Render insights
  const stats = statsRes?.stats || {};
  renderInsights(stats, score);

  // Render today stats
  renderTodayStats(stats);

  // Render active session
  const sessions = sessionRes?.sessions || [];
  renderSession(sessions.length > 0 ? sessions[0] : null);

  // Render settings
  const settings = settingsRes?.settings || {};
  renderSiteToggles(settings.enabledSites || {});
  initSensitivitySlider(settings.sensitivity);
  initToggle(settings);

  // Auto-refresh session every 10 seconds while popup is open
  setInterval(async () => {
    const res = await sendMsg('GET_ALL_SESSIONS');
    const sessions = res?.sessions || [];
    renderSession(sessions.length > 0 ? sessions[0] : null);
  }, 10000);
}

init();
