/**
 * MindScroll AI — Background Service Worker
 * Manages session tracking, alarms, notifications, and wellness score updates.
 * All state is persisted in chrome.storage (service workers are ephemeral).
 */

import {
  getSettings,
  saveSettings,
  getDailyStats,
  updateDailyStats,
  saveWellnessScore,
  logIntervention,
  getAdaptiveThresholds,
  updateAdaptiveThresholds,
  get,
  set,
  STORAGE_KEYS,
  DEFAULT_SETTINGS,
} from '../utils/storage.js';

import { computeWellnessScore, generateInsights } from '../utils/analytics.js';

// ─── In-memory session state (per tab, rebuilt on SW wake) ───────────────────

const activeSessions = new Map(); // tabId → SessionData

function createSession(tabId, hostname) {
  return {
    tabId,
    hostname,
    startTime: Date.now(),
    lastActivity: Date.now(),
    scrollDistance: 0,
    scrollVelocityAvg: 0,
    doomScore: 0,
    capturedTexts: [],
    interventionShown: false,
    intent: 'unknown',
    tabSwitchCount: 0,   // how many times the user hid/restored the tab
    isReelsMode: false,  // whether the session was on a Reels/Shorts path
    // ── Accurate elapsed-time tracking (survives tab-switch pauses) ──
    isPaused: false,      // true when the tab is in the background
    lastElapsedMs: 0,     // authoritative elapsed ms as reported by content script
    lastSeenAt: Date.now(), // wall-clock time when lastElapsedMs was recorded
  };
}

/**
 * Compute the accurate session duration, accounting for pauses.
 * When paused: return the last known elapsed from the content script.
 * When active: add wall-clock delta since last update.
 */
function getSessionDuration(session) {
  if (session.isPaused) {
    return session.lastElapsedMs;
  }
  const wallDelta = Date.now() - session.lastSeenAt;
  // Cap wall-clock catch-up at 60s to avoid huge jumps after SW sleep
  return session.lastElapsedMs + Math.min(wallDelta, 60000);
}

// ─── Message Handler ──────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender).then(sendResponse).catch((err) => {
    console.error('[MindScroll SW] Message error:', err);
    sendResponse({ error: err.message });
  });
  return true; // keep message channel open for async response
});

