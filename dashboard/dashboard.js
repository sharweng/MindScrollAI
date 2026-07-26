/**
 * MindScroll AI — Dashboard Script
 * Loads analytics data and renders all charts and UI components.
 */

import { formatDuration, getScoreColor, getScoreLabel, generateInsights, computeWellnessScore } from '../utils/analytics.js';
import { getAllDailyStats, getWellnessScores, getSettings, saveSettings, getDailyStats, getInterventionLog } from '../utils/storage.js';

// ─── DOM helpers ──────────────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);
const $$ = (sel) => document.querySelectorAll(sel);

// ─── Site metadata ────────────────────────────────────────────────────────────
const SITE_META = {
  'tiktok.com':    { icon: '<i class="fa-brands fa-tiktok"></i>',     name: 'TikTok',    color: '#ee1d52' },
  'instagram.com': { icon: '<i class="fa-brands fa-instagram"></i>',  name: 'Instagram', color: '#e1306c' },
  'facebook.com':  { icon: '<i class="fa-brands fa-facebook"></i>',   name: 'Facebook',  color: '#1877f2' },
  'x.com':         { icon: '<i class="fa-brands fa-x-twitter"></i>',  name: 'X',         color: '#1d9bf0' },
  'youtube.com':   { icon: '<i class="fa-brands fa-youtube"></i>',    name: 'YouTube',   color: '#ff0000' },
  'reddit.com':    { icon: '<i class="fa-brands fa-reddit"></i>',     name: 'Reddit',    color: '#ff4500' },
  'pinterest.com': { icon: '<i class="fa-brands fa-pinterest"></i>',  name: 'Pinterest', color: '#e60023' },
};

// ─── Theme management ─────────────────────────────────────────────────────
function getSystemTheme() {
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

async function initTheme() {
  const stored = await new Promise((res) => chrome.storage.local.get('ui_theme', (r) => res(r.ui_theme)));
  applyTheme(stored || getSystemTheme());
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', async () => {
    const pref = await new Promise((res) => chrome.storage.local.get('ui_theme', (r) => res(r.ui_theme)));
    if (!pref) applyTheme(getSystemTheme());
  });
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const icon = $('theme-icon');
  if (icon) icon.className = theme === 'dark' ? 'fa-solid fa-moon' : 'fa-solid fa-sun';
}

function initThemeToggle() {
  const btn = $('theme-toggle');
  if (!btn) return;
  btn.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme');
    const next = current === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    chrome.storage.local.set({ ui_theme: next });
  });
}

// ─── Navigation ───────────────────────────────────────────────────────────────
let chartsRendered = new Set();

function initNav() {
  $$('.nav-item').forEach((item) => {
    item.addEventListener('click', (e) => {
      e.preventDefault();
      const section = item.dataset.section;
      switchSection(section);
    });
  });
}

function switchSection(name) {
  $$('.nav-item').forEach((i) => i.classList.remove('active'));
  $$('.dash-section').forEach((s) => s.classList.add('hidden'));

  const navItem = document.querySelector(`[data-section="${name}"]`);
  if (navItem) navItem.classList.add('active');

  const section = $(`section-${name}`);
  if (section) section.classList.remove('hidden');

  // Lazy render charts
  if (name === 'trends' && !chartsRendered.has('trends')) {
    chartsRendered.add('trends');
    renderTrendCharts();
  }
  if (name === 'sites' && !chartsRendered.has('sites')) {
    chartsRendered.add('sites');
    renderSites(1);
  }
}

// ─── Overview ─────────────────────────────────────────────────────────────────
async function renderOverview() {
  // Date display
  const now = new Date();
  const dateStr = now.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const el = $('today-date-badge');
  if (el) el.textContent = dateStr;

  // Load data
  const [stats, scores] = await Promise.all([
    getDailyStats(),
    getWellnessScores(7),
  ]);

  const todayScore = stats.wellnessScore ?? computeWellnessScore(stats);

  // KPI Ring
  renderKPIRing(todayScore);

  // KPI values
  $('kpi-scroll-time').textContent = formatDuration(stats.totalScrollTime || 0);
  $('kpi-breaks').textContent = stats.breaksTaken || 0;

  const shown = stats.interventionsShown || 0;
  const accepted = stats.interventionsAccepted || 0;
  $('kpi-accept-rate').textContent = shown > 0 ? `${accepted}/${shown}` : '—';
  $('kpi-accept-sub').textContent = shown > 0 ? `${Math.round((accepted / shown) * 100)}% acceptance` : 'no check-ins yet';

  // Trend vs yesterday
  const yesterday = scores[scores.length - 2];
  const yesterdayScore = yesterday?.score ?? null;
  if (yesterdayScore !== null) {
    const diff = todayScore - yesterdayScore;
    const trendEl = $('kpi-trend');
    if (diff > 0) {
      trendEl.textContent = `↑ +${diff} vs yesterday`;
      trendEl.style.color = '#10b981';
    } else if (diff < 0) {
      trendEl.textContent = `↓ ${diff} vs yesterday`;
      trendEl.style.color = '#ef4444';
    } else {
      trendEl.textContent = `= Same as yesterday`;
      trendEl.style.color = '#67e8f9';
    }
  }

  // Wellness chart
  renderWellnessChart(scores);

  // Insight cards
  renderInsightCards(stats, todayScore);
}

