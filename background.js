/**
 * MindGuard – background.js
 * Central Brain / Service Worker (Manifest V3)
 * Aggregates tracking data, checks thresholds, triggers interventions,
 * fetches cat images, and persists all analytics to chrome.storage.local.
 */

'use strict';

// ─── Default Settings & Constants ────────────────────────────────────────────
const DEFAULTS = {
  maxScrollPixels: 30000,      // ~30k px ≈ roughly 15 full-screen lengths
  maxActiveTimeMs: 15 * 60 * 1000, // 15 minutes
  catApiUrl: 'https://api.thecatapi.com/v1/images/search?mime_types=gif,jpg,png&limit=1',
  interventionCooldownMs: 5 * 60 * 1000, // 5 min cooldown before re-triggering
};

// ─── In-Memory Session Store ──────────────────────────────────────────────────
// Keyed by hostname. Resets per session (browser restart = service worker restart).
const sessions = new Map();
// Track last intervention time per hostname to enforce cooldown
const lastIntervention = new Map();

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Get or initialize a per-site session object. */
function getSession(hostname) {
  if (!sessions.has(hostname)) {
    sessions.set(hostname, {
      scrollPixels: 0,
      activeTimeMs: 0,
      lastUpdate: Date.now(),
    });
  }
  return sessions.get(hostname);
}

/** Load settings from storage (with defaults). */
async function getSettings() {
  return new Promise((resolve) => {
    chrome.storage.local.get(['settings'], (result) => {
      resolve({ ...DEFAULTS, ...(result.settings || {}) });
    });
  });
}

/** Load analytics log from storage. */
async function getAnalytics() {
  return new Promise((resolve) => {
    chrome.storage.local.get(['analytics'], (result) => {
      resolve(result.analytics || {
        totalInterventions: 0,
        totalTimeSavedMs: 0,
        dailyLog: {},        // { "YYYY-MM-DD": { interventions, timeSavedMs, scrollPixels } }
      });
    });
  });
}

/** Persist updated analytics to storage. */
async function saveAnalytics(analytics) {
  return new Promise((resolve) => {
    chrome.storage.local.set({ analytics }, resolve);
  });
}

/** Get today's date key in YYYY-MM-DD format. */
function todayKey() {
  return new Date().toISOString().split('T')[0];
}

/** Fetch a random cat image from The Cat API. */
async function fetchCatImage() {
  try {
    const response = await fetch(DEFAULTS.catApiUrl, {
      headers: { 'x-api-key': '' }, // Public tier, no key needed
    });
    if (!response.ok) throw new Error(`Cat API error: ${response.status}`);
    const data = await response.json();
    return data[0]?.url || null;
  } catch (err) {
    console.warn('[MindGuard] Could not fetch cat image:', err.message);
    // Fallback: a reliable static cat image URL
    return 'https://cataas.com/cat/gif';
  }
}

// ─── Threshold Check & Intervention Trigger ───────────────────────────────────

async function checkThresholds(hostname, tabId) {
  const session = getSession(hostname);
  const settings = await getSettings();

  const scrollBreached = session.scrollPixels >= settings.maxScrollPixels;
  const timeBreached   = session.activeTimeMs >= settings.maxActiveTimeMs;

  if (!scrollBreached && !timeBreached) return;

  // Enforce cooldown – don't hammer the user repeatedly
  const now = Date.now();
  const lastTime = lastIntervention.get(hostname) || 0;
  if (now - lastTime < settings.interventionCooldownMs) return;

  lastIntervention.set(hostname, now);

  console.log(`[MindGuard] Threshold breached on ${hostname}:`, {
    scrollBreached,
    timeBreached,
    scrollPixels: session.scrollPixels,
    activeTimeMs: session.activeTimeMs,
  });

  // Fetch cat image
  const catImageUrl = await fetchCatImage();

  // Send intervention trigger to the content script in the active tab
  try {
    await chrome.tabs.sendMessage(tabId, {
      type: 'TRIGGER_INTERVENTION',
      catImageUrl,
      reason: scrollBreached ? 'scroll' : 'time',
      hostname,
    });
  } catch (err) {
    console.warn('[MindGuard] Could not send trigger to tab:', err.message);
    return;
  }

  // Show a desktop notification as a secondary signal
  chrome.notifications.create(`mindguard-${Date.now()}`, {
    type: 'basic',
    iconUrl: 'icons/icon48.png',
    title: '🐱 MindGuard: Time for a Break!',
    message: scrollBreached
      ? `You've scrolled a lot on ${hostname}. Take a breath!`
      : `You've spent 15+ minutes on ${hostname}. Your brain needs rest.`,
    priority: 2,
  });

  // Log the intervention to analytics
  await recordIntervention(hostname, session.activeTimeMs);
}

