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
 * Uses TF-inspired keyword extraction on captured text snippets.
 * @param {object} sessionData - { site, capturedTexts, scrollDistance, duration, intent, doomScore }
 * @returns {string} Markdown-formatted summary
 */
export function generateLocalSummary(sessionData) {
  const {
    site         = 'the feed',
    capturedTexts = [],
    scrollDistance = 0,
    duration       = 0,
    intent         = 'unknown',
    doomScore      = 0,
  } = sessionData;

  const minutes      = Math.round(duration / 60000);
  const scrollMeters = (scrollDistance / 96 / 39.37).toFixed(1);
  const scorePercent = Math.round((doomScore || 0) * 100);

  // ── Clean and filter snippets ──────────────────────────────────────────────
  const JUNK_RE = /^(like|share|comment|follow|views?|reply|retweet|repost|save|send|watch|read more|see more|sponsored|promoted|advertisement|just now|\d+[kmb]?\s*(likes?|views?|followers?)|•|\.)+$/i;

  const snippets = capturedTexts
    .map((t) => t.trim())
    .filter((t) => t.length > 20 && !JUNK_RE.test(t));

  const uniqueSnippets = [...new Set(snippets)];

  // ── Keyword extraction ─────────────────────────────────────────────────────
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
    'youre','hes','shes','were','theyre','ive','ill','id','its',
  ]);

  const wordFreq = {};
  for (const snippet of uniqueSnippets) {
    const words = snippet
      .toLowerCase()
      .replace(/[^a-z0-9\s'-]/g, ' ')
      .split(/\s+/);
    for (const word of words) {
      const clean = word.replace(/^['-]+|['-]+$/g, '');
      if (clean.length < 3 || STOPWORDS.has(clean)) continue;
      wordFreq[clean] = (wordFreq[clean] || 0) + 1;
    }
  }

  // Sort by frequency, take top keywords
  const topKeywords = Object.entries(wordFreq)
    .filter(([, count]) => count >= 1)
    .sort(([, a], [, b]) => b - a)
    .slice(0, 12)
    .map(([word]) => word);

  // ── Build topic clusters ───────────────────────────────────────────────────
  // Group snippets that share a top keyword
  const topicMap = {};
  for (const keyword of topKeywords.slice(0, 6)) {
    const related = uniqueSnippets.filter((s) =>
      s.toLowerCase().includes(keyword)
    );
    if (related.length > 0) topicMap[keyword] = related[0]; // best example snippet
  }

  // ── Format snippet as a readable bullet ───────────────────────────────────
  function formatSnippet(text) {
    const t = text.replace(/\s+/g, ' ').trim();
    return t.length > 100 ? t.slice(0, 97) + '…' : t;
  }

  // ── Site display name ──────────────────────────────────────────────────────
  const siteNames = {
    'facebook.com': 'Facebook',
    'instagram.com': 'Instagram',
    'tiktok.com': 'TikTok',
    'youtube.com': 'YouTube',
    'x.com': 'X (Twitter)',
    'reddit.com': 'Reddit',
    'pinterest.com': 'Pinterest',
  };
  const siteName = siteNames[site] || site;

  // ── Intent label ──────────────────────────────────────────────────────────
  const intentLabel = {
    research:      '🔍 Research',
    entertainment: '🎬 Entertainment',
    habitual:      '🔁 Habitual Scrolling',
    unknown:       '📱 General Browsing',
  }[intent] || '📱 General Browsing';

  // ── Build the summary ─────────────────────────────────────────────────────
  const lines = [];

  // Header stats
  lines.push(`**📊 ${siteName} — ${minutes > 0 ? minutes + ' min' : 'brief session'}**`);
  if (parseFloat(scrollMeters) > 0) {
    lines.push(`_${scrollMeters}m scrolled · ${intentLabel} · Doom score ${scorePercent}%_`);
  } else {
    lines.push(`_${intentLabel} · Doom score ${scorePercent}%_`);
  }
  lines.push('');

  if (topKeywords.length > 0) {
    lines.push('**🔑 Main topics you encountered:**');
    // Show top keywords as a tag-style list
    const tagLine = topKeywords.slice(0, 8).map((k) => `\`${k}\``).join('  ');
    lines.push(tagLine);
    lines.push('');
  }

  // Sample snippets grouped by topic
  if (Object.keys(topicMap).length > 0) {
    lines.push('**💬 Content that appeared in your feed:**');
    let count = 0;
    for (const [, snippet] of Object.entries(topicMap)) {
      if (count >= 4) break;
      lines.push(`• ${formatSnippet(snippet)}`);
      count++;
    }
    lines.push('');
  } else if (uniqueSnippets.length > 0) {
    // Fallback: just show some snippets if topic clustering didn't work
    lines.push('**💬 Content snippets from your session:**');
    uniqueSnippets.slice(0, 4).forEach((s) => {
      lines.push(`• ${formatSnippet(s)}`);
    });
    lines.push('');
  } else {
    lines.push('_Content details unavailable for this session — text capture may not have matched this page layout._');
    lines.push('');
  }

  // Wellness note
  if (scorePercent >= 70) {
    lines.push('⚠️ **High doom-scroll score detected.** This session had a lot of passive, habit-driven content.');
  } else if (intent === 'research') {
    lines.push('✅ **Purposeful browsing detected.** You seemed to be looking for something specific.');
  } else {
    lines.push('🧘 _You\'re all caught up. Nothing critical missed._');
  }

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