function renderKPIRing(score) {
  const KPI_CIRCUMFERENCE = 2 * Math.PI * 33; // r=33
  const fill = $('kpi-ring-fill');
  const num  = $('kpi-score-num');
  const lbl  = $('kpi-score-lbl');

  if (!fill || !num) return;

  const clamped = Math.max(0, Math.min(100, score || 0));
  const offset = KPI_CIRCUMFERENCE - (clamped / 100) * KPI_CIRCUMFERENCE;

  requestAnimationFrame(() => {
    fill.style.strokeDashoffset = offset;
  });

  num.textContent = clamped;
  lbl.textContent = getScoreLabel(clamped).toUpperCase();

  // Gradient color
  const startStop = $('kpi-g-start');
  const endStop   = $('kpi-g-end');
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

// ─── Canvas Chart Utilities ───────────────────────────────────────────────────
function drawLineChart(canvas, data, options = {}) {
  const {
    color = '#7c3aed',
    color2 = '#06b6d4',
    labels = [],
    max = null,
    unit = '',
    gradient = true,
  } = options;

  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  ctx.scale(dpr, dpr);

  const W = rect.width;
  const H = rect.height;
  const PAD = { top: 20, right: 20, bottom: 36, left: 46 };
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;

  ctx.clearRect(0, 0, W, H);

  // Filter null values
  const validData = data.filter((d) => d !== null && d !== undefined);
  const dataMax = max || Math.max(...validData, 10);
  const dataMin = 0;

  const pointX = (i) => PAD.left + (i / (data.length - 1)) * innerW;
  const pointY = (v) => PAD.top + innerH - ((v - dataMin) / (dataMax - dataMin)) * innerH;

  // Grid lines
  const gridCount = 4;
  const cs = getComputedStyle(document.documentElement);
  const gridColor = cs.getPropertyValue('--chart-grid').trim();
  const textColor = cs.getPropertyValue('--chart-text').trim();
  ctx.strokeStyle = gridColor || 'rgba(255,255,255,0.05)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= gridCount; i++) {
    const y = PAD.top + (i / gridCount) * innerH;
    ctx.beginPath();
    ctx.moveTo(PAD.left, y);
    ctx.lineTo(W - PAD.right, y);
    ctx.stroke();

    // Y labels
    const val = Math.round(dataMax - (i / gridCount) * dataMax);
    ctx.fillStyle = textColor || 'rgba(255,255,255,0.25)';
    ctx.font = '9px Inter, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(val + unit, PAD.left - 6, y + 3);
  }

  // Gradient fill
  if (gradient) {
    const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
    const fillAlpha = isDark ? 0.18 : 0.04;

    // Build an rgba stop from any color format (hex or rgb/rgba)
    function toRgba(c, a) {
      if (c.startsWith('#')) {
        const hex = c.replace('#', '');
        const r = parseInt(hex.substring(0,2), 16);
        const g = parseInt(hex.substring(2,4), 16);
        const b = parseInt(hex.substring(4,6), 16);
        return `rgba(${r},${g},${b},${a})`;
      }
      // already rgb/rgba — just swap the alpha
      return c.replace(/rgba?\(([^)]+)\)/, (_, inner) => {
        const parts = inner.split(',').slice(0, 3);
        return `rgba(${parts.join(',')},${a})`;
      });
    }

    const gradFill = ctx.createLinearGradient(0, PAD.top, 0, PAD.top + innerH);
    gradFill.addColorStop(0, toRgba(color, fillAlpha));
    gradFill.addColorStop(1, 'rgba(0,0,0,0)');

    ctx.beginPath();
    const firstValid = data.findIndex((d) => d !== null);
    if (firstValid >= 0) {
      ctx.moveTo(pointX(firstValid), pointY(data[firstValid]));
      for (let i = firstValid + 1; i < data.length; i++) {
        if (data[i] !== null) ctx.lineTo(pointX(i), pointY(data[i]));
      }
      ctx.lineTo(pointX(data.length - 1), PAD.top + innerH);
      ctx.lineTo(pointX(firstValid), PAD.top + innerH);
      ctx.closePath();
      ctx.fillStyle = gradFill;
      ctx.fill();
    }
  }


  // Gradient line
  const lineGrad = ctx.createLinearGradient(PAD.left, 0, W - PAD.right, 0);
  lineGrad.addColorStop(0, color);
  lineGrad.addColorStop(1, color2);

  ctx.beginPath();
  ctx.strokeStyle = lineGrad;
  ctx.lineWidth = 2.5;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  let first = true;
  for (let i = 0; i < data.length; i++) {
    if (data[i] === null) continue;
    if (first) {
      ctx.moveTo(pointX(i), pointY(data[i]));
      first = false;
    } else {
      ctx.lineTo(pointX(i), pointY(data[i]));
    }
  }
  ctx.stroke();

  // Data points
  for (let i = 0; i < data.length; i++) {
    if (data[i] === null) continue;
    ctx.beginPath();
    ctx.arc(pointX(i), pointY(data[i]), 4, 0, Math.PI * 2);
    ctx.fillStyle = i === data.length - 1 ? '#ffffff' : color2;
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.4)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // X labels
  ctx.fillStyle = textColor || 'rgba(255,255,255,0.3)';
  ctx.font = '9px Inter, sans-serif';
  ctx.textAlign = 'center';
  for (let i = 0; i < labels.length; i++) {
    ctx.fillText(labels[i], pointX(i), H - 8);
  }
}