async function handleMessage(message, sender) {
  const { type, payload } = message;
  const tabId = sender.tab?.id;

  switch (type) {

    case 'SESSION_START': {
      const { hostname } = payload;
      const settings = await getSettings();
      const siteEnabled = settings.enabledSites[hostname] ?? false;
      if (!settings.enabled || !siteEnabled) return { ok: false, reason: 'disabled' };

      const session = createSession(tabId, hostname);
      activeSessions.set(tabId, session);
      await updateDailyStats((stats) => {
        stats.sessionsCount = (stats.sessionsCount || 0) + 1;
        if (!stats.siteStats[hostname]) {
          stats.siteStats[hostname] = { time: 0, scrollDistance: 0, sessions: 0, longestSession: 0, tabSwitches: 0 };
        }
        stats.siteStats[hostname].sessions++;
        return stats;
      });
      return { ok: true };
    }

    case 'SESSION_TAB_SWITCH': {
      // Content script notifies us when the user hides the tab.
      // We mark the session as paused and freeze the elapsed counter.
      const { tabSwitchCount: switchCount, elapsedMs: switchElapsed, hostname: switchHost } = payload;
      let switchSession = activeSessions.get(tabId);
      if (!switchSession && switchHost) {
        switchSession = createSession(tabId, switchHost);
        activeSessions.set(tabId, switchSession);
      }
      if (switchSession) {
        switchSession.tabSwitchCount = switchCount ?? (switchSession.tabSwitchCount + 1);
        switchSession.lastElapsedMs = switchElapsed ?? switchSession.lastElapsedMs;
        switchSession.lastSeenAt = Date.now();
        switchSession.isPaused = true;   // ← freeze the clock
        switchSession.lastActivity = Date.now();
        console.log(`[MindScroll SW] Tab paused (switch #${switchSession.tabSwitchCount}) for tab ${tabId}, elapsed ${switchElapsed}ms`);
      }
      return { ok: true };
    }

    case 'SESSION_RESUME': {
      // Content script sends this immediately when the tab becomes visible again.
      // Un-pause the session so the popup shows live timing again.
      const { elapsedMs: resumeElapsed, hostname: resumeHost, tabSwitchCount: resumeSwitchCount } = payload;
      let resumeSession = activeSessions.get(tabId);
      if (!resumeSession && resumeHost) {
        resumeSession = createSession(tabId, resumeHost);
        activeSessions.set(tabId, resumeSession);
      }
      if (resumeSession) {
        if (resumeElapsed !== undefined) resumeSession.lastElapsedMs = resumeElapsed;
        if (resumeSwitchCount !== undefined) resumeSession.tabSwitchCount = resumeSwitchCount;
        resumeSession.lastSeenAt = Date.now();
        resumeSession.isPaused = false;  // ← un-pause the clock
        resumeSession.lastActivity = Date.now();
        console.log(`[MindScroll SW] Tab resumed for tab ${tabId}, elapsed ${resumeElapsed}ms`);
      }
      return { ok: true };
    }

    case 'SESSION_UPDATE': {
      const {
        scrollDistance, scrollVelocityAvg, doomScore, capturedTexts,
        intent, hostname: payloadHost, elapsedMs,
        tabSwitchCount: updateSwitchCount, isReelsMode,
      } = payload;
      let session = activeSessions.get(tabId);

      if (!session) {
        // ── Service worker was restarted and lost in-memory state ──────────────
        if (!payloadHost) return { ok: false, reason: 'no-session' };
        session = createSession(tabId, payloadHost);
        activeSessions.set(tabId, session);
        console.log('[MindScroll SW] Session rebuilt for tab', tabId, payloadHost);
      }

      session.scrollDistance = scrollDistance;
      session.scrollVelocityAvg = scrollVelocityAvg;
      session.doomScore = doomScore;
      session.capturedTexts = capturedTexts || [];
      session.lastActivity = Date.now();
      session.intent = intent || 'unknown';
      if (updateSwitchCount !== undefined) session.tabSwitchCount = updateSwitchCount;
      if (isReelsMode !== undefined) session.isReelsMode = isReelsMode;

      // ── Update elapsed-time tracking and un-pause ──────────────────────────
      if (elapsedMs !== undefined) {
        session.lastElapsedMs = elapsedMs;
      }
      session.lastSeenAt = Date.now();
      session.isPaused = false;   // tab is visible and sending updates

      const settings = await getSettings();
      const thresholds = await getAdaptiveThresholds();
      const effectiveThreshold = computeEffectiveThreshold(thresholds, settings.sensitivity);

      const shouldIntervene = doomScore >= effectiveThreshold && !session.interventionShown;

      return {
        ok: true,
        shouldIntervene,
        sessionDuration: getSessionDuration(session),
        intent: session.intent,
      };
    }

    case 'SESSION_END': {
      const session = activeSessions.get(tabId);
      if (!session) return { ok: false };

      // Use content-script's reported elapsed for accuracy (not wall clock)
      const duration = session.lastElapsedMs || (Date.now() - session.startTime);
      const hostname = session.hostname;

      await updateDailyStats((stats) => {
        stats.totalScrollTime = (stats.totalScrollTime || 0) + duration;
        stats.totalScrollDistance = (stats.totalScrollDistance || 0) + session.scrollDistance;
        stats.longestSession = Math.max(stats.longestSession || 0, duration);
        stats.totalTabSwitches = (stats.totalTabSwitches || 0) + (session.tabSwitchCount || 0);

        if (!stats.siteStats[hostname]) {
          stats.siteStats[hostname] = { time: 0, scrollDistance: 0, sessions: 0, longestSession: 0, tabSwitches: 0 };
        }
        stats.siteStats[hostname].time += duration;
        stats.siteStats[hostname].scrollDistance += session.scrollDistance;
        stats.siteStats[hostname].longestSession = Math.max(
          stats.siteStats[hostname].longestSession || 0,
          duration
        );
        stats.siteStats[hostname].tabSwitches =
          (stats.siteStats[hostname].tabSwitches || 0) + (session.tabSwitchCount || 0);
        return stats;
      });

      // ── Persist captured content for AI "What You Missed" recap ──────────────
      if (session.capturedTexts && session.capturedTexts.length > 0) {
        try {
          const todayKey = new Date().toISOString().split('T')[0];
          const recapKey = 'session_recap';
          const recapData = await new Promise((res) =>
            chrome.storage.local.get(recapKey, (r) => res(r[recapKey] || {}))
          );
          if (!recapData[todayKey]) recapData[todayKey] = {};
          if (!recapData[todayKey][hostname]) {
            recapData[todayKey][hostname] = {
              capturedTexts: [], totalDuration: 0, totalScrollDistance: 0,
              intent: session.intent || 'unknown', doomScore: session.doomScore || 0,
            };
          }
          const siteRecap = recapData[todayKey][hostname];
          // Merge + deduplicate texts, cap at 80 snippets per site per day
          const merged = [...new Set([...siteRecap.capturedTexts, ...session.capturedTexts])];
          siteRecap.capturedTexts = merged.slice(0, 80);
          siteRecap.totalDuration += duration;
          siteRecap.totalScrollDistance += session.scrollDistance;
          // Keep the highest doom score seen
          siteRecap.doomScore = Math.max(siteRecap.doomScore, session.doomScore || 0);
          // Update intent if we now have a more specific one
          if (session.intent && session.intent !== 'unknown') siteRecap.intent = session.intent;

          // Prune recap to last 7 days
          const recapDays = Object.keys(recapData).sort().reverse();
          if (recapDays.length > 7) recapDays.slice(7).forEach((k) => delete recapData[k]);

          await new Promise((res) => chrome.storage.local.set({ [recapKey]: recapData }, res));
        } catch (e) {
          console.warn('[MindScroll SW] Could not persist session recap:', e);
        }
      }

      activeSessions.delete(tabId);
      await refreshWellnessScore();
      return { ok: true, duration, tabSwitchCount: session.tabSwitchCount };
    }

    case 'INTERVENTION_SHOWN': {
      const session = activeSessions.get(tabId);
      if (session) {
        session.interventionShown = true;
      }
      await updateDailyStats((stats) => {
        stats.interventionsShown = (stats.interventionsShown || 0) + 1;
        return stats;
      });
      await logIntervention({
        type: 'shown',
        hostname: session?.hostname || payload.hostname,
        doomScore: session?.doomScore || 0,
        intent: session?.intent || 'unknown',
        sessionDuration: session ? getSessionDuration(session) : 0,
      });
      return { ok: true };
    }

    case 'INTERVENTION_ACCEPTED': {
      const { action } = payload;
      const session = activeSessions.get(tabId);
      if (session) session.interventionShown = false;

      await updateDailyStats((stats) => {
        stats.interventionsAccepted = (stats.interventionsAccepted || 0) + 1;
        if (action === 'break') stats.breaksTaken = (stats.breaksTaken || 0) + 1;
        if (action === 'focus') stats.focusTimersSet = (stats.focusTimersSet || 0) + 1;
        return stats;
      });

      await updateAdaptiveThresholds((t) => ({
        ...t,
        acceptCount: t.acceptCount + 1,
        consecutiveDismisses: 0,
        lastAdjustedAt: Date.now(),
      }));

      if (action === 'break') {
        const settings = await getSettings();
        const alarmName = `break_end_${tabId}`;
        chrome.alarms.create(alarmName, { delayInMinutes: settings.breakDurationMinutes });
      }

      if (action === 'focus') {
        const minutes = payload.minutes || 30;
        const alarmName = `focus_end_${tabId}`;
        chrome.alarms.create(alarmName, { delayInMinutes: minutes });
      }

      await refreshWellnessScore();
      return { ok: true };
    }

    case 'INTERVENTION_DISMISSED': {
      const session = activeSessions.get(tabId);
      if (session) {
        session.interventionShown = false;
        // Cooldown: don't re-trigger for 10 min after dismiss
        session.dismissedAt = Date.now();
      }
      await updateDailyStats((stats) => {
        stats.interventionsDismissed = (stats.interventionsDismissed || 0) + 1;
        return stats;
      });
      await updateAdaptiveThresholds((t) => {
        const newConsecutive = (t.consecutiveDismisses || 0) + 1;
        // After 3 consecutive dismisses, raise threshold slightly
        const adjustment = newConsecutive >= 3 ? 0.05 : 0;
        return {
          ...t,
          dismissCount: t.dismissCount + 1,
          consecutiveDismisses: newConsecutive,
          baseScore: Math.min(0.90, t.baseScore + adjustment),
          lastAdjustedAt: Date.now(),
        };
      });
      return { ok: true };
    }

    case 'GET_ACTIVE_SESSION': {
      // Popup passes the active tab's ID in the payload so we return the right session.
      const requestedTabId = payload?.tabId ?? tabId;
      const session = activeSessions.get(requestedTabId);
      if (!session) return { ok: true, session: null };
      return {
        ok: true,
        session: {
          ...session,
          duration: getSessionDuration(session),
          isPaused: session.isPaused,
        },
      };
    }

    case 'GET_ALL_SESSIONS': {
      // Popup passes the active tab's ID in the payload so we can return the
      // current tab's session first (and flag others as background).
      const focusedTabId = payload?.tabId;
      const sessions = [];
      for (const [id, s] of activeSessions) {
        sessions.push({
          ...s,
          duration: getSessionDuration(s),
          isCurrentTab: id === focusedTabId,
        });
      }
      // Sort: current tab first, then by most recently active
      sessions.sort((a, b) => {
        if (a.isCurrentTab) return -1;
        if (b.isCurrentTab) return 1;
        return b.lastActivity - a.lastActivity;
      });
      return { ok: true, sessions };
    }

    case 'GET_DAILY_STATS': {
      const stats = await getDailyStats(payload?.dateStr);
      return { ok: true, stats };
    }

    case 'GET_SETTINGS': {
      const settings = await getSettings();
      return { ok: true, settings };
    }

    case 'SAVE_SETTINGS': {
      const { settings: newSettings } = payload;
      await saveSettings(newSettings);
      return { ok: true };
    }

    case 'GET_SESSION_SUMMARY': {
      const session = activeSessions.get(tabId);
      if (!session) return { ok: false, summary: null };
      const { generateLocalSummary } = await import('../utils/analytics.js');
      const summary = generateLocalSummary({
        site:           session.hostname,
        capturedTexts:  session.capturedTexts || [],
        scrollDistance: session.scrollDistance,
        duration:       getSessionDuration(session),
        intent:         session.intent || 'unknown',
        doomScore:      session.doomScore || 0,
      });
      return { ok: true, summary };
    }

    case 'GET_WELLNESS_SCORE': {
      const stats = await getDailyStats();
      const score = await refreshWellnessScore();
      const insights = generateInsights(stats, score);
      return { ok: true, score, insights };
    }

    case 'START_BREAK': {
      // break.js sends this with its tabId and the computed endTime
      const { breakTabId, endTime, durationSec, returnUrl } = payload;
      breakInfo = { active: true, breakTabId, endTime, durationSec, returnUrl };
      await chrome.storage.session.set({ mindscroll_break: breakInfo });
      console.log(`[MindScroll SW] Break started: tab ${breakTabId}, ends at ${new Date(endTime).toISOString()}`);
      return { ok: true };
    }

    case 'END_BREAK': {
      breakInfo = null;
      await chrome.storage.session.remove('mindscroll_break');
      console.log('[MindScroll SW] Break ended — restrictions lifted.');
      return { ok: true };
    }

    default:
      return { ok: false, reason: `Unknown message type: ${type}` };
  }
}

