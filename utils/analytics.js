/**
 * MindScroll AI — Analytics Engine
 * Computes the Digital Wellness Score (0–100) from daily usage stats.
 * Higher score = better digital wellness habits.
 */

/**
 * Compute a wellness score from daily stats.
 * @param {object} stats - DayStats object
 * @param {object} history - Array of past DayStats for trend calculation
 * @returns {number} 0–100 wellness score
 */
export function computeWellnessScore(stats, history = []) {
  if (!stats) return 75; // default neutral score

  const factors = [];

  // ── Factor 1: Total scroll time penalty (ideal < 45 min) ──────────────────
  const scrollMinutes = stats.totalScrollTime / 60000;
  let timeScore;
  if (scrollMinutes < 15) timeScore = 100;
  else if (scrollMinutes < 30) timeScore = 90;
  else if (scrollMinutes < 45) timeScore = 75;
  else if (scrollMinutes < 60) timeScore = 60;
  else if (scrollMinutes < 90) timeScore = 40;
  else if (scrollMinutes < 120) timeScore = 25;
  else timeScore = 10;
  factors.push({ score: timeScore, weight: 0.30 });

  // ── Factor 2: Intervention response rate ──────────────────────────────────
  const interventionsShown = stats.interventionsShown || 0;
  const interventionsAccepted = stats.interventionsAccepted || 0;
  let responseScore = 75; // neutral if no interventions
  if (interventionsShown > 0) {
    const responseRate = interventionsAccepted / interventionsShown;
    responseScore = Math.round(responseRate * 100);
  }
  factors.push({ score: responseScore, weight: 0.25 });

  // ── Factor 3: Breaks taken ────────────────────────────────────────────────
  const breaks = stats.breaksTaken || 0;
  let breakScore;
  if (breaks === 0 && scrollMinutes > 30) breakScore = 30;
  else if (breaks === 0) breakScore = 70;
  else if (breaks === 1) breakScore = 80;
  else if (breaks === 2) breakScore = 90;
  else breakScore = 100;
  factors.push({ score: breakScore, weight: 0.20 });

  // ── Factor 4: Session diversity (spread across sites vs. one binge) ───────
  const siteCount = Object.keys(stats.siteStats || {}).length;
  let diversityScore;
  if (siteCount === 0) diversityScore = 80;
  else if (siteCount === 1) diversityScore = 60;
  else if (siteCount === 2) diversityScore = 75;
  else diversityScore = 90;
  factors.push({ score: diversityScore, weight: 0.15 });

  // ── Factor 5: Longest single session penalty (ideal < 20 min) ────────────
  const longestMin = (stats.longestSession || 0) / 60000;
  let sessionScore;
  if (longestMin < 10) sessionScore = 100;
  else if (longestMin < 20) sessionScore = 90;
  else if (longestMin < 30) sessionScore = 70;
  else if (longestMin < 45) sessionScore = 50;
  else if (longestMin < 60) sessionScore = 30;
  else sessionScore = 10;
  factors.push({ score: sessionScore, weight: 0.10 });

  // ── Weighted average ───────────────────────────────────────────────────────
  const totalWeight = factors.reduce((sum, f) => sum + f.weight, 0);
  const rawScore = factors.reduce((sum, f) => sum + f.score * f.weight, 0) / totalWeight;

  // ── Trend bonus/penalty (max ±5 pts) ──────────────────────────────────────
  let trendAdjust = 0;
  if (history.length >= 2) {
    const recent = history.slice(-3);
    const avgRecent = recent.reduce((s, d) => s + (d.wellnessScore || 75), 0) / recent.length;
    trendAdjust = rawScore > avgRecent ? 2 : rawScore < avgRecent ? -2 : 0;
  }

  return Math.max(0, Math.min(100, Math.round(rawScore + trendAdjust)));
}

/**
 * Generate human-readable insight messages from stats.
 * @param {object} stats
 * @param {number} score
 * @returns {string[]} Array of insight strings
 */