function drawBarChart(canvas, data, options = {}) {
  const { labels = [], color = '#7c3aed', color2 = '#06b6d4', unit = '', max = null } = options;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  ctx.scale(dpr, dpr);

  const W = rect.width;
  const H = rect.height;
  const PAD = { top: 20, right: 20, bottom: 36, left: 46 };
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;

  ctx.clearRect(0, 0, W, H);

  const validData = data.filter((d) => d !== null && d !== undefined);
  const dataMax = max || Math.max(...validData, 1);

  const barW = (innerW / data.length) * 0.55;
  const barGap = (innerW / data.length) * 0.45;
  const barStep = barW + barGap;

  // Grid
  const cs = getComputedStyle(document.documentElement);
  const gridColor = cs.getPropertyValue('--chart-grid').trim();
  const textColor = cs.getPropertyValue('--chart-text').trim();
  ctx.strokeStyle = gridColor || 'rgba(255,255,255,0.05)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = PAD.top + (i / 4) * innerH;
    ctx.beginPath();
    ctx.moveTo(PAD.left, y);
    ctx.lineTo(W - PAD.right, y);
    ctx.stroke();
    ctx.fillStyle = textColor || 'rgba(255,255,255,0.25)';
    ctx.font = '9px Inter, sans-serif';
    ctx.textAlign = 'right';
    const val = Math.round(dataMax - (i / 4) * dataMax);
    ctx.fillText(val + unit, PAD.left - 6, y + 3);
  }

  // Bars
  for (let i = 0; i < data.length; i++) {
    if (data[i] === null) continue;
    const barH = ((data[i] - 0) / (dataMax - 0)) * innerH;
    const x = PAD.left + i * barStep + barGap / 2;
    const y = PAD.top + innerH - barH;

    ctx.beginPath();
    ctx.roundRect(x, y, barW, barH, [4, 4, 0, 0]);
    ctx.fillStyle = color;
    ctx.fill();
  }

  // X labels
  ctx.fillStyle = textColor || 'rgba(255,255,255,0.3)';
  ctx.font = '9px Inter, sans-serif';
  ctx.textAlign = 'center';
  for (let i = 0; i < labels.length; i++) {
    const x = PAD.left + i * barStep + barGap / 2 + barW / 2;
    ctx.fillText(labels[i], x, H - 8);
  }
}

// ─── Wellness Chart ───────────────────────────────────────────────────────────
function renderWellnessChart(scores) {
  const canvas = $('wellness-chart');
  if (!canvas) return;

  const data = scores.map((s) => s.score);
  const labels = scores.map((s) => s.displayDate);

  // Need canvas size
  requestAnimationFrame(() => {
    drawLineChart(canvas, data, {
      color: '#6366f1',
      color2: '#14b8a6',
      labels,
      max: 100,
      gradient: true,
    });
  });
}