/** Record an intervention event in the analytics log. */
async function recordIntervention(hostname, timeSavedMs) {
  const analytics = await getAnalytics();
  const key = todayKey();

  if (!analytics.dailyLog[key]) {
    analytics.dailyLog[key] = { interventions: 0, timeSavedMs: 0, scrollPixelsSaved: 0 };
  }

  analytics.totalInterventions += 1;
  analytics.totalTimeSavedMs += timeSavedMs;
  analytics.dailyLog[key].interventions += 1;
  analytics.dailyLog[key].timeSavedMs += timeSavedMs;

  // Trim log to last 90 days
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 90);
  for (const dateKey of Object.keys(analytics.dailyLog)) {
    if (new Date(dateKey) < cutoff) delete analytics.dailyLog[dateKey];
  }

  await saveAnalytics(analytics);
}

// ─── Message Router ────────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const tabId = sender.tab?.id;

  switch (message.type) {

    // Periodic update from content.js
    case 'TRACKING_UPDATE': {
      const session = getSession(message.hostname);
      session.scrollPixels = message.scrollPixels;
      session.activeTimeMs = message.activeTimeMs;
      session.lastUpdate   = message.timestamp;

      // Check thresholds asynchronously
      if (tabId) {
        checkThresholds(message.hostname, tabId);
      }

      sendResponse({ ok: true });
      break;
    }

    // Content script signals session ended (page unload)
    case 'SESSION_END': {
      const session = getSession(message.hostname);
      session.scrollPixels = message.scrollPixels;
      session.activeTimeMs = message.activeTimeMs;
      // Don't delete; keep for potential re-navigation back to same site
      sendResponse({ ok: true });
      break;
    }

    // Content script signals user completed the intervention
    case 'INTERVENTION_COMPLETED': {
      // Reset session so user gets a fresh slate after completing breathing
      sessions.delete(message.hostname);
      lastIntervention.set(message.hostname, Date.now()); // Keep cooldown active
      sendResponse({ ok: true });
      break;
    }

    // Dashboard requests a fresh cat image (for preview)
    case 'FETCH_CAT_IMAGE': {
      fetchCatImage().then((url) => sendResponse({ url }));
      return true; // Async response
    }

    // Dashboard requests full analytics
    case 'GET_ANALYTICS': {
      getAnalytics().then((data) => sendResponse({ data }));
      return true;
    }

    // Dashboard saves new settings
    case 'SAVE_SETTINGS': {
      chrome.storage.local.set({ settings: message.settings }, () => {
        sendResponse({ ok: true });
      });
      return true;
    }

    // Dashboard requests current settings
    case 'GET_SETTINGS': {
      getSettings().then((s) => sendResponse({ settings: s }));
      return true;
    }

    // Dashboard resets all analytics (for testing)
    case 'RESET_ANALYTICS': {
      const blank = { totalInterventions: 0, totalTimeSavedMs: 0, dailyLog: {} };
      saveAnalytics(blank).then(() => sendResponse({ ok: true }));
      return true;
    }
  }

  return false; // Synchronous handlers completed
});

// ─── Alarm: Periodic Keepalive & Cleanup ─────────────────────────────────────
// MV3 service workers sleep; alarms keep things ticking for alarm-based features.

chrome.alarms.create('mindguard-keepalive', { periodInMinutes: 1 });

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'mindguard-keepalive') {
    // Sweep stale sessions (older than 30 min of inactivity)
    const cutoff = Date.now() - 30 * 60 * 1000;
    for (const [host, session] of sessions) {
      if (session.lastUpdate < cutoff) {
        sessions.delete(host);
      }
    }
  }
});

// ─── Extension Install / Update Handler ───────────────────────────────────────
chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === 'install') {
    // Set default settings on first install
    chrome.storage.local.set({
      settings: {
        maxScrollPixels: DEFAULTS.maxScrollPixels,
        maxActiveTimeMs: DEFAULTS.maxActiveTimeMs,
        interventionCooldownMs: DEFAULTS.interventionCooldownMs,
      },
    });
    console.log('[MindGuard] Extension installed. Default settings applied.');
  }
});

console.log('[MindGuard] Background service worker started.');
