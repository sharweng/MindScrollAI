/**
 * MindScroll AI — Storage Utility
 * Chrome storage.local wrappers with typed, promise-based helpers.
 * All user data stays 100% local — nothing is sent to any server.
 */

export const STORAGE_KEYS = {
  DAILY_STATS: 'daily_stats',
  USER_SETTINGS: 'user_settings',
  ADAPTIVE_THRESHOLDS: 'adaptive_thresholds',
  WELLNESS_SCORES: 'wellness_scores',
  INTERVENTION_LOG: 'intervention_log',
  ACTIVE_SESSIONS: 'active_sessions',
};

export const DEFAULT_SETTINGS = {
  enabled: true,
  sensitivity: 0.65, // 0.0 (lenient) → 1.0 (strict)
  enabledSites: {
    'tiktok.com': true,
    'instagram.com': true,
    'facebook.com': true,
    'twitter.com': true,
    'x.com': true,
    'youtube.com': true,
    'reddit.com': true,
    'pinterest.com': true,
  },
  notificationsEnabled: true,
  breakDurationMinutes: 5,
  focusOptions: [15, 30, 60],
  quietHoursEnabled: false,
  quietHoursStart: '22:00',
  quietHoursEnd: '08:00',
  interventionStyle: 'gentle', // 'gentle' | 'firm' | 'motivational'
  showWellnessScore: true,
};

const DEFAULT_ADAPTIVE_THRESHOLDS = {
  baseScore: 0.65,
  dismissCount: 0,
  acceptCount: 0,
  consecutiveDismisses: 0,
  lastAdjustedAt: null,
};

// ─── Core get/set wrappers ────────────────────────────────────────────────────

export async function get(key, defaultValue = null) {
  return new Promise((resolve) => {
    chrome.storage.local.get(key, (result) => {
      resolve(result[key] !== undefined ? result[key] : defaultValue);
    });
  });
}

export async function set(key, value) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set({ [key]: value }, () => {
      if (chrome.runtime.lastError) {
        reject(chrome.runtime.lastError);
      } else {
        resolve();
      }
    });
  });
}

// ─── Settings ─────────────────────────────────────────────────────────────────

export async function getSettings() {
  const stored = await get(STORAGE_KEYS.USER_SETTINGS, {});
  return { ...DEFAULT_SETTINGS, ...stored };
}

export async function saveSettings(settings) {
  await set(STORAGE_KEYS.USER_SETTINGS, settings);
}

// ─── Daily Stats ──────────────────────────────────────────────────────────────

export function getTodayKey() {
  return formatDateKey(new Date());
}

export function formatDateKey(date) {
  return date.toISOString().split('T')[0];
}

export function createEmptyDayStats() {
  return {
    totalScrollTime: 0,          // ms total on tracked sites
    totalScrollDistance: 0,      // px scrolled
    interventionsShown: 0,
    interventionsAccepted: 0,
    interventionsDismissed: 0,
    breaksTaken: 0,
    focusTimersSet: 0,
    siteStats: {},               // { hostname: { time, scrollDistance, sessions, longestSession } }
    sessionsCount: 0,
    longestSession: 0,           // ms
    wellnessScore: null,
    lastUpdated: null,
  };
}

export async function getDailyStats(dateStr = null) {
  const today = dateStr || getTodayKey();
  const allStats = await get(STORAGE_KEYS.DAILY_STATS, {});
  return allStats[today] || createEmptyDayStats();
}

export async function updateDailyStats(updater, dateStr = null) {
  const today = dateStr || getTodayKey();
  const allStats = await get(STORAGE_KEYS.DAILY_STATS, {});
  const dayStats = allStats[today] || createEmptyDayStats();
  allStats[today] = updater(dayStats);
  allStats[today].lastUpdated = Date.now();

  // Prune to last 30 days
  const keys = Object.keys(allStats).sort().reverse();
  if (keys.length > 30) {
    keys.slice(30).forEach((k) => delete allStats[k]);
  }
  await set(STORAGE_KEYS.DAILY_STATS, allStats);
  return allStats[today];
}

export async function getAllDailyStats(days = 7) {
  const allStats = await get(STORAGE_KEYS.DAILY_STATS, {});
  const result = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = new Date();
    date.setDate(date.getDate() - i);
    const key = formatDateKey(date);
    result.push({
      date: key,
      displayDate: date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }),
      ...(allStats[key] || createEmptyDayStats()),
    });
  }
  return result;
}

// ─── Wellness Scores ──────────────────────────────────────────────────────────

export async function getWellnessScores(days = 7) {
  const allScores = await get(STORAGE_KEYS.WELLNESS_SCORES, {});
  const result = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = new Date();
    date.setDate(date.getDate() - i);
    const key = formatDateKey(date);
    result.push({
      date: key,
      displayDate: date.toLocaleDateString('en-US', { weekday: 'short' }),
      score: allScores[key] !== undefined ? allScores[key] : null,
    });
  }
  return result;
}

export async function saveWellnessScore(score, dateStr = null) {
  const today = dateStr || getTodayKey();
  const allScores = await get(STORAGE_KEYS.WELLNESS_SCORES, {});
  allScores[today] = Math.round(score);
  const keys = Object.keys(allScores).sort().reverse();
  if (keys.length > 30) keys.slice(30).forEach((k) => delete allScores[k]);
  await set(STORAGE_KEYS.WELLNESS_SCORES, allScores);
}

// ─── Intervention Log ─────────────────────────────────────────────────────────

export async function logIntervention(intervention) {
  const log = await get(STORAGE_KEYS.INTERVENTION_LOG, []);
  log.unshift({ ...intervention, timestamp: Date.now() });
  if (log.length > 100) log.length = 100;
  await set(STORAGE_KEYS.INTERVENTION_LOG, log);
}

export async function getInterventionLog(limit = 20) {
  const log = await get(STORAGE_KEYS.INTERVENTION_LOG, []);
  return log.slice(0, limit);
}

// ─── Adaptive Thresholds ─────────────────────────────────────────────────────

export async function getAdaptiveThresholds() {
  return await get(STORAGE_KEYS.ADAPTIVE_THRESHOLDS, DEFAULT_ADAPTIVE_THRESHOLDS);
}

export async function updateAdaptiveThresholds(updater) {
  const current = await getAdaptiveThresholds();
  const updated = updater({ ...DEFAULT_ADAPTIVE_THRESHOLDS, ...current });
  await set(STORAGE_KEYS.ADAPTIVE_THRESHOLDS, updated);
  return updated;
}
