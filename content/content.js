/**
 * MindScroll AI — Content Script
 * Self-contained (no ES module imports). Runs on social media pages.
 * Detects doomscrolling patterns and injects the intervention overlay.
 */

(function () {
  'use strict';

  // ─── Guard: prevent double-injection ──────────────────────────────────────
  if (window.__mindscrollActive) return;
  window.__mindscrollActive = true;

  // ─── Site Configuration ────────────────────────────────────────────────────
  const SITE_INFO = {
    'tiktok.com': { name: 'TikTok', emoji: '🎵', color: '#ee1d52' },
    'instagram.com': { name: 'Instagram', emoji: '📸', color: '#e1306c' },
    'facebook.com': { name: 'Facebook', emoji: '👥', color: '#1877f2' },
    'twitter.com': { name: 'X (Twitter)', emoji: '𝕏', color: '#1d9bf0' },
    'x.com': { name: 'X', emoji: '𝕏', color: '#1d9bf0' },
    'youtube.com': { name: 'YouTube', emoji: '▶️', color: '#ff0000' },
    'reddit.com': { name: 'Reddit', emoji: '🤖', color: '#ff4500' },
    'pinterest.com': { name: 'Pinterest', emoji: '📌', color: '#e60023' },
  };

  const hostname = (() => {
    for (const key of Object.keys(SITE_INFO)) {
      if (location.hostname.includes(key)) return key;
    }
    return location.hostname;
  })();

  const siteInfo = SITE_INFO[hostname] || { name: hostname, emoji: '🌐', color: '#7c3aed' };

  // ─── State ────────────────────────────────────────────────────────────────
  const state = {
    startTime: Date.now(),
    lastScrollTime: Date.now(),
    lastScrollY: window.scrollY,
    scrollDistance: 0,
    scrollEvents: [],          // [{time, delta, velocity}]
    capturedTexts: [],         // visible text snapshots for summary
    textHashes: new Set(),     // for repetition detection
    repetitionCount: 0,
    doomScore: 0,
    intent: 'unknown',
    sessionActive: false,
    interventionShown: false,
    dismissedAt: null,
    updateInterval: null,
    textCaptureInterval: null,
    settings: null,
  };

  // ─── Messaging Helpers ─────────────────────────────────────────────────────
  function sendMsg(type, payload = {}) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type, payload }, (response) => {
          if (chrome.runtime.lastError) {
            resolve(null);
          } else {
            resolve(response);
          }
        });
      } catch (e) {
        resolve(null);
      }
    });
  }

  // ─── Signal 1: Scroll Tracker ─────────────────────────────────────────────
  function handleScroll() {
    const now = Date.now();
    const currentY = window.scrollY;
    const delta = Math.abs(currentY - state.lastScrollY);
    const timeDelta = now - state.lastScrollTime;

    if (timeDelta > 0 && delta > 0) {
      const velocity = delta / timeDelta; // px/ms
      state.scrollEvents.push({ time: now, delta, velocity });
      state.scrollDistance += delta;
      // Keep last 30 events
      if (state.scrollEvents.length > 30) state.scrollEvents.shift();
    }

    state.lastScrollY = currentY;
    state.lastScrollTime = now;
  }

  // ─── Signal 2: Content Repetition Detector ────────────────────────────────
  function captureVisibleText() {
    try {
      const visibleElements = document.querySelectorAll(
        'article, [role="article"], [data-testid*="post"], ' +
        '.x-post, .tweet, [data-ad-preview], ' +
        'ytd-rich-item-renderer, .feed-shared-update-v2, ' +
        '[data-story-id], .Post, .entry-content'
      );

      const texts = [];
      for (const el of visibleElements) {
        const rect = el.getBoundingClientRect();
        if (rect.top < window.innerHeight && rect.bottom > 0) {
          const text = el.innerText?.trim() || '';
          if (text.length > 20) {
            texts.push(text.slice(0, 200));
          }
        }
      }

      if (texts.length === 0) {
        // Fallback: capture all visible text
        const bodyText = document.body.innerText?.slice(0, 2000) || '';
        if (bodyText.length > 50) texts.push(bodyText.slice(0, 200));
      }

      // Check for repetition using simple hashing
      let newRepetitions = 0;
      for (const text of texts) {
        const hash = simpleHash(text.slice(0, 100));
        if (state.textHashes.has(hash)) {
          newRepetitions++;
        } else {
          state.textHashes.add(hash);
          state.capturedTexts.push(text.slice(0, 100));
          if (state.capturedTexts.length > 20) state.capturedTexts.shift();
        }
      }

      if (newRepetitions > 0) {
        state.repetitionCount += newRepetitions;
      }
    } catch (e) {
      // Silent fail — page structure may vary
    }
  }

  function simpleHash(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
    }
    return hash;
  }

  // ─── Signal 3: Scroll Velocity Score ─────────────────────────────────────
  function computeScrollVelocityScore() {
    if (state.scrollEvents.length < 3) return 0;
    const recent = state.scrollEvents.slice(-10);
    const avgVelocity = recent.reduce((s, e) => s + e.velocity, 0) / recent.length;
    // Normalize: > 3 px/ms = frantic scrolling (score 1.0)
    return Math.min(1.0, avgVelocity / 3.0);
  }

  // ─── Signal 4: Time Score ─────────────────────────────────────────────────
  function computeTimeScore() {
    const elapsed = (Date.now() - state.startTime) / 1000 / 60; // minutes
    if (elapsed < 5) return 0;
    if (elapsed < 10) return 0.2;
    if (elapsed < 20) return 0.4;
    if (elapsed < 30) return 0.6;
    if (elapsed < 45) return 0.8;
    return 1.0;
  }

  // ─── Signal 5: Temporal Risk (time of day) ────────────────────────────────
  function computeTemporalScore() {
    const hour = new Date().getHours();
    // Late night (22-02) and early morning (05-07) = higher risk
    if (hour >= 22 || hour < 2) return 1.0;
    if (hour >= 2 && hour < 6) return 0.8;
    if (hour >= 6 && hour < 8) return 0.5;
    if (hour >= 13 && hour < 15) return 0.3; // post-lunch dip
    return 0.2;
  }

  // ─── Signal 6: Repetition Score ───────────────────────────────────────────
  function computeRepetitionScore() {
    const totalSeen = state.textHashes.size + state.repetitionCount;
    if (totalSeen === 0) return 0;
    const repetitionRate = state.repetitionCount / totalSeen;
    return Math.min(1.0, repetitionRate * 2);
  }

  // ─── Intent Classifier ───────────────────────────────────────────────────
  function classifyIntent() {
    const url = location.href.toLowerCase();
    const searchIndicators = ['search', 'query', 'q=', 's=', 'find', 'explore'];
    const isSearching = searchIndicators.some((ind) => url.includes(ind));

    const timeScore = computeTimeScore();
    const velocityScore = computeScrollVelocityScore();
    const repetitionScore = computeRepetitionScore();

    if (isSearching && timeScore < 0.4) return 'research';
    if (velocityScore > 0.6 && repetitionScore > 0.4 && timeScore > 0.5) return 'habitual';
    if (timeScore < 0.3 && velocityScore < 0.4) return 'entertainment';
    if (timeScore > 0.6 || repetitionScore > 0.5) return 'habitual';
    return 'entertainment';
  }

  // ─── Doom Score Computation ───────────────────────────────────────────────
  function computeDoomScore() {
    const weights = {
      time: 0.25,
      velocity: 0.20,
      repetition: 0.20,
      sessionLength: 0.20,
      temporal: 0.15,
    };

    const timeScore = computeTimeScore();
    const velocityScore = computeScrollVelocityScore();
    const repetitionScore = computeRepetitionScore();
    const temporalScore = computeTemporalScore();

    // Session length (using scroll distance as proxy)
    const distanceMB = state.scrollDistance / 10000; // normalized
    const sessionLengthScore = Math.min(1.0, distanceMB / 50);

    const score =
      timeScore * weights.time +
      velocityScore * weights.velocity +
      repetitionScore * weights.repetition +
      sessionLengthScore * weights.sessionLength +
      temporalScore * weights.temporal;

    return Math.min(1.0, score);
  }

  // ─── Cooldown check ───────────────────────────────────────────────────────
  function isInCooldown() {
    if (!state.dismissedAt) return false;
    const cooldownMs = 10 * 60 * 1000; // 10 minutes
    return Date.now() - state.dismissedAt < cooldownMs;
  }

  // ─── Main Update Loop ─────────────────────────────────────────────────────
  async function updateLoop() {
    if (!state.sessionActive) return;

    state.doomScore = computeDoomScore();
    state.intent = classifyIntent();

    const response = await sendMsg('SESSION_UPDATE', {
      scrollDistance: state.scrollDistance,
      scrollVelocityAvg: computeScrollVelocityScore(),
      doomScore: state.doomScore,
      capturedTexts: state.capturedTexts,
      intent: state.intent,
    });

    if (!response) return;

    const shouldIntervene = response.shouldIntervene && !isInCooldown() && !state.interventionShown;

    if (shouldIntervene) {
      showIntervention(response.sessionDuration);
    }
  }

  // ─── Session Lifecycle ────────────────────────────────────────────────────
  async function startSession() {
    if (state.sessionActive) return;

    const response = await sendMsg('SESSION_START', { hostname });
    if (!response || !response.ok) return;

    state.sessionActive = true;
    state.startTime = Date.now();

    // Scroll listener
    window.addEventListener('scroll', handleScroll, { passive: true });

    // Update loop every 15 seconds
    state.updateInterval = setInterval(updateLoop, 15000);

    // Content capture every 30 seconds
    state.textCaptureInterval = setInterval(captureVisibleText, 30000);

    // Initial capture after 5 seconds
    setTimeout(captureVisibleText, 5000);
  }

  async function endSession() {
    if (!state.sessionActive) return;
    state.sessionActive = false;

    clearInterval(state.updateInterval);
    clearInterval(state.textCaptureInterval);
    window.removeEventListener('scroll', handleScroll);

    await sendMsg('SESSION_END', {});
  }

  // ─── Intervention Overlay ─────────────────────────────────────────────────
  function formatDuration(ms) {
    const min = Math.floor(ms / 60000);
    const sec = Math.floor((ms % 60000) / 1000);
    if (min > 0) return `${min}m ${sec}s`;
    return `${sec}s`;
  }

  function showIntervention(sessionDuration) {
    if (state.interventionShown) return;
    if (document.getElementById('mindscroll-intervention')) return;

    state.interventionShown = true;
    sendMsg('INTERVENTION_SHOWN', { hostname });

    const elapsed = formatDuration(sessionDuration || Date.now() - state.startTime);
    const intentLabels = {
      research: '🔍 Research Mode',
      entertainment: '🎭 Entertainment Mode',
      habitual: '🌀 Habitual Scrolling',
      unknown: '📱 Scrolling Session',
    };
    const intentLabel = intentLabels[state.intent] || intentLabels.unknown;

    const scorePercent = Math.round(state.doomScore * 100);

    const overlay = document.createElement('div');
    overlay.id = 'mindscroll-intervention';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-label', 'MindScroll AI Wellness Check');

    overlay.innerHTML = `
      <div class="ms-card" id="ms-card">
        <div class="ms-header">
          <div class="ms-logo">
            <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" class="ms-brain-icon">
              <circle cx="16" cy="16" r="14" fill="url(#msGrad)"/>
              <path d="M10 14c0-3.3 2.7-6 6-6s6 2.7 6 6c0 1.5-.6 2.9-1.5 3.9L22 20h-3l-1-1.5c-.6.3-1.3.5-2 .5s-1.4-.2-2-.5L13 20h-3l1.5-2.1C10.6 16.9 10 15.5 10 14z" fill="white" opacity="0.9"/>
              <path d="M14 22h4l-1 3h-2l-1-3z" fill="white" opacity="0.7"/>
              <defs>
                <linearGradient id="msGrad" x1="0" y1="0" x2="32" y2="32">
                  <stop offset="0%" stop-color="#7c3aed"/>
                  <stop offset="100%" stop-color="#06b6d4"/>
                </linearGradient>
              </defs>
            </svg>
          </div>
          <div class="ms-title-group">
            <div class="ms-title">MindScroll AI</div>
            <div class="ms-subtitle">Wellness Check-In</div>
          </div>
          <button class="ms-close" id="ms-dismiss" aria-label="Dismiss">✕</button>
        </div>

        <div class="ms-body">
          <div class="ms-stats-row">
            <div class="ms-stat">
              <span class="ms-stat-value">${elapsed}</span>
              <span class="ms-stat-label">Time scrolling</span>
            </div>
            <div class="ms-stat-divider"></div>
            <div class="ms-stat">
              <span class="ms-stat-value">${intentLabel}</span>
              <span class="ms-stat-label">Detected intent</span>
            </div>
            <div class="ms-stat-divider"></div>
            <div class="ms-stat">
              <span class="ms-stat-value ms-score-value" style="color: ${scorePercent > 70 ? '#ef4444' : '#f59e0b'}">${scorePercent}%</span>
              <span class="ms-stat-label">Doom score</span>
            </div>
          </div>

          <div class="ms-message">
            <p class="ms-message-text" id="ms-message-text">
              ${getPersonalizedMessage(state.intent, elapsed)}
            </p>
          </div>

          <div class="ms-actions">
            <button class="ms-btn ms-btn-primary" id="ms-take-break">
              <span class="ms-btn-icon">🧘</span>
              <span class="ms-btn-content">
                <span class="ms-btn-label">Take a Break</span>
                <span class="ms-btn-desc">5 min mindful pause</span>
              </span>
            </button>
            <button class="ms-btn ms-btn-secondary" id="ms-summarize">
              <span class="ms-btn-icon">📋</span>
              <span class="ms-btn-content">
                <span class="ms-btn-label">Summarize Session</span>
                <span class="ms-btn-desc">What did I miss?</span>
              </span>
            </button>
            <button class="ms-btn ms-btn-tertiary" id="ms-focus-timer">
              <span class="ms-btn-icon">⏱️</span>
              <span class="ms-btn-content">
                <span class="ms-btn-label">Set Focus Timer</span>
                <span class="ms-btn-desc">Return in 30 min</span>
              </span>
            </button>
          </div>
        </div>

        <div class="ms-summary-panel" id="ms-summary-panel" style="display:none;">
          <div class="ms-summary-header">📋 Session Summary</div>
          <div class="ms-summary-content" id="ms-summary-content">Generating summary…</div>
          <button class="ms-summary-close" id="ms-summary-back">← Back</button>
        </div>

        <div class="ms-break-panel" id="ms-break-panel" style="display:none;">
          <div class="ms-break-icon">🧘</div>
          <div class="ms-break-title">Take a breath</div>
          <div class="ms-break-countdown" id="ms-break-countdown">5:00</div>
          <div class="ms-break-msg">Step away and return refreshed.</div>
          <button class="ms-break-end" id="ms-break-end">End break early</button>
        </div>

        <div class="ms-focus-panel" id="ms-focus-panel" style="display:none;">
          <div class="ms-focus-title">⏱️ Set a Return Timer</div>
          <div class="ms-focus-options">
            <button class="ms-focus-opt" data-minutes="15">15 min</button>
            <button class="ms-focus-opt" data-minutes="30">30 min</button>
            <button class="ms-focus-opt" data-minutes="60">1 hour</button>
          </div>
          <div class="ms-focus-msg">We'll remind you when it's time to return.</div>
          <button class="ms-focus-back" id="ms-focus-back">← Back</button>
        </div>

        <div class="ms-footer">
          <span class="ms-footer-text">You're in control • </span>
          <a class="ms-footer-link" id="ms-open-dashboard">Open Dashboard</a>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    // Animate in
    requestAnimationFrame(() => {
      overlay.classList.add('ms-visible');
    });

    bindInterventionEvents(overlay);
  }

  function getPersonalizedMessage(intent, elapsed) {
    const messages = {
      habitual: [
        `You've been scrolling for <strong>${elapsed}</strong> — this looks like a habit loop. Your mind deserves better content.`,
        `<strong>${elapsed}</strong> of habitual scrolling detected. Break the loop — what would you rather be doing right now?`,
      ],
      entertainment: [
        `<strong>${elapsed}</strong> of entertainment scrolling. You've had your fun — consider a mindful pause!`,
        `Enjoying yourself? You've been at it for <strong>${elapsed}</strong>. A short break will make the next session feel fresher.`,
      ],
      research: [
        `You've been researching for <strong>${elapsed}</strong>. Make sure you're finding what you need — not just scrolling.`,
        `<strong>${elapsed}</strong> in research mode. Have you found what you were looking for?`,
      ],
      unknown: [
        `You've been scrolling ${siteInfo.name} for <strong>${elapsed}</strong>. How are you feeling?`,
        `<strong>${elapsed}</strong> on ${siteInfo.name}. A mindful moment could do you good!`,
      ],
    };
    const pool = messages[intent] || messages.unknown;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  function bindInterventionEvents(overlay) {
    const card = overlay.querySelector('#ms-card');
    const summaryPanel = overlay.querySelector('#ms-summary-panel');
    const breakPanel = overlay.querySelector('#ms-break-panel');
    const focusPanel = overlay.querySelector('#ms-focus-panel');

    // Dismiss
    overlay.querySelector('#ms-dismiss').addEventListener('click', () => {
      dismissIntervention(overlay);
    });

    // Take a break
    overlay.querySelector('#ms-take-break').addEventListener('click', () => {
      sendMsg('INTERVENTION_ACCEPTED', { action: 'break' });
      showBreakPanel(breakPanel, overlay);
    });

    // Summarize session
    overlay.querySelector('#ms-summarize').addEventListener('click', async () => {
      sendMsg('INTERVENTION_ACCEPTED', { action: 'summarize' });
      summaryPanel.style.display = 'block';
      card.querySelector('.ms-body').style.display = 'none';

      const response = await sendMsg('GET_SESSION_SUMMARY', {});
      const content = overlay.querySelector('#ms-summary-content');
      if (response?.summary) {
        content.innerHTML = response.summary
          .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
          .replace(/_(.*?)_/g, '<em>$1</em>')
          .replace(/^• /gm, '<br>• ')
          .replace(/\n/g, '<br>');
      } else {
        content.innerHTML = '✅ You\'re all caught up! Nothing critical missed.';
      }
    });

    overlay.querySelector('#ms-summary-back').addEventListener('click', () => {
      summaryPanel.style.display = 'none';
      card.querySelector('.ms-body').style.display = 'block';
    });

    // Focus timer
    overlay.querySelector('#ms-focus-timer').addEventListener('click', () => {
      focusPanel.style.display = 'block';
      card.querySelector('.ms-body').style.display = 'none';
    });

    overlay.querySelector('#ms-focus-back').addEventListener('click', () => {
      focusPanel.style.display = 'none';
      card.querySelector('.ms-body').style.display = 'block';
    });

    overlay.querySelectorAll('.ms-focus-opt').forEach((btn) => {
      btn.addEventListener('click', () => {
        const minutes = parseInt(btn.dataset.minutes);
        sendMsg('INTERVENTION_ACCEPTED', { action: 'focus', minutes });
        const msg = overlay.querySelector('#ms-message-text');
        focusPanel.innerHTML = `
          <div class="ms-focus-confirmed">
            <div class="ms-focus-check">✅</div>
            <div class="ms-focus-set-msg">Focus timer set for <strong>${minutes} minutes</strong>.<br>We'll notify you when it's time to return!</div>
          </div>
        `;
        setTimeout(() => dismissIntervention(overlay), 2500);
      });
    });

    // Open dashboard
    overlay.querySelector('#ms-open-dashboard').addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'OPEN_DASHBOARD' });
      window.open(chrome.runtime.getURL('dashboard/dashboard.html'), '_blank');
      dismissIntervention(overlay);
    });
  }

  function showBreakPanel(breakPanel, overlay) {
    const card = overlay.querySelector('#ms-card');
    card.querySelector('.ms-body').style.display = 'none';
    breakPanel.style.display = 'flex';

    let remainingSeconds = 5 * 60;
    const countdownEl = overlay.querySelector('#ms-break-countdown');

    const timer = setInterval(() => {
      remainingSeconds--;
      const m = Math.floor(remainingSeconds / 60);
      const s = remainingSeconds % 60;
      countdownEl.textContent = `${m}:${s.toString().padStart(2, '0')}`;
      if (remainingSeconds <= 0) {
        clearInterval(timer);
        countdownEl.textContent = 'Done!';
        setTimeout(() => dismissIntervention(overlay), 1000);
      }
    }, 1000);

    overlay.querySelector('#ms-break-end').addEventListener('click', () => {
      clearInterval(timer);
      dismissIntervention(overlay);
    });
  }

  function dismissIntervention(overlay) {
    state.dismissedAt = Date.now();
    state.interventionShown = false;
    sendMsg('INTERVENTION_DISMISSED', {});
    overlay.classList.remove('ms-visible');
    setTimeout(() => {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }, 400);
  }

  // ─── Visibility / Page Lifecycle ──────────────────────────────────────────
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      endSession();
    } else {
      startSession();
    }
  });

  window.addEventListener('beforeunload', () => {
    endSession();
  });

  // ─── Initialize ───────────────────────────────────────────────────────────
  startSession();
})();