// ─── Trend Charts ─────────────────────────────────────────────────────────────
async function renderTrendCharts() {
  const history = await getAllDailyStats(7);
  const labels = history.map((d) => d.displayDate);

  // Scroll time chart
  const scrollCanvas = $('scroll-time-chart');
  if (scrollCanvas) {
    const scrollData = history.map((d) => Math.round((d.totalScrollTime || 0) / 60000));
    requestAnimationFrame(() => {
      drawBarChart(scrollCanvas, scrollData, {
        labels,
        color: '#6366f1',
        unit: 'm',
      });
    });
  }

  // Sessions chart
  const sessionsCanvas = $('sessions-chart');
  if (sessionsCanvas) {
    const sessionsData = history.map((d) => d.sessionsCount || 0);
    requestAnimationFrame(() => {
      drawBarChart(sessionsCanvas, sessionsData, {
        labels,
        color: '#14b8a6',
        unit: '',
      });
    });
  }
}

// ─── Insight Cards ────────────────────────────────────────────────────────────
function renderInsightCards(stats, score) {
  const container = $('insights-cards');
  if (!container) return;

  const insights = generateInsights(stats, score);
  container.innerHTML = '';

  insights.forEach((text) => {
    const iconMatch = text.match(/^(<i[^>]+><\/i>)/);
    const iconHTML = iconMatch ? iconMatch[1] : '<i class="fa-solid fa-star" style="color:#f59e0b"></i>';
    const content = text.replace(/^(<i[^>]+><\/i>)\s*/, '');
    const card = document.createElement('div');
    card.className = 'insight-card';
    card.innerHTML = `<span class="insight-card-icon">${iconHTML}</span><span>${content}</span>`;
    container.appendChild(card);
  });
}

// ─── Per-Site Section ─────────────────────────────────────────────────────────
let currentSiteDays = 1;

async function renderSites(days) {
  if (days === undefined) days = currentSiteDays;
  currentSiteDays = days;

  const container = $('sites-grid');
  const summaryRow = $('sites-summary-row');
  if (!container) return;

  const history = await getAllDailyStats(days);
  const aggregated = {};

  for (const day of history) {
    for (const [host, data] of Object.entries(day.siteStats || {})) {
      if (!aggregated[host]) aggregated[host] = { time: 0, sessions: 0, longestSession: 0 };
      aggregated[host].time += data.time || 0;
      aggregated[host].sessions += data.sessions || 0;
      aggregated[host].longestSession = Math.max(aggregated[host].longestSession, data.longestSession || 0);
    }
  }

  const totalTime = Object.values(aggregated).reduce((s, v) => s + v.time, 0);
  const totalSessions = Object.values(aggregated).reduce((s, v) => s + v.sessions, 0);
  const topSiteEntry = Object.entries(aggregated).sort((a, b) => b[1].time - a[1].time)[0];
  const rangeLabel = days === 1 ? 'Today' : `Last ${days} Days`;

  if (summaryRow) {
    summaryRow.innerHTML = `
      <div class="sites-summary-card">
        <div class="sites-summary-val">${formatDuration(totalTime)}</div>
        <div class="sites-summary-lbl">Total Time &middot; ${rangeLabel}</div>
      </div>
      <div class="sites-summary-card">
        <div class="sites-summary-val">${totalSessions}</div>
        <div class="sites-summary-lbl">Total Sessions</div>
      </div>
      <div class="sites-summary-card">
        <div class="sites-summary-val">${topSiteEntry ? (SITE_META[topSiteEntry[0]]?.name || topSiteEntry[0]) : '&mdash;'}</div>
        <div class="sites-summary-lbl">Most Visited</div>
      </div>
    `;
  }

  if (Object.keys(aggregated).length === 0) {
    container.innerHTML = `
      <div style="grid-column:1/-1;text-align:center;padding:40px;color:var(--text-3)">
        <div style="font-size:36px;margin-bottom:12px">&#x1F4CA;</div>
        <div>No data for this period. Browse tracked sites to see your breakdown.</div>
      </div>
    `;
    return;
  }

  container.innerHTML = '';
  const sorted = Object.entries(aggregated).sort((a, b) => b[1].time - a[1].time);

  for (const [hostname, data] of sorted) {
    const meta = SITE_META[hostname] || { icon: '<i class="fa-solid fa-globe"></i>', name: hostname, color: '#7c3aed' };
    const pct = totalTime > 0 ? Math.round((data.time / totalTime) * 100) : 0;
    const card = document.createElement('div');
    card.className = 'site-card';
    card.dataset.hostname = hostname;
    card.innerHTML = `
      <div class="site-card-header">
        <span class="site-card-fa-icon" style="color:${meta.color}">${meta.icon}</span>
        <div>
          <div class="site-card-name">${meta.name}</div>
          <div style="font-size:10px;color:var(--text-3)">Click for daily history</div>
        </div>
      </div>
      <div class="site-card-stats">
        <div class="site-stat"><div class="site-stat-val">${formatDuration(data.time)}</div><div class="site-stat-lbl">Time</div></div>
        <div class="site-stat"><div class="site-stat-val">${data.sessions}</div><div class="site-stat-lbl">Sessions</div></div>
        <div class="site-stat"><div class="site-stat-val">${formatDuration(data.longestSession)}</div><div class="site-stat-lbl">Longest</div></div>
      </div>
      <div class="site-bar-wrap">
        <div class="site-bar-label"><span>Share of total</span><span>${pct}%</span></div>
        <div class="site-bar-track">
          <div class="site-bar-fill" style="width:${pct}%;background:linear-gradient(90deg,${meta.color}80,${meta.color})"></div>
        </div>
      </div>
    `;
    card.addEventListener('click', () => showSiteDetail(hostname, meta));
    container.appendChild(card);
  }

  // Wire range pills (remove old listeners by replacing with clone trick)
  $$('#sites-range-select .pill').forEach((pill) => {
    const clone = pill.cloneNode(true);
    pill.parentNode.replaceChild(clone, pill);
    clone.addEventListener('click', () => {
      $$('#sites-range-select .pill').forEach((p) => p.classList.remove('active'));
      clone.classList.add('active');
      const dpanel = $('site-detail-panel');
      if (dpanel) dpanel.style.display = 'none';
      $$('.site-card').forEach((c) => c.classList.remove('selected'));
      renderSites(parseInt(clone.dataset.days));
    });
  });

  // Close detail
  const closeBtn = $('site-detail-close');
  if (closeBtn) {
    const clone = closeBtn.cloneNode(true);
    closeBtn.parentNode.replaceChild(clone, closeBtn);
    clone.onclick = () => {
      $('site-detail-panel').style.display = 'none';
      $$('.site-card').forEach((c) => c.classList.remove('selected'));
    };
  }
}