// ─── Break state (single-instance enforcement) ───────────────────────────────
// Persisted in chrome.storage.session so it survives SW restarts.
// Shape: { active, breakTabId, endTime, durationSec, returnUrl }
let breakInfo = null;

// Restore break state when SW wakes up after being killed
(async () => {
  try {
    const result = await chrome.storage.session.get('mindscroll_break');
    if (result.mindscroll_break?.active && result.mindscroll_break.endTime > Date.now()) {
      breakInfo = result.mindscroll_break;
      console.log('[MindScroll SW] Restored break state from session storage');
    }
  } catch (e) {}
})();

function getBreakPageUrl(returnUrl) {
  const base      = chrome.runtime.getURL('break/break.html');
  const remaining = breakInfo ? Math.max(0, Math.round((breakInfo.endTime - Date.now()) / 1000)) : 300;
  return base + '?return=' + encodeURIComponent(returnUrl || '') + '&duration=' + remaining;
}

// ─── Tab activation: enforce break single-instance + pause scrolling sessions ─
chrome.tabs.onActivated.addListener(async ({ tabId: activeTabId }) => {
  // ── Scrolling session pause (existing logic) ──────────────────────────────
  for (const [id, session] of activeSessions) {
    if (id !== activeTabId && !session.isPaused) {
      session.isPaused = true;
      session.lastSeenAt = Date.now();
    }
  }

  // ── Break single-instance: if user switches away from break tab → switch back
  if (breakInfo?.active && breakInfo.breakTabId !== null && activeTabId !== breakInfo.breakTabId) {
    // Delay slightly so Chrome finishes its own tab-activation transition before
    // we try to change focus again. Without this delay, Chrome throws
    // "Tabs cannot be edited right now (user may be dragging a tab)".
    setTimeout(async () => {
      try {
        // Verify break tab still exists
        await chrome.tabs.get(breakInfo.breakTabId);
        // Switch focus back to the break tab
        await chrome.tabs.update(breakInfo.breakTabId, { active: true });
      } catch (e) {
        const msg = e?.message || '';
        if (msg.includes('No tab with id') || msg.includes('Invalid tab ID')) {
          // Break tab was genuinely closed — lift restrictions
          breakInfo = null;
          chrome.storage.session.remove('mindscroll_break');
        }
        // Any other error (drag timing, window mismatch, etc.) — ignore silently.
        // The user will be redirected the next time they click a tracked site.
      }
    }, 150);
  }
});

