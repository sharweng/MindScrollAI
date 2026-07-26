/**
 * MindScroll AI — Content Script
 * Self-contained (no ES module imports). Runs on social media pages.
 * Detects doomscrolling patterns and injects the intervention overlay.
 */

(function () {
  'use strict';

  // ─── Guard: prevent double-injection, but allow re-injection after extension reload ──
  try {
    const currentRuntimeId = chrome.runtime.id;
    if (window.__mindscrollRuntimeId === currentRuntimeId && window.__mindscrollActive) return;
    window.__mindscrollRuntimeId = currentRuntimeId;
    window.__mindscrollActive = true;
  } catch (e) {
    return; // chrome.runtime not available
  }

  // ─── Site Configuration ────────────────────────────────────────────────────
  const SITE_INFO = {
    'tiktok.com':    { name: 'TikTok',    icon: 'fa-brands fa-tiktok',    color: '#ee1d52' },
    'instagram.com': { name: 'Instagram', icon: 'fa-brands fa-instagram', color: '#e1306c' },
    'facebook.com':  { name: 'Facebook',  icon: 'fa-brands fa-facebook',  color: '#1877f2' },
    'x.com':         { name: 'X',         icon: 'fa-brands fa-x-twitter', color: '#1d9bf0' },
    'youtube.com':   { name: 'YouTube',   icon: 'fa-brands fa-youtube',   color: '#ff0000' },
    'reddit.com':    { name: 'Reddit',    icon: 'fa-brands fa-reddit',    color: '#ff4500' },
    'pinterest.com': { name: 'Pinterest', icon: 'fa-brands fa-pinterest', color: '#e60023' },
  };

  const hostname = (() => {
    for (const key of Object.keys(SITE_INFO)) {
      if (location.hostname.includes(key)) return key;
    }
    return location.hostname;
  })();

  const siteInfo = SITE_INFO[hostname] || { name: hostname, icon: 'fa-solid fa-globe', color: '#7c3aed' };

  // ─── Path Detection Helpers ───────────────────────────────────────────────

  /**
   * Returns true if current path is a messaging/DM path that should NOT be tracked.
   * instagram.com/direct/*, facebook.com/messages/*
   */
  function isExcludedPath() {
    const path = location.pathname.toLowerCase();
    if (hostname === 'instagram.com' && path.startsWith('/direct')) return true;
    if (hostname === 'facebook.com' && (
      path.startsWith('/messages') ||
      path.startsWith('/marketplace') // not a feed
    )) return true;
    return false;
  }

  /**
   * Returns true if current path is a short-form video feed (Reels / Shorts).
   * These are treated as "active scrolling" even if the window doesn't scroll.
   */
  function isReelsOrShortsPath() {
    const path = location.pathname.toLowerCase();
    if (hostname === 'instagram.com' && path.startsWith('/reels')) return true;
    if (hostname === 'facebook.com' && path.startsWith('/reels')) return true;
    if (hostname === 'youtube.com' && path.startsWith('/shorts')) return true;
    return false;
  }

  // ─── State ────────────────────────────────────────────────────────────────
  const state = {
    // ── Timer: accumulated across hide/show cycles ──
    accumulatedMs: 0,       // total elapsed ms from all past visible periods
    periodStart: null,      // wall-clock start of the CURRENT visible period (null when hidden)
    tabSwitchCount: 0,      // how many times the user hid + restored this tab (evasion metric)

    // ── Scroll tracking ──
    lastScrollTime: Date.now(),
    lastScrollY: window.scrollY,
    scrollDistance: 0,
    scrollEvents: [],        // [{time, delta, velocity}]

    // ── Content analysis ──
    capturedTexts: [],
    textHashes: new Set(),
    repetitionCount: 0,

    // ── Scoring ──
    doomScore: 0,
    intent: 'unknown',
    intentBreakdown: null,   // structured signal scores for the explainer UI

    // ── Session lifecycle ──
    sessionActive: false,
    interventionShown: false,
    dismissedAt: null,
    updateInterval: null,
    textCaptureInterval: null,
    settings: null,

    // ── Path-aware mode ──
    isReelsMode: false,      // true when on reels/shorts path
    reelsVideoCount: 0,      // count of videos observed (used as scroll proxy)

    // ── SPA cleanup ──
    reelsObserver: null,     // IntersectionObserver for reels video elements
  };

  // ─── Elapsed Time Helpers ─────────────────────────────────────────────────

  /** Total session time = past accumulated periods + current visible period */
  function getTotalElapsed() {
    const currentPeriod = state.periodStart ? (Date.now() - state.periodStart) : 0;
    return state.accumulatedMs + currentPeriod;
  }

  /** Called when tab becomes hidden: freeze the clock */
  function pauseTimer() {
    if (state.periodStart !== null) {
      state.accumulatedMs += Date.now() - state.periodStart;
      state.periodStart = null;
    }
  }

  /** Called when tab becomes visible: resume the clock */
  function resumeTimer() {
    state.periodStart = Date.now();
  }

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

  // ─── Signal 1b: Reels / Shorts Video Transition Detector ─────────────────
  // Since reels don't scroll the window, we use IntersectionObserver to detect
  // when new videos enter view. Each video transition ≈ 800px equivalent scroll.
  function setupReelsObserver() {
    if (state.reelsObserver) {
      state.reelsObserver.disconnect();
      state.reelsObserver = null;
    }

    const videoSelectors = [
      // YouTube Shorts
      'ytd-reel-video-renderer video',
      'ytd-shorts video',
      // Instagram Reels
      'video[playsinline]',
      // Facebook Reels
      'div[data-pagelet*="Reel"] video',
      'video',
    ];

    const observedVideos = new WeakSet();

    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting && !observedVideos.has(entry.target)) {
          observedVideos.add(entry.target);
          state.reelsVideoCount++;
          // Treat each new reel/short video as ~800px of equivalent scroll
          const scrollEquiv = 800;
          const now = Date.now();
          state.scrollEvents.push({ time: now, delta: scrollEquiv, velocity: 1.2 });
          state.scrollDistance += scrollEquiv;
          if (state.scrollEvents.length > 30) state.scrollEvents.shift();
        }
      }
    }, { threshold: 0.6 }); // 60% visible = "watched"

    state.reelsObserver = observer;

    // Observe all current video elements
    function observeVideos() {
      const selector = hostname === 'youtube.com'
        ? 'ytd-reel-video-renderer video, ytd-shorts video, video'
        : 'video';
      document.querySelectorAll(selector).forEach((el) => observer.observe(el));
    }

    observeVideos();

    // Re-observe as new videos load (SPA lazy loads them)
    const mutObs = new MutationObserver(() => observeVideos());
    mutObs.observe(document.body, { childList: true, subtree: true });

    return () => {
      observer.disconnect();
      mutObs.disconnect();
    };
  }

  // ─── Signal 2: Content Repetition Detector ────────────────────────────────
  function captureVisibleText() {
    try {
      // Platform-specific selectors that target actual post/caption text
      const SELECTORS = {
        'facebook.com': [
          '[data-ad-preview="message"]',
          'div[dir="auto"] > span',          // post body
          '[data-testid="post_message"] span',
          '.xdj266r span',                   // newer FB class
          'h4 + div span',                   // status updates
        ],
        'instagram.com': [
          'article h1',                      // caption on post page
          '._a9zs span',                     // feed caption
          '._aacl._aaco._aacu span',
          'span[class*="x193iq5w"]',
          'div[class*="Caption"] span',
        ],
        'tiktok.com': [
          '[data-e2e="video-desc"]',
          '.tiktok-j2DY65-SpanText',
          'h1[data-e2e]',
          'span[class*="tiktok"] p',
        ],
        'youtube.com': [
          '#video-title',                    // Shorts / recommended
          'ytd-rich-grid-media h3',
          'ytd-reel-video-renderer h3',
          '#title yt-formatted-string',
          '.title.ytd-reel-item-renderer',
        ],
        'x.com': [
          '[data-testid="tweetText"] span',
          'article div[lang] span',
        ],
        'reddit.com': [
          'h3.Post__title',
          '[data-testid="post-container"] h3',
          'div[data-click-id="text"] p',
          'shreddit-post h1',
        ],
        'pinterest.com': [
          '[data-test-id="pinrep-description"]',
          'h1[data-test-id]',
          '.lH2 div span',
        ],
      };

      // Junk words to skip — UI chrome, not content
      const JUNK_PATTERN = /^(like|share|comment|follow|views?|reply|retweet|repost|save|send|watch|read more|see more|translation|translate|load|loading|advertisement|sponsored|promoted|suggest|suggested|follow us|subscribe|notification|turn on|all reactions?|emoji|report|\d+[kmb]?\s*(likes?|comments?|shares?|views?|followers?)|just now|\d+ (min|hr|day|week|month|year)s? ago|•|\.|\.\.\.)+$/i;

      const sels = SELECTORS[hostname] || ['article', '[role="article"]', '[data-testid*="post"]'];
      const elements = document.querySelectorAll(sels.join(', '));

      const texts = [];
      for (const el of elements) {
        const rect = el.getBoundingClientRect();
        // Only capture what's actually visible in the viewport
        if (rect.top > window.innerHeight + 200 || rect.bottom < -200) continue;
        const raw = (el.innerText || el.textContent || '').trim();
        // Filter junk and too-short strings
        if (raw.length < 20 || JUNK_PATTERN.test(raw)) continue;
        texts.push(raw.slice(0, 250));
      }

      // Fallback: generic visible text if selectors found nothing
      if (texts.length === 0) {
        document.querySelectorAll('article, [role="article"], p').forEach((el) => {
          const rect = el.getBoundingClientRect();
          if (rect.top >= 0 && rect.bottom <= window.innerHeight) {
            const raw = (el.innerText || '').trim();
            if (raw.length > 30 && !JUNK_PATTERN.test(raw)) texts.push(raw.slice(0, 250));
          }
        });
      }

      let newRepetitions = 0;
      for (const text of texts) {
        const hash = simpleHash(text.slice(0, 120));
        if (state.textHashes.has(hash)) {
          newRepetitions++;
        } else {
          state.textHashes.add(hash);
          state.capturedTexts.push(text);
          if (state.capturedTexts.length > 30) state.capturedTexts.shift();
        }
      }

      if (newRepetitions > 0) state.repetitionCount += newRepetitions;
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
    if (state.scrollEvents.length === 0) return 0;
    const recent = state.scrollEvents.slice(-10);
    const avgVelocity = recent.reduce((s, e) => s + e.velocity, 0) / recent.length;
    // Normalize: > 2 px/ms = fast scrolling (score 1.0)
    return Math.min(1.0, avgVelocity / 2.0);
  }

  // ─── Signal 4: Time Score ─────────────────────────────────────────────────
  // Uses getTotalElapsed() — never resets on tab switch.
  // More aggressive scale: 8 min = 0.4, 12 min = 0.65 (crosses threshold alone)
  function computeTimeScore() {
    const elapsed = getTotalElapsed() / 1000 / 60; // minutes
    if (elapsed < 3)  return 0;
    if (elapsed < 5)  return 0.15;
    if (elapsed < 8)  return 0.35;
    if (elapsed < 12) return 0.60;
    if (elapsed < 18) return 0.75;
    if (elapsed < 25) return 0.88;
    return 1.0;
  }

  // ─── Signal 5: Temporal Risk (time of day) ────────────────────────────────
  function computeTemporalScore() {
    const hour = new Date().getHours();
    if (hour >= 22 || hour < 2) return 1.0;
    if (hour >= 2 && hour < 6)  return 0.8;
    if (hour >= 6 && hour < 8)  return 0.5;
    if (hour >= 13 && hour < 15) return 0.3;
    return 0.2;
  }

  // ─── Signal 6: Repetition Score ───────────────────────────────────────────
  function computeRepetitionScore() {
    const totalSeen = state.textHashes.size + state.repetitionCount;
    if (totalSeen === 0) return 0;
    const repetitionRate = state.repetitionCount / totalSeen;
    return Math.min(1.0, repetitionRate * 2);
  }

  // ─── Intent Classifier ────────────────────────────────────────────────────
  /**
   * Classifies the user's current scrolling intent and returns structured
   * breakdown data for both the session tracking and the explainer UI.
   *
   * Classification logic:
   *  1. URL contains search indicators (search, q=, find, explore) + low time → "research"
   *  2. High velocity (>0.6) + high repetition (>0.4) + significant time (>0.5) → "habitual"
   *  3. High time (>0.6) OR high repetition (>0.5) → "habitual"
   *  4. Reels/Shorts mode always → "habitual" (by design: mindless short video = habitual)
   *  5. Otherwise → "entertainment"
   */
  function classifyIntent() {
    const url = location.href.toLowerCase();
    const searchIndicators = ['search', 'query', 'q=', 's=', 'find', 'explore'];
    const isSearching = searchIndicators.some((ind) => url.includes(ind));

    const timeScore       = computeTimeScore();
    const velocityScore   = computeScrollVelocityScore();
    const repetitionScore = computeRepetitionScore();
    const temporalScore   = computeTemporalScore();

    let intent;
    let reason;

    if (state.isReelsMode) {
      intent = 'habitual';
      reason = 'Short-form video feed detected (Reels/Shorts) — mindless auto-play loop';
    } else if (isSearching && timeScore < 0.4) {
      intent = 'research';
      reason = 'URL contains search indicators and session is still short';
    } else if (velocityScore > 0.6 && repetitionScore > 0.4 && timeScore > 0.5) {
      intent = 'habitual';
      reason = 'High scroll velocity + repeated content + extended time';
    } else if (timeScore > 0.6 || repetitionScore > 0.5) {
      intent = 'habitual';
      reason = timeScore > 0.6 ? 'Extended session duration' : 'High content repetition rate';
    } else if (timeScore < 0.3 && velocityScore < 0.4) {
      intent = 'entertainment';
      reason = 'Short session with moderate scroll speed';
    } else {
      intent = 'entertainment';
      reason = 'No strong habitual or research signals detected';
    }

    // Store structured breakdown for the explainer UI
    state.intentBreakdown = {
      intent,
      reason,
      signals: [
        { label: 'Time on page',      value: timeScore,       pct: Math.round(timeScore * 100),       icon: 'fa-clock',          color: timeScore > 0.6 ? '#ef4444' : '#f59e0b' },
        { label: 'Scroll velocity',   value: velocityScore,   pct: Math.round(velocityScore * 100),   icon: 'fa-gauge-high',     color: velocityScore > 0.6 ? '#ef4444' : '#06b6d4' },
        { label: 'Content repetition',value: repetitionScore, pct: Math.round(repetitionScore * 100), icon: 'fa-rotate',         color: repetitionScore > 0.5 ? '#ef4444' : '#a78bfa' },
        { label: 'Temporal risk',     value: temporalScore,   pct: Math.round(temporalScore * 100),   icon: 'fa-moon',           color: temporalScore > 0.7 ? '#ef4444' : '#818cf8' },
        { label: 'Reels / Shorts',    value: state.isReelsMode ? 1.0 : 0, pct: state.isReelsMode ? 100 : 0, icon: 'fa-film', color: state.isReelsMode ? '#ef4444' : '#6b7280' },
      ],
      tabSwitchCount: state.tabSwitchCount,
      isSearching,
    };

    return intent;
  }

  // ─── Doom Score Computation ───────────────────────────────────────────────
  function computeDoomScore() {
    const weights = {
      time: 0.40,
      velocity: 0.20,
      repetition: 0.15,
      sessionLength: 0.15,
      temporal: 0.10,
    };

    const timeScore         = computeTimeScore();
    const velocityScore     = computeScrollVelocityScore();
    const repetitionScore   = computeRepetitionScore();
    const temporalScore     = computeTemporalScore();
    const sessionLengthScore = Math.min(1.0, state.scrollDistance / 30000);

    let score =
      timeScore         * weights.time +
      velocityScore     * weights.velocity +
      repetitionScore   * weights.repetition +
      sessionLengthScore * weights.sessionLength +
      temporalScore     * weights.temporal;

    // Boost doom score for reels/shorts: passive auto-play is a strong signal
    if (state.isReelsMode) {
      score = Math.min(1.0, score + 0.15);
    }

    // Small evasion penalty: each tab-switch attempt adds a tiny signal
    if (state.tabSwitchCount >= 3) {
      score = Math.min(1.0, score + Math.min(0.10, state.tabSwitchCount * 0.02));
    }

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
    // KEY FIX: If the tab is hidden (background), do NOT send SESSION_UPDATE.
    // Sending it would cause the SW to set isPaused = false and un-pause the timer,
    // defeating the tab-switch pause logic.
    if (document.hidden) return;

    state.doomScore = computeDoomScore();
    state.intent    = classifyIntent();
    const elapsedMs = getTotalElapsed();

    const response = await sendMsg('SESSION_UPDATE', {
      hostname,
      elapsedMs,
      scrollDistance: state.scrollDistance,
      scrollVelocityAvg: computeScrollVelocityScore(),
      doomScore: state.doomScore,
      capturedTexts: state.capturedTexts,
      intent: state.intent,
      tabSwitchCount: state.tabSwitchCount,
      isReelsMode: state.isReelsMode,
    });

    // SW restart recovery
    if (!response || response.reason === 'no-session') {
      await sendMsg('SESSION_START', { hostname });
      return;
    }

    const elapsedMin     = elapsedMs / 60000;
    const hardTimeTrigger = elapsedMin >= 10;

    const shouldIntervene =
      (response.shouldIntervene || hardTimeTrigger) &&
      !isInCooldown() &&
      !state.interventionShown;

    if (shouldIntervene) {
      showIntervention(response.sessionDuration || elapsedMs);
    }
  }

  // ─── Path-Aware Session Management ───────────────────────────────────────
  /**
   * Called whenever the URL path changes (page load or SPA navigation).
   * Handles starting/stopping/reconfiguring the session based on current path.
   */
  async function onPathChange() {
    if (isExcludedPath()) {
      // On a messaging/DM page — kill any active session
      if (state.sessionActive) {
        await endSession();
      }
      return;
    }

    const nowReels = isReelsOrShortsPath();

    if (!state.sessionActive) {
      // Start a fresh session on this path
      state.isReelsMode = nowReels;
      await startSession();
    } else {
      // Session already running — just update the mode flag
      const modeChanged = state.isReelsMode !== nowReels;
      state.isReelsMode = nowReels;

      if (nowReels) {
        // Entering reels: attach observer if not already set up
        if (!state.reelsObserver) setupReelsObserver();
      } else {
        // Leaving reels: disconnect observer
        if (state.reelsObserver) {
          state.reelsObserver.disconnect();
          state.reelsObserver = null;
        }
      }

      if (modeChanged) {
        // Immediately re-score so reels boost takes effect
        updateLoop();
      }
    }
  }

  // ─── SPA Navigation Listener ──────────────────────────────────────────────
  function hookSPANavigation() {
    // Intercept History API pushState and replaceState
    const _pushState    = history.pushState.bind(history);
    const _replaceState = history.replaceState.bind(history);

    history.pushState = function (...args) {
      _pushState(...args);
      onPathChange();
    };

    history.replaceState = function (...args) {
      _replaceState(...args);
      onPathChange();
    };

    // Also handle browser back/forward
    window.addEventListener('popstate', onPathChange);
  }

  // ─── Session Lifecycle ────────────────────────────────────────────────────
  async function startSession(retryCount = 0) {
    if (state.sessionActive) return;

    const response = await sendMsg('SESSION_START', { hostname });

    if (!response) {
      if (retryCount < 4) {
        setTimeout(() => startSession(retryCount + 1), 1500 * (retryCount + 1));
      }
      return;
    }

    if (!response.ok) {
      console.log('[MindScroll] Session blocked:', response.reason);
      return;
    }

    state.sessionActive = true;
    // Resume the timer from wherever it was paused (or start fresh)
    resumeTimer();

    // Scroll listener
    window.addEventListener('scroll', handleScroll, { passive: true });

    // Update loop every 10 seconds
    state.updateInterval = setInterval(updateLoop, 10000);

    // Content capture every 20 seconds
    state.textCaptureInterval = setInterval(captureVisibleText, 20000);

    // Initial capture after 3 seconds
    setTimeout(captureVisibleText, 3000);

    // Run an initial check after 30 seconds
    setTimeout(updateLoop, 30000);

    // Set up reels observer if on a reels path
    if (state.isReelsMode) {
      setupReelsObserver();
    }
  }

  async function endSession(showCheckin = false) {
    if (!state.sessionActive) return;
    state.sessionActive = false;

    clearInterval(state.updateInterval);
    clearInterval(state.textCaptureInterval);
    window.removeEventListener('scroll', handleScroll);

    if (state.reelsObserver) {
      state.reelsObserver.disconnect();
      state.reelsObserver = null;
    }

    await sendMsg('SESSION_END', {});

    // If leaving the site after at least 10s, show the standard check-in popup
    // so they can summarize their session or review their stats.
    if (showCheckin && getTotalElapsed() >= 10000) {
      showIntervention(getTotalElapsed());
    }
  }

  // ─── Intervention Overlay ─────────────────────────────────────────────────
  function formatDuration(ms) {
    const min = Math.floor(ms / 60000);
    const sec = Math.floor((ms % 60000) / 1000);
    if (min > 0) return `${min}m ${sec}s`;
    return `${sec}s`;
  }

  function renderIntentBreakdown(breakdown) {
    if (!breakdown) return '';

    const signalRows = breakdown.signals.map((sig) => `
      <div class="ms-signal-row">
        <span class="ms-signal-icon" style="color:${sig.color}"><i class="${sig.icon}"></i></span>
        <span class="ms-signal-label">${sig.label}</span>
        <div class="ms-signal-bar-wrap">
          <div class="ms-signal-bar" style="width:${sig.pct}%;background:${sig.color}"></div>
        </div>
        <span class="ms-signal-pct" style="color:${sig.color}">${sig.pct}%</span>
      </div>
    `).join('');

    const evasionNote = breakdown.tabSwitchCount >= 2
      ? `<div class="ms-evasion-note"><i class="fa-solid fa-triangle-exclamation"></i> Tab-switched ${breakdown.tabSwitchCount}x — timer kept running</div>`
      : '';

    const searchNote = breakdown.isSearching
      ? `<div class="ms-search-note"><i class="fa-solid fa-magnifying-glass"></i> Search intent detected in URL</div>`
      : '';

    return `
      <details class="ms-breakdown" id="ms-breakdown">
        <summary class="ms-breakdown-summary">
          <i class="fa-solid fa-chart-bar"></i> Why was this detected?
          <i class="fa-solid fa-chevron-down ms-breakdown-chevron"></i>
        </summary>
        <div class="ms-breakdown-body">
          <div class="ms-breakdown-reason">${breakdown.reason}</div>
          <div class="ms-signals">${signalRows}</div>
          ${evasionNote}
          ${searchNote}
        </div>
      </details>
    `;
  }

  function showIntervention(sessionDuration) {
    if (state.interventionShown) return;
    if (document.getElementById('mindscroll-intervention')) return;

    state.interventionShown = true;
    sendMsg('INTERVENTION_SHOWN', { hostname });

    const elapsed    = formatDuration(sessionDuration || getTotalElapsed());
    const intentLabels = {
      research:      '<i class="fa-solid fa-magnifying-glass"></i> Research Mode',
      entertainment: '<i class="fa-solid fa-film"></i> Entertainment Mode',
      habitual:      '<i class="fa-solid fa-rotate"></i> Habitual Scrolling',
      unknown:       '<i class="fa-solid fa-mobile-screen"></i> Scrolling Session',
    };
    const intentLabel  = intentLabels[state.intent] || intentLabels.unknown;
    const scorePercent = Math.round(state.doomScore * 100);
    const breakdownHtml = renderIntentBreakdown(state.intentBreakdown);

    const overlay = document.createElement('div');
    overlay.id = 'mindscroll-intervention';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-label', 'MindScroll AI Wellness Check');

    // Apply saved theme to overlay
    chrome.storage.local.get('ui_theme', (result) => {
      const theme = result.ui_theme ||
        (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
      overlay.setAttribute('data-theme', theme);
    });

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

          ${breakdownHtml}

          <div class="ms-actions">
            <button class="ms-btn ms-btn-primary" id="ms-take-break">
              <span class="ms-btn-icon"><i class="fa-solid fa-spa"></i></span>
              <span class="ms-btn-content">
                <span class="ms-btn-label">Take a Break</span>
                <span class="ms-btn-desc">5 min mindful pause</span>
              </span>
            </button>
            <button class="ms-btn ms-btn-secondary" id="ms-summarize">
              <span class="ms-btn-icon"><i class="fa-solid fa-list-check"></i></span>
              <span class="ms-btn-content">
                <span class="ms-btn-label">Summarize Session</span>
                <span class="ms-btn-desc">What did I miss?</span>
              </span>
            </button>
            <button class="ms-btn ms-btn-tertiary" id="ms-focus-timer">
              <span class="ms-btn-icon"><i class="fa-solid fa-clock"></i></span>
              <span class="ms-btn-content">
                <span class="ms-btn-label">Set Focus Timer</span>
                <span class="ms-btn-desc">Return in 30 min</span>
              </span>
            </button>
          </div>
        </div>

        <div class="ms-summary-panel" id="ms-summary-panel" style="display:none;">
          <div class="ms-summary-header"><i class="fa-solid fa-list-check"></i> Session Summary</div>
          <div class="ms-summary-content" id="ms-summary-content">Generating summary…</div>
          <button class="ms-summary-close" id="ms-summary-back"><i class="fa-solid fa-arrow-left"></i> Back</button>
        </div>

        <div class="ms-break-panel" id="ms-break-panel" style="display:none;">
          <div class="ms-break-icon"><i class="fa-solid fa-spa"></i></div>
          <div class="ms-break-title">Take a breath</div>
          <div class="ms-break-countdown" id="ms-break-countdown">5:00</div>
          <div class="ms-break-msg">Step away and return refreshed.</div>
          <button class="ms-break-end" id="ms-break-end">End break early</button>
        </div>

        <div class="ms-focus-panel" id="ms-focus-panel" style="display:none;">
          <div class="ms-focus-title"><i class="fa-solid fa-clock"></i> Set a Return Timer</div>
          <div class="ms-focus-options">
            <button class="ms-focus-opt" data-minutes="15">15 min</button>
            <button class="ms-focus-opt" data-minutes="30">30 min</button>
            <button class="ms-focus-opt" data-minutes="60">1 hour</button>
          </div>
          <div class="ms-focus-custom">
            <span class="ms-focus-custom-label">Custom:</span>
            <input class="ms-focus-custom-input" id="ms-custom-minutes" type="number" min="1" max="480" placeholder="45" />
            <span class="ms-focus-unit">min</span>
            <button class="ms-focus-custom-btn" id="ms-custom-set">Set</button>
          </div>
          <div class="ms-focus-msg">We'll remind you when it's time to return.</div>
          <button class="ms-focus-back" id="ms-focus-back"><i class="fa-solid fa-arrow-left"></i> Back</button>
        </div>

        <div class="ms-footer">
          <span class="ms-footer-text">You're in control</span>
          <span class="ms-footer-sep">•</span>
          <a class="ms-footer-link" id="ms-open-dashboard">Open Dashboard</a>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    if (document.hidden) {
      // Force reflow so it renders immediately and is fully visible when the user returns.
      // requestAnimationFrame pauses when hidden, causing the "pop up" animation to delay until return.
      void overlay.offsetWidth;
      overlay.classList.add('ms-visible');
    } else {
      requestAnimationFrame(() => {
        overlay.classList.add('ms-visible');
      });
    }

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

  function setFocusTimer(minutes, focusPanel, overlay) {
    const label = minutes >= 60
      ? `${Math.floor(minutes / 60)} hour${minutes >= 120 ? 's' : ''}${minutes % 60 ? ` ${minutes % 60} min` : ''}`
      : `${minutes} minute${minutes !== 1 ? 's' : ''}`;
    sendMsg('INTERVENTION_ACCEPTED', { action: 'focus', minutes });
    focusPanel.innerHTML = `
      <div class="ms-focus-confirmed">
        <div class="ms-focus-check">✅</div>
        <div class="ms-focus-set-msg">Focus timer set for <strong>${label}</strong>.<br>We'll notify you when it's time to return!</div>
      </div>
    `;
    setTimeout(() => dismissIntervention(overlay), 2500);
  }

  function bindInterventionEvents(overlay) {
    const card        = overlay.querySelector('#ms-card');
    const summaryPanel = overlay.querySelector('#ms-summary-panel');
    const breakPanel  = overlay.querySelector('#ms-break-panel');
    const focusPanel  = overlay.querySelector('#ms-focus-panel');

    // Dismiss
    overlay.querySelector('#ms-dismiss').addEventListener('click', () => {
      dismissIntervention(overlay);
    });

    // Take a break — navigate to full-screen break page
    overlay.querySelector('#ms-take-break').addEventListener('click', () => {
      sendMsg('INTERVENTION_ACCEPTED', { action: 'break' });

      // Build the break page URL, passing the current page as the return destination
      const breakPageUrl = chrome.runtime.getURL('break/break.html') +
        '?return=' + encodeURIComponent(location.href) +
        '&duration=300'; // 5 minutes

      // Dismiss overlay cleanly then navigate
      dismissIntervention(overlay);
      setTimeout(() => { location.href = breakPageUrl; }, 350);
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
        setFocusTimer(minutes, focusPanel, overlay);
      });
    });

    // Custom focus timer
    overlay.querySelector('#ms-custom-set').addEventListener('click', () => {
      const input = overlay.querySelector('#ms-custom-minutes');
      const minutes = parseInt(input.value);
      if (!minutes || minutes < 1 || minutes > 480) {
        input.style.borderColor = '#ef4444';
        setTimeout(() => { input.style.borderColor = ''; }, 1200);
        return;
      }
      setFocusTimer(minutes, focusPanel, overlay);
    });

    // Allow Enter key in custom input
    overlay.querySelector('#ms-custom-minutes').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') overlay.querySelector('#ms-custom-set').click();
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
    state.dismissedAt      = Date.now();
    state.interventionShown = false;
    sendMsg('INTERVENTION_DISMISSED', {});
    overlay.classList.remove('ms-visible');
    setTimeout(() => {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }, 400);
  }

  // ─── Exit Wellness Check-In ───────────────────────────────────────────────
  // Managed by a timer in visibilitychange
  let exitCheckinTimer = null;

  // ─── Visibility / Page Lifecycle ──────────────────────────────────────────
  // KEY FIX: Do NOT call endSession/startSession on visibility change.
  // Instead, pause/resume the timer so accumulated time is preserved.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      pauseTimer();
      state.tabSwitchCount++;
      sendMsg('SESSION_TAB_SWITCH', {
        hostname,
        tabSwitchCount: state.tabSwitchCount,
        elapsedMs: getTotalElapsed(),
      });

      // 3-second timer: if user doesn't come back, end the session with a check-in
      exitCheckinTimer = setTimeout(async () => {
        exitCheckinTimer = null;
        if (document.hidden && state.sessionActive) {
          await endSession(true); // persist data and show exit check-in
        }
      }, 3000);
    } else {
      // User returned — cancel the exit timer
      if (exitCheckinTimer) {
        clearTimeout(exitCheckinTimer);
        exitCheckinTimer = null;
      }

      resumeTimer();
      if (isExcludedPath()) return;
      sendMsg('SESSION_RESUME', {
        hostname,
        elapsedMs: getTotalElapsed(),
        tabSwitchCount: state.tabSwitchCount,
      });

      if (!state.sessionActive) {
        startSession();
      }
    }
  });

  window.addEventListener('beforeunload', () => {
    if (exitCheckinTimer) clearTimeout(exitCheckinTimer);
    pauseTimer();
    endSession();
  });

  // ─── Initialize ───────────────────────────────────────────────────────────
  // Hook SPA navigation before first path evaluation
  hookSPANavigation();

  // Initial path check — this also calls startSession() if appropriate
  if (!document.hidden) {
    state.isReelsMode = isReelsOrShortsPath();
    onPathChange();
  }
})();