async function showSiteDetail(hostname, meta) {
  $$('.site-card').forEach((c) => c.classList.remove('selected'));
  const sel = document.querySelector(`.site-card[data-hostname="${hostname}"]`);
  if (sel) sel.classList.add('selected');

  const panel = $('site-detail-panel');
  const titleEl = $('site-detail-title');
  const days = currentSiteDays;
  if (titleEl) titleEl.textContent = `${meta.name} \u2014 Daily Time (Last ${days} Day${days > 1 ? 's' : ''})`;
  panel.style.display = 'block';
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  const history = await getAllDailyStats(days);
  const chartData = history.map((d) => Math.round(((d.siteStats?.[hostname]?.time) || 0) / 60000));
  const chartLabels = history.map((d) => d.displayDate);

  const canvas = $('site-detail-chart');
  if (canvas) {
    requestAnimationFrame(() => {
      drawBarChart(canvas, chartData, { labels: chartLabels, color: meta.color, color2: meta.color + '99', unit: 'm' });
    });
  }
}


// ─── Insights Full ────────────────────────────────────────────────────────────
async function renderInsightsFull() {
  const [stats, history] = await Promise.all([
    getDailyStats(),
    getAllDailyStats(7),
  ]);

  const score = stats.wellnessScore ?? computeWellnessScore(stats);
  const container = $('insights-full');
  if (!container) return;

  // Compute weekly averages
  const weeklyAvgScore = Math.round(
    history.filter((d) => d.wellnessScore).reduce((s, d) => s + d.wellnessScore, 0) /
    Math.max(1, history.filter((d) => d.wellnessScore).length)
  );

  const weeklyScrollMin = Math.round(
    history.reduce((s, d) => s + (d.totalScrollTime || 0), 0) / 7 / 60000
  );

  const topSites = Object.entries(stats.siteStats || {})
    .sort((a, b) => (b[1].time || 0) - (a[1].time || 0))
    .slice(0, 3)
    .map(([host]) => (SITE_META[host]?.name || host));

  const acceptRate = stats.interventionsShown > 0
    ? Math.round((stats.interventionsAccepted / stats.interventionsShown) * 100)
    : null;

  container.innerHTML = `
    <div class="insight-full-card">
      <h3><i class="fa-solid fa-calendar-week" style="color:#a78bfa; margin-right: 6px;"></i> This Week</h3>
      <ul>
        <li>Average wellness score: <strong>${weeklyAvgScore || '—'}</strong></li>
        <li>Average daily scroll time: <strong>${weeklyScrollMin} min</strong></li>
        <li>Top sites: <strong>${topSites.join(', ') || 'None tracked yet'}</strong></li>
      </ul>
    </div>
    <div class="insight-full-card">
      <h3><i class="fa-solid fa-bullseye" style="color:#10b981; margin-right: 6px;"></i> Today's Snapshot</h3>
      <ul>
        <li>Wellness score: <strong>${score}</strong> (${getScoreLabel(score)})</li>
        <li>Sessions: <strong>${stats.sessionsCount || 0}</strong></li>
        <li>Breaks taken: <strong>${stats.breaksTaken || 0}</strong></li>
        <li>Longest session: <strong>${formatDuration(stats.longestSession || 0)}</strong></li>
      </ul>
    </div>
    <div class="insight-full-card">
      <h3><i class="fa-solid fa-bell" style="color:#f59e0b; margin-right: 6px;"></i> Intervention Summary</h3>
      <ul>
        <li>Check-ins shown: <strong>${stats.interventionsShown || 0}</strong></li>
        <li>Breaks accepted: <strong>${stats.interventionsAccepted || 0}</strong></li>
        ${acceptRate !== null ? `<li>Acceptance rate: <strong>${acceptRate}%</strong></li>` : ''}
        <li>Focus timers set: <strong>${stats.focusTimersSet || 0}</strong></li>
      </ul>
    </div>
    <div class="insight-full-card">
      <h3><i class="fa-solid fa-lightbulb" style="color:#fcd34d; margin-right: 6px;"></i> Recommendation</h3>
      <p>${getRecommendation(score, stats)}</p>
    </div>
  `;
}

