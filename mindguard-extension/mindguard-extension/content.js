/**
 * MindGuard – content.js
 * Detection Engine: Injected into target websites via manifest content_scripts.
 * Tracks scroll distance, time spent, and active focus.
 * Renders the intervention overlay when triggered by the background script.
 */

(function () {
  'use strict';

  // ─── Guard: prevent double-injection ───────────────────────────────────────
  if (window.__mindguardInjected) return;
  window.__mindguardInjected = true;

  // ─── State ──────────────────────────────────────────────────────────────────
  const state = {
    scrollPixels: 0,         // Cumulative pixels scrolled this session
    lastScrollY: window.scrollY,
    sessionStartTime: Date.now(),
    activeTime: 0,           // ms actually focused on this tab
    lastFocusTime: document.hasFocus() ? Date.now() : null,
    isTabActive: document.hasFocus(),
    interventionActive: false,
    reportInterval: null,
    scrollBuffer: 0,         // Throttle buffer
    throttleTimer: null,
  };

  // ─── Hostname for logging ────────────────────────────────────────────────────
  const hostname = location.hostname.replace(/^www\./, '');

  // ─── Scroll Tracking (throttled at 200ms) ───────────────────────────────────
  function handleScroll() {
    if (state.interventionActive) return;

    // Throttle: accumulate scroll in buffer, flush every 200ms
    const currentY = window.scrollY;
    const delta = Math.abs(currentY - state.lastScrollY);
    state.scrollBuffer += delta;
    state.lastScrollY = currentY;

    if (!state.throttleTimer) {
      state.throttleTimer = setTimeout(() => {
        state.scrollPixels += state.scrollBuffer;
        state.scrollBuffer = 0;
        state.throttleTimer = null;
      }, 200);
    }
  }

  // ─── Focus / Blur Tracking ───────────────────────────────────────────────────
  function handleFocus() {
    state.isTabActive = true;
    state.lastFocusTime = Date.now();
  }

  function handleBlur() {
    if (state.isTabActive && state.lastFocusTime) {
      state.activeTime += Date.now() - state.lastFocusTime;
    }
    state.isTabActive = false;
    state.lastFocusTime = null;
  }

  // ─── Visibility Change (handles tab switching) ───────────────────────────────
  function handleVisibilityChange() {
    if (document.visibilityState === 'visible') {
      handleFocus();
    } else {
      handleBlur();
    }
  }

  // ─── Compute current active time ─────────────────────────────────────────────
  function getCurrentActiveTime() {
    let total = state.activeTime;
    if (state.isTabActive && state.lastFocusTime) {
      total += Date.now() - state.lastFocusTime;
    }
    return total;
  }

  // ─── Periodic Report to Background Script ───────────────────────────────────
  // Reports every 5 seconds so background can check thresholds
  function startReporting() {
    state.reportInterval = setInterval(() => {
      if (state.interventionActive) return;

      const payload = {
        type: 'TRACKING_UPDATE',
        hostname,
        scrollPixels: state.scrollPixels,
        activeTimeMs: getCurrentActiveTime(),
        timestamp: Date.now(),
      };

      chrome.runtime.sendMessage(payload).catch(() => {
        // Background may not be ready yet; silently ignore
      });
    }, 5000);
  }

  // ─── Intervention Overlay ────────────────────────────────────────────────────
  /**
   * Creates a full-screen, un-bypassable modal overlay injected directly
   * into the page DOM. All content is rendered inside an iframe pointing
   * to intervention.html so styles are fully isolated from the host page.
   */
  function showIntervention(catImageUrl) {
    if (state.interventionActive) return;
    state.interventionActive = true;

    // Prevent scrolling on host page
    document.documentElement.style.overflow = 'hidden';

    // Build wrapper div
    const wrapper = document.createElement('div');
    wrapper.id = '__mindguard-overlay__';
    wrapper.style.cssText = `
      position: fixed !important;
      top: 0 !important; left: 0 !important;
      width: 100vw !important; height: 100vh !important;
      z-index: 2147483647 !important;
      background: rgba(0, 0, 0, 0.0) !important;
      pointer-events: all !important;
    `;

    // Use an iframe for full CSS isolation
    const iframe = document.createElement('iframe');
    const iframeSrc = chrome.runtime.getURL('intervention.html');
    iframe.src = iframeSrc;
    iframe.style.cssText = `
      width: 100% !important;
      height: 100% !important;
      border: none !important;
      display: block !important;
    `;
    iframe.allow = 'autoplay';

    wrapper.appendChild(iframe);
    document.documentElement.appendChild(wrapper);

    // Once iframe loads, pass the cat image URL and site name to it
    iframe.addEventListener('load', () => {
      try {
        iframe.contentWindow.postMessage(
          { type: 'MINDGUARD_INIT', catImageUrl, hostname },
          '*'
        );
      } catch (e) {
        // Cross-origin safety; the iframe is our own extension page so this should work
      }
    });

    // Listen for close signal from the intervention iframe
    window.addEventListener('message', function onMessage(event) {
      if (event.data?.type === 'MINDGUARD_CLOSE') {
        closeIntervention(wrapper);
        window.removeEventListener('message', onMessage);
      }
    });
  }

  function closeIntervention(wrapper) {
    wrapper?.remove();
    document.documentElement.style.overflow = '';
    state.interventionActive = false;

    // Reset session counters after a successful intervention
    state.scrollPixels = 0;
    state.activeTime = 0;
    state.lastFocusTime = state.isTabActive ? Date.now() : null;

    // Notify background that intervention was completed
    chrome.runtime.sendMessage({
      type: 'INTERVENTION_COMPLETED',
      hostname,
      timestamp: Date.now(),
    }).catch(() => {});
  }

  // ─── Message Listener (from background.js) ───────────────────────────────────
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.type === 'TRIGGER_INTERVENTION') {
      showIntervention(message.catImageUrl || '');
      sendResponse({ ok: true });
    }

    if (message.type === 'GET_STATUS') {
      sendResponse({
        scrollPixels: state.scrollPixels,
        activeTimeMs: getCurrentActiveTime(),
        hostname,
      });
    }

    return true; // Keep message channel open for async responses
  });

  // ─── Event Listeners ────────────────────────────────────────────────────────
  window.addEventListener('scroll', handleScroll, { passive: true });
  window.addEventListener('focus', handleFocus);
  window.addEventListener('blur', handleBlur);
  document.addEventListener('visibilitychange', handleVisibilityChange);

  // ─── Kick Off ───────────────────────────────────────────────────────────────
  startReporting();

  // Clean up on page unload
  window.addEventListener('beforeunload', () => {
    clearInterval(state.reportInterval);
    clearTimeout(state.throttleTimer);

    // Final sync report
    chrome.runtime.sendMessage({
      type: 'SESSION_END',
      hostname,
      scrollPixels: state.scrollPixels,
      activeTimeMs: getCurrentActiveTime(),
      timestamp: Date.now(),
    }).catch(() => {});
  });

})();