// ─── Tab URL changes: protect break tab + intercept tracked-site navigations ─
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (!changeInfo.url || !breakInfo?.active) return;

  const breakPageBase = chrome.runtime.getURL('break/break.html');
  const isBreakUrl    = changeInfo.url.startsWith(breakPageBase);

  // 1) If the break tab itself navigates away from the break page → redirect it back
  if (tabId === breakInfo.breakTabId && !isBreakUrl) {
    chrome.tabs.update(tabId, { url: getBreakPageUrl(changeInfo.url) });
    return;
  }

  // 2) Any other tab navigates to a tracked social-media site → redirect to break page
  if (tabId !== breakInfo.breakTabId && !isBreakUrl) {
    try {
      const settings = await getSettings();
      if (!settings.enabled) return;
      const hostname = new URL(changeInfo.url).hostname.replace(/^www\./, '');
      const isTracked = Object.keys(settings.enabledSites).some(
        site => (hostname === site || hostname.endsWith('.' + site)) && settings.enabledSites[site]
      );
      if (isTracked) {
        // Redirect this tab to the break page (timer syncs from session storage)
        chrome.tabs.update(tabId, { url: getBreakPageUrl(changeInfo.url) });
      }
    } catch (e) {}
  }
});

// ─── Break tab closed during break: clear state ───────────────────────────────
chrome.tabs.onRemoved.addListener((removedTabId) => {
  if (breakInfo?.active && removedTabId === breakInfo.breakTabId) {
    breakInfo = null;
    chrome.storage.session.remove('mindscroll_break');
    console.log('[MindScroll SW] Break tab closed — break state cleared.');
  }
  // Also clean up scrolling session
  if (activeSessions.has(removedTabId)) {
    const session  = activeSessions.get(removedTabId);
    const duration = session.lastElapsedMs || (Date.now() - session.startTime);
    updateDailyStats((stats) => {
      stats.totalScrollTime = (stats.totalScrollTime || 0) + duration;
      stats.longestSession  = Math.max(stats.longestSession || 0, duration);
      return stats;
    });
    activeSessions.delete(removedTabId);
  }
});