function getRecommendation(score, stats) {
  const scrollMin = Math.round((stats.totalScrollTime || 0) / 60000);
  const breaks = stats.breaksTaken || 0;

  if (score >= 85) return 'Excellent work! Your digital habits are strong. Keep accepting check-in reminders to maintain this score.';
  if (score >= 70 && breaks === 0) return 'Good score, but try taking at least one mindful break when prompted. It can boost your score further.';
  if (score < 50 && scrollMin > 60) return `You spent ${scrollMin} minutes scrolling today. Try to keep daily social media time under 45 minutes for a healthier routine.`;
  if (stats.interventionsDismissed > stats.interventionsAccepted) return 'You\'re dismissing most wellness check-ins. Try accepting just one break tomorrow — even 2 minutes helps!';
  return 'Stay consistent with your break habits and keep sessions under 20 minutes for best results.';
}

// ─── What You Missed — AI Recap Card ─────────────────────────────────────────

async function renderRecapCard() {
  const body    = $('recap-body');
  const badge   = $('recap-badge');
  if (!body) return;

  // Load today's recap data
  const todayKey = new Date().toISOString().split('T')[0];
  const recapData = await new Promise((res) =>
    chrome.storage.local.get('session_recap', (r) => res((r.session_recap || {})[todayKey] || null))
  );

  if (!recapData || Object.keys(recapData).length === 0) {
    body.innerHTML = `
      <div class="recap-empty">
        <div class="recap-empty-icon"><i class="fa-solid fa-satellite-dish"></i></div>
        <div class="recap-empty-title">Nothing captured yet today</div>
        <div class="recap-empty-desc">
          Browse a tracked site (TikTok, Instagram, YouTube…) and MindScroll AI will
          summarize the content you scrolled through right here.
        </div>
      </div>`;
    if (badge) badge.textContent = 'No data yet';
    return;
  }

  const sites = Object.keys(recapData);
  if (badge) badge.textContent = `${sites.length} site${sites.length > 1 ? 's' : ''} today`;

  // Keyword extractor (mirrors analytics.js generateLocalSummary logic)
  const STOPWORDS = new Set([
    'the','a','an','and','or','but','in','on','at','to','for','of','with',
    'is','are','was','were','be','been','being','have','has','had','do',
    'does','did','will','would','could','should','may','might','shall',
    'its','it','this','that','these','those','i','you','he','she','we',
    'they','me','him','her','us','them','my','your','his','our','their',
    'what','which','who','how','when','where','why','if','then','than',
    'so','as','by','from','up','about','into','through','during','here',
    'there','all','both','each','few','more','most','other','some','such',
    'no','not','only','same','than','too','very','just','because','while',
    'although','though','already','also','still','yet','now','get','got',
    'can','like','want','know','said','says','make','made','take','took',
    'new','one','two','three','even','back','over','after','before','off',
    'out','re','de','s','t','ve','ll','d','m','im','dont','ive','thats',
  ]);
  const JUNK_RE = /^(like|share|comment|follow|views?|reply|retweet|repost|save|send|watch|read more|see more|sponsored|promoted|advertisement|just now|\d+[kmb]?\s*(likes?|views?|followers?)|•|\.)+$/i;

  function extractKeywords(texts) {
    const snippets = texts
      .map((t) => t.trim())
      .filter((t) => t.length > 20 && !JUNK_RE.test(t));
    const unique = [...new Set(snippets)];
    const freq = {};
    for (const s of unique) {
      for (const w of s.toLowerCase().replace(/[^a-z0-9\s'-]/g, ' ').split(/\s+/)) {
        const clean = w.replace(/^['-]+|['-]+$/g, '');
        if (clean.length < 3 || STOPWORDS.has(clean)) continue;
        freq[clean] = (freq[clean] || 0) + 1;
      }
    }
    return Object.entries(freq)
      .sort(([, a], [, b]) => b - a)
      .slice(0, 10)
      .map(([w]) => w);
  }

  function getCleanSnippets(texts) {
    return [...new Set(
      texts.map((t) => t.trim()).filter((t) => t.length > 25 && !JUNK_RE.test(t))
    )].slice(0, 5);
  }

  function formatDur(ms) {
    const m = Math.round(ms / 60000);
    if (m < 1) return '<1 min';
    return `${m} min`;
  }

  function doomColor(score) {
    if (score >= 0.7) return '#ef4444';
    if (score >= 0.5) return '#f59e0b';
    return '#10b981';
  }

  const intentLabel = {
    research:      '🔍 Research',
    entertainment: '🎬 Entertainment',
    habitual:      '🔁 Habitual',
    unknown:       '📱 Browsing',
  };

  // Build tab + panel HTML
  let tabsHtml = '<div class="recap-site-tabs">';
  let panelsHtml = '';

  sites.forEach((hostname, i) => {
    const meta    = SITE_META[hostname] || { name: hostname, color: '#94a3b8', icon: '<i class="fa-solid fa-globe"></i>' };
    const recap   = recapData[hostname];
    const keywords = extractKeywords(recap.capturedTexts || []);
    const snippets = getCleanSnippets(recap.capturedTexts || []);
    const doomPct  = Math.round((recap.doomScore || 0) * 100);
    const dur      = formatDur(recap.totalDuration || 0);

    tabsHtml += `
      <button class="recap-site-tab ${i === 0 ? 'active' : ''}" data-site="${hostname}">
        <span class="recap-site-tab-dot" style="background:${meta.color}"></span>
        ${meta.name}
      </button>`;

    const tagsHtml = keywords.length > 0
      ? keywords.map((k) => `<span class="recap-topic-tag">${k}</span>`).join('')
      : '<span style="font-size:11px;color:var(--text-3)">No clear topics detected</span>';

    const snippetsHtml = snippets.length > 0
      ? snippets.map((s) => `
          <div class="recap-snippet">
            <i class="fa-solid fa-quote-left recap-snippet-bullet"></i>
            <span>${s.length > 120 ? s.slice(0, 117) + '…' : s}</span>
          </div>`).join('')
      : `<div style="font-size:12px;color:var(--text-3);padding:6px 0">
          Content details unavailable — text capture may not match this page's layout.
        </div>`;

    panelsHtml += `
      <div class="recap-site-panel ${i === 0 ? '' : 'hidden'}" id="recap-panel-${hostname.replace(/\./g, '-')}">
        <div class="recap-meta-row">
          <span class="recap-meta-chip"><i class="fa-solid fa-clock"></i> ${dur} scrolled</span>
          <span class="recap-meta-chip"><i class="fa-solid fa-tag"></i> ${intentLabel[recap.intent] || '📱 Browsing'}</span>
        </div>
        <div class="recap-topics">${tagsHtml}</div>
        ${snippets.length > 0 ? '<div class="recap-snippets-label">Content seen in your feed</div>' : ''}
        <div class="recap-snippets">${snippetsHtml}</div>
        <div class="recap-doom-row">
          <span class="recap-doom-label">Doom-scroll score</span>
          <div class="recap-doom-bar-track">
            <div class="recap-doom-bar-fill" style="width:${doomPct}%; background:${doomColor(recap.doomScore || 0)}"></div>
          </div>
          <span class="recap-doom-pct">${doomPct}%</span>
        </div>
      </div>`;
  });

  tabsHtml += '</div>';
  body.innerHTML = tabsHtml + panelsHtml;

  // Tab switching
  body.querySelectorAll('.recap-site-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      body.querySelectorAll('.recap-site-tab').forEach((t) => t.classList.remove('active'));
      body.querySelectorAll('.recap-site-panel').forEach((p) => p.classList.add('hidden'));
      tab.classList.add('active');
      const panelId = 'recap-panel-' + tab.dataset.site.replace(/\./g, '-');
      const panel = body.querySelector('#' + panelId);
      if (panel) panel.classList.remove('hidden');
    });
  });
}

