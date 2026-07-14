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
  };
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

      activeSessions.set(tabId, createSession(tabId, hostname));
      await updateDailyStats((stats) => {
        stats.sessionsCount = (stats.sessionsCount || 0) + 1;
        if (!stats.siteStats[hostname]) {
          stats.siteStats[hostname] = { time: 0, scrollDistance: 0, sessions: 0, longestSession: 0 };
        }
        stats.siteStats[hostname].sessions++;
        return stats;
      });
      return { ok: true };
    }

    case 'SESSION_UPDATE': {
      const { scrollDistance, scrollVelocityAvg, doomScore, capturedTexts, intent, hostname: payloadHost, elapsedMs } = payload;
      let session = activeSessions.get(tabId);

      if (!session) {
        // ── Service worker was restarted and lost in-memory state ──────────────
        // Rebuild session from the content script's payload so we don't lose tracking
        if (!payloadHost) return { ok: false, reason: 'no-session' };
        session = createSession(tabId, payloadHost);
        // Restore the real start time using elapsed time reported by content script
        session.startTime = Date.now() - (elapsedMs || 0);
        activeSessions.set(tabId, session);
        console.log('[MindScroll SW] Session rebuilt for tab', tabId, payloadHost);
      }

      session.scrollDistance = scrollDistance;
      session.scrollVelocityAvg = scrollVelocityAvg;
      session.doomScore = doomScore;
      session.capturedTexts = capturedTexts || [];
      session.lastActivity = Date.now();
      session.intent = intent || 'unknown';

      const settings = await getSettings();
      const thresholds = await getAdaptiveThresholds();
      const effectiveThreshold = computeEffectiveThreshold(thresholds, settings.sensitivity);

      const shouldIntervene = doomScore >= effectiveThreshold && !session.interventionShown;

      return {
        ok: true,
        shouldIntervene,
        sessionDuration: Date.now() - session.startTime,
        intent: session.intent,
      };
    }

    case 'SESSION_END': {
      const session = activeSessions.get(tabId);
      if (!session) return { ok: false };

      const duration = Date.now() - session.startTime;
      const hostname = session.hostname;

      await updateDailyStats((stats) => {
        stats.totalScrollTime = (stats.totalScrollTime || 0) + duration;
        stats.totalScrollDistance = (stats.totalScrollDistance || 0) + session.scrollDistance;
        stats.longestSession = Math.max(stats.longestSession || 0, duration);

        if (!stats.siteStats[hostname]) {
          stats.siteStats[hostname] = { time: 0, scrollDistance: 0, sessions: 0, longestSession: 0 };
        }
        stats.siteStats[hostname].time += duration;
        stats.siteStats[hostname].scrollDistance += session.scrollDistance;
        stats.siteStats[hostname].longestSession = Math.max(
          stats.siteStats[hostname].longestSession || 0,
          duration
        );
        return stats;
      });

      activeSessions.delete(tabId);
      await refreshWellnessScore();
      return { ok: true, duration };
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
        sessionDuration: session ? Date.now() - session.startTime : 0,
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
      const session = activeSessions.get(tabId);
      if (!session) {
        // Try to find any active session
        for (const [, s] of activeSessions) {
          return {
            ok: true,
            session: {
              ...s,
              duration: Date.now() - s.startTime,
            },
          };
        }
        return { ok: true, session: null };
      }
      return {
        ok: true,
        session: {
          ...session,
          duration: Date.now() - session.startTime,
        },
      };
    }

    case 'GET_ALL_SESSIONS': {
      const sessions = [];
      for (const [, s] of activeSessions) {
        sessions.push({ ...s, duration: Date.now() - s.startTime });
      }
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
        site: session.hostname,
        capturedTexts: session.capturedTexts || [],
        scrollDistance: session.scrollDistance,
        duration: Date.now() - session.startTime,
      });
      return { ok: true, summary };
    }

    case 'GET_WELLNESS_SCORE': {
      const stats = await getDailyStats();
      const score = await refreshWellnessScore();
      const insights = generateInsights(stats, score);
      return { ok: true, score, insights };
    }

    default:
      return { ok: false, reason: `Unknown message type: ${type}` };
  }
}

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
  // Without this, users need to manually refresh every tracked tab.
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
        // Clear stale guard so re-injection works
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => { window.__mindscrollActive = false; },
        });
        // Inject content script + CSS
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

// ─── Tab cleanup ─────────────────────────────────────────────────────────────

chrome.tabs.onRemoved.addListener((tabId) => {
  if (activeSessions.has(tabId)) {
    const session = activeSessions.get(tabId);
    const duration = Date.now() - session.startTime;
    updateDailyStats((stats) => {
      stats.totalScrollTime = (stats.totalScrollTime || 0) + duration;
      stats.longestSession = Math.max(stats.longestSession || 0, duration);
      return stats;
    });
    activeSessions.delete(tabId);
  }
});