// ─── Helpers ──────────────────────────────────────────────────────────────────

function computeEffectiveThreshold(thresholds, sensitivity = 0.65) {
  // Higher sensitivity = lower threshold = intervene sooner
  const base = thresholds.baseScore || 0.65;
  const sensitivityOffset = (sensitivity - 0.5) * 0.2; // ±0.1 range
  return Math.max(0.40, Math.min(0.90, base - sensitivityOffset));
}

async function refreshWellnessScore() {
  const stats = await getDailyStats();
  const score = computeWellnessScore(stats);
  stats.wellnessScore = score;
  await updateDailyStats((s) => ({ ...s, wellnessScore: score }));
  await saveWellnessScore(score);
  // Update badge
  const color = score >= 70 ? '#10b981' : score >= 50 ? '#f59e0b' : '#ef4444';
  chrome.action.setBadgeText({ text: String(score) });
  chrome.action.setBadgeBackgroundColor({ color });
  return score;
}

// ─── Alarms ──────────────────────────────────────────────────────────────────

chrome.alarms.onAlarm.addListener(async (alarm) => {
  const settings = await getSettings();
  if (!settings.notificationsEnabled) return;

  if (alarm.name.startsWith('break_end_')) {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: chrome.runtime.getURL('assets/icons/icon128.png'),
      title: 'Break time is over 🧘',
      message: 'Your 5-minute break is done. You can return to browsing now — mindfully!',
      priority: 1,
    });
  }

  if (alarm.name.startsWith('focus_end_')) {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: chrome.runtime.getURL('assets/icons/icon128.png'),
      title: 'Focus session complete ✅',
      message: 'Great work! Your focus period is done. Feel free to take a mindful scroll.',
      priority: 1,
    });
  }

  if (alarm.name === 'daily_wellness_update') {
    await refreshWellnessScore();
  }
});