// ─── Settings ─────────────────────────────────────────────────────────────────
let pendingSettings = null;

async function renderSettings() {
  const settings = await getSettings();
  pendingSettings = { ...settings };

  // Enabled toggle
  const enabledCb = $('setting-enabled');
  if (enabledCb) {
    enabledCb.checked = settings.enabled !== false;
    enabledCb.addEventListener('change', () => {
      pendingSettings.enabled = enabledCb.checked;
    });
  }

  // Sensitivity
  const sensSlider = $('setting-sensitivity');
  const sensVal = $('sensitivity-val');
  if (sensSlider) {
    sensSlider.value = Math.round((settings.sensitivity || 0.65) * 100);
    sensVal.textContent = sensSlider.value + '%';
    sensSlider.addEventListener('input', () => {
      sensVal.textContent = sensSlider.value + '%';
      pendingSettings.sensitivity = sensSlider.value / 100;
    });
  }

  // Break duration pills
  $$('#break-duration-select .pill').forEach((pill) => {
    pill.classList.remove('active');
    if (parseInt(pill.dataset.val) === settings.breakDurationMinutes) pill.classList.add('active');
    pill.addEventListener('click', () => {
      $$('#break-duration-select .pill').forEach((p) => p.classList.remove('active'));
      pill.classList.add('active');
      pendingSettings.breakDurationMinutes = parseInt(pill.dataset.val);
    });
  });

  // Notifications
  const notifCb = $('setting-notifications');
  if (notifCb) {
    notifCb.checked = settings.notificationsEnabled !== false;
    notifCb.addEventListener('change', () => {
      pendingSettings.notificationsEnabled = notifCb.checked;
    });
  }

  // Site toggles grid
  const sitesGrid = $('settings-sites-grid');
  if (sitesGrid) {
    sitesGrid.innerHTML = '';
    for (const [hostname, meta] of Object.entries(SITE_META)) {
      const isOn = settings.enabledSites?.[hostname] !== false;
      const item = document.createElement('div');
      item.className = `settings-site-item ${isOn ? 'on' : ''}`;
      item.dataset.site = hostname;
      item.innerHTML = `
        <span class="settings-site-fa-icon" style="color:${meta.color}">${meta.icon}</span>
        <span class="settings-site-name">${meta.name}</span>
        <span class="settings-site-dot"></span>
      `;
      item.addEventListener('click', () => {
        item.classList.toggle('on');
        const site = item.dataset.site;
        if (!pendingSettings.enabledSites) pendingSettings.enabledSites = {};
        pendingSettings.enabledSites[site] = item.classList.contains('on');
      });
      sitesGrid.appendChild(item);
    }
  }

  // Save button
  const saveBtn = $('save-settings-btn');
  const saveStatus = $('save-status');
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      await saveSettings(pendingSettings);
      saveStatus.textContent = '✅ Saved!';
      saveStatus.classList.add('visible');
      setTimeout(() => saveStatus.classList.remove('visible'), 2500);
    });
  }
}

// ─── Init ─────────────────────────────────────────────────────────────────────
async function init() {
  await initTheme();

  // Date
  const dateEl = $('overview-date');
  if (dateEl) {
    dateEl.textContent = new Date().toLocaleDateString('en-US', {
      weekday: 'long', month: 'long', day: 'numeric',
    });
  }

  initNav();
  initThemeToggle();

  // Nav section switching also loads per-section data lazily
  $$('.nav-item').forEach((item) => {
    item.addEventListener('click', async () => {
      const section = item.dataset.section;
      if (section === 'sites') { chartsRendered.delete('sites'); await renderSites(); }
      if (section === 'insights') { await renderInsightsFull(); await renderRecapCard(); }
      if (section === 'settings') await renderSettings();
    });
  });

  // Initial render
  await renderOverview();
}

init().catch(console.error);