export function generateInsights(stats, score) {
  const insights = [];
  const scrollMinutes = Math.round((stats.totalScrollTime || 0) / 60000);
  const longestMin = Math.round((stats.longestSession || 0) / 60000);
  const breaks = stats.breaksTaken || 0;
  const sites = Object.keys(stats.siteStats || {});

  if (score >= 85) {
    insights.push('<i class="fa-solid fa-star" style="color:#fcd34d"></i> Excellent digital wellness today! You\'re in great control.');
  } else if (score >= 70) {
    insights.push('<i class="fa-solid fa-circle-check" style="color:#10b981"></i> Good balance today. Keep it up!');
  } else if (score >= 50) {
    insights.push('<i class="fa-solid fa-bolt" style="color:#f59e0b"></i> Moderate scrolling detected. Consider a few more breaks.');
  } else {
    insights.push('<i class="fa-solid fa-circle-xmark" style="color:#ef4444"></i> Heavy scrolling day. Tomorrow is a fresh start!');
  }

  if (scrollMinutes > 0) {
    insights.push(`<i class="fa-solid fa-mobile-screen" style="color:#a78bfa"></i> ${scrollMinutes} min total on social media today.`);
  }

  if (longestMin >= 30) {
    insights.push(`<i class="fa-solid fa-clock" style="color:#f59e0b"></i> Your longest session was ${longestMin} min — try keeping sessions under 20 min.`);
  }

  if (breaks === 0 && scrollMinutes > 20) {
    insights.push('<i class="fa-solid fa-lightbulb" style="color:#fcd34d"></i> No breaks taken today. Even a 5-min break can reset your focus.');
  } else if (breaks > 0) {
    insights.push(`<i class="fa-solid fa-mug-hot" style="color:#10b981"></i> ${breaks} break${breaks > 1 ? 's' : ''} taken — great habit!`);
  }

  if (sites.length > 0) {
    const topSite = sites.reduce((a, b) => {
      const aTime = stats.siteStats[a]?.time || 0;
      const bTime = stats.siteStats[b]?.time || 0;
      return aTime > bTime ? a : b;
    });
    const topMin = Math.round((stats.siteStats[topSite]?.time || 0) / 60000);
    if (topMin > 10) {
      insights.push(`<i class="fa-solid fa-chart-bar" style="color:#06b6d4"></i> Most time on ${topSite} (${topMin} min).`);
    }
  }

  return insights;
}

/**
 * Generate an AI-style heuristic summary of what the user likely viewed.
 * This is the local fallback for the "Summarize my session" feature.
 * @param {object} sessionData - { site, capturedTexts, scrollDistance, duration }
 * @returns {string} Markdown-formatted summary
 */
export function generateLocalSummary(sessionData) {
  const { site, capturedTexts = [], scrollDistance = 0, duration = 0 } = sessionData;
  const minutes = Math.round(duration / 60000);
  const scrollMeters = (scrollDistance / 96 / 39.37).toFixed(1); // px → inches → meters

  // Deduplicate and filter captured texts
  const unique = [...new Set(capturedTexts.map((t) => t.trim()).filter((t) => t.length > 15))];
  const sample = unique.slice(0, 5);

  const lines = [
    `**Session on ${site}** — ${minutes} min, ${scrollMeters}m of scrolling`,
    '',
    '**You likely saw content about:**',
  ];

  if (sample.length > 0) {
    sample.forEach((t) => {
      const truncated = t.length > 80 ? t.slice(0, 80) + '…' : t;
      lines.push(`• ${truncated}`);
    });
  } else {
    lines.push('• Various posts and videos (content not captured)');
  }

  lines.push('');
  lines.push('_Nothing critical missed — you\'re all caught up!_ 🧘');

  // Future API hook: replace this function body with a Gemini API call
  // when the user provides an API key in settings.
  // See: utils/ai-engine.js → summarizeWithAPI()

  return lines.join('\n');
}

/**
 * Placeholder for future Gemini API summarization.
 * Currently returns null (falls back to generateLocalSummary).
 * @param {object} sessionData
 * @param {string|null} apiKey
 * @returns {Promise<string|null>}
 */
export async function summarizeWithAPI(sessionData, apiKey = null) {
  if (!apiKey) return null;
  // TODO: Implement Gemini API call here when API key is provided
  // const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-pro:generateContent', ...);
  return null;
}

/**
 * Format milliseconds into a human-readable string.
 * @param {number} ms
 * @returns {string}
 */
export function formatDuration(ms) {
  if (!ms || ms < 1000) return '0s';
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

/**
 * Get the wellness score color based on score value.
 * @param {number} score
 * @returns {string} CSS color
 */
export function getScoreColor(score) {
  if (score >= 80) return '#10b981'; // emerald
  if (score >= 65) return '#06b6d4'; // cyan
  if (score >= 50) return '#f59e0b'; // amber
  if (score >= 35) return '#f97316'; // orange
  return '#ef4444';                   // red
}

/**
 * Get wellness label from score.
 * @param {number} score
 * @returns {string}
 */
export function getScoreLabel(score) {
  if (score >= 85) return 'Excellent';
  if (score >= 70) return 'Good';
  if (score >= 55) return 'Fair';
  if (score >= 40) return 'Low';
  return 'Critical';
}