// ─── Install / startup ───────────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === 'install') {
    // Initialize default settings
    await saveSettings(DEFAULT_SETTINGS);

    // Schedule daily wellness update
    chrome.alarms.create('daily_wellness_update', {
      periodInMinutes: 30,
    });

    console.log('[MindScroll AI] Installed successfully!');

    // Open dashboard on install
    chrome.tabs.create({ url: chrome.runtime.getURL('dashboard/dashboard.html') });
  }

  // ── On install AND update: inject into already-open matching tabs ──────────
  const matchPatterns = [
    'tiktok.com', 'instagram.com', 'facebook.com',
    'x.com', 'youtube.com', 'reddit.com', 'pinterest.com',
  ];

  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.url || !tab.id) continue;
      if (!matchPatterns.some((p) => tab.url.includes(p))) continue;

      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => { window.__mindscrollActive = false; },
        });
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['content/content.js'],
        });
        await chrome.scripting.insertCSS({
          target: { tabId: tab.id },
          files: ['content/content.css'],
        });
        console.log('[MindScroll AI] Injected into existing tab:', tab.url);
      } catch (e) {
        // Some tabs are not injectable (e.g., chrome:// pages)
      }
    }
  } catch (e) {
    console.warn('[MindScroll AI] Could not inject into existing tabs:', e);
  }
});

chrome.runtime.onStartup.addListener(async () => {
  chrome.alarms.create('daily_wellness_update', {
    periodInMinutes: 30,
  });
  await refreshWellnessScore();
});


