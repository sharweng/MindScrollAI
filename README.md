# 🧠 MindScroll AI — Chrome Extension

An AI-powered browser extension that detects doomscrolling patterns and gently intervenes with personalized wellness check-ins — without blocking technology itself.

---

## 🚀 How to Load in Chrome

1. Open Chrome and navigate to `chrome://extensions`
2. Enable **Developer mode** (toggle in the top-right corner)
3. Click **"Load unpacked"**
4. Select the `MindScrollAI` folder (this directory)
5. The extension appears in your toolbar — click the 🧠 icon!

---

## 📁 Project Structure

```
MindScrollAI/
├── manifest.json               # MV3 manifest
├── background/
│   └── service-worker.js       # Session tracking, alarms, wellness score
├── content/
│   ├── content.js              # Doomscroll detector + intervention overlay
│   └── content.css             # Overlay styles (injected into pages)
├── popup/
│   ├── popup.html              # Extension popup UI
│   ├── popup.css               # Glassmorphism popup styles
│   └── popup.js                # Popup logic
├── dashboard/
│   ├── dashboard.html          # Full analytics dashboard
│   ├── dashboard.css           # Dashboard styles
│   └── dashboard.js            # Charts, insights, settings
├── utils/
│   ├── storage.js              # chrome.storage wrappers
│   ├── ai-engine.js            # (future: API integration hooks)
│   └── analytics.js            # Wellness score computation & insights
└── assets/
    └── icons/                  # Extension icons (16, 32, 48, 128px)
```

---

## 🤖 AI Detection Signals

The local heuristic engine scores 5 signals to compute a **Doom Score (0–100%)**:

| Signal | Weight | Description |
|--------|--------|-------------|
| ⏱️ Time on page | 25% | Longer sessions = higher risk |
| 🌀 Scroll velocity | 20% | Faster scrolling = higher risk |
| 🔁 Content repetition | 20% | Seeing the same content loops |
| 📏 Session distance | 20% | Total pixels scrolled |
| 🌙 Time of day | 15% | Late night / early morning risk boost |

**Intent Classification:**
- `Research` — searching, deliberate pauses, short session
- `Entertainment` — varied content, moderate pace
- `Habitual` — fast, repetitive, long session → triggers intervention

---

## 🌐 Supported Platforms

TikTok · Instagram · Facebook · X / Twitter · YouTube · Reddit · Pinterest

---

## ✨ Features

- **Wellness Score (0–100)** — computed daily from all usage signals
- **Gentle Interventions** — slide-in overlay with 3 choices:
  - 🧘 Take a 5-min break (with countdown timer)
  - 📋 Summarize my session (local heuristic summary)
  - ⏱️ Set a focus timer (15 / 30 / 60 min)
- **Adaptive Thresholds** — learns from your accept/dismiss behavior
- **Full Dashboard** — 7-day trends, per-site breakdown, insights
- **100% Private** — all data stays in `chrome.storage.local`

---

## 🔮 Future / Premium Features

- **Gemini API Integration** — richer AI session summaries (API key opt-in)
- **Corporate Dashboard** — team-wide wellness analytics
- **Mobile Companion App** — sync with iOS/Android

---

## 🔒 Privacy

No data is collected, transmitted, or stored anywhere except your local browser storage (`chrome.storage.local`). This extension has zero external network requests.
