/**
 * MindGuard – dashboard.js
 * Analytics Dashboard Controller.
 * Pulls data from chrome.storage.local (via background.js messaging),
 * renders Chart.js charts, populates stat cards, and handles settings.
 */

'use strict';

// ─── Utility Helpers ──────────────────────────────────────────────────────────

/** Format milliseconds into human-readable "Xh Ym" or "Ym" */
function msToHuman(ms) {
  if (!ms || ms <= 0) return '0m';
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes}m`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

/** Get a date key for N days ago in YYYY-MM-DD */
function dateKey(daysAgo = 0) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return d.toISOString().split('T')[0];
}

/** Get an array of YYYY-MM-DD keys for the last N days (oldest first) */
function lastNDays(n) {
  return Array.from({ length: n }, (_, i) => dateKey(n - 1 - i));
}

/** Short day label like "Mon 26" */
function shortDayLabel(isoKey) {
  const d = new Date(isoKey + 'T12:00:00'); // noon avoids TZ edge case
  return d.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric' });
}

/** Send a message to the background service worker */
function bgMessage(payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(payload, (response) => {
      if (chrome.runtime.lastError) {
        reject(chrome.runtime.lastError);
      } else {
        resolve(response);
      }
    });
  });
}

/** Show a brief toast notification */
function showToast(message, duration = 2000) {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), duration);
}

// ─── Chart.js global style defaults ──────────────────────────────────────────
Chart.defaults.color = 'rgba(250,247,242,0.45)';
Chart.defaults.font.family = 'Sora, sans-serif';
Chart.defaults.font.size = 11;

// ─── Tab Navigation ───────────────────────────────────────────────────────────
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.section').forEach(s => s.classList.remove('visible'));
    btn.classList.add('active');
    document.getElementById(`section-${btn.dataset.tab}`).classList.add('visible');
  });
});

// ─── Open full-page dashboard ─────────────────────────────────────────────────
document.getElementById('btnOpenFull')?.addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') });
});

// ─── Chart instances (store references to update later) ──────────────────────
let sparkChartInstance   = null;
let trendsBarInstance    = null;
let timeSavedInstance    = null;

// ─── Render: Overview Stat Cards ─────────────────────────────────────────────
function renderOverview(analytics) {
  const days7 = lastNDays(7);
  const days7Last = lastNDays(14).slice(0, 7);

  // Total lifetime interventions
  document.getElementById('stat-interventions').textContent =
    analytics.totalInterventions.toLocaleString();

  // Total time saved
  document.getElementById('stat-time-saved').textContent =
    msToHuman(analytics.totalTimeSavedMs);

  // Today's count
  const todayCount = analytics.dailyLog[dateKey(0)]?.interventions ?? 0;
  document.getElementById('stat-today').textContent = todayCount;

  // Streak: consecutive days with at least 1 intervention
  let streak = 0;
  for (let i = 0; i < 30; i++) {
    const key = dateKey(i);
    if ((analytics.dailyLog[key]?.interventions ?? 0) > 0) {
      streak++;
    } else {
      break;
    }
  }
  document.getElementById('stat-streak').textContent = streak > 0 ? `${streak} day${streak > 1 ? 's' : ''}` : '—';

  // Week-over-week delta on interventions card
  const thisWeek = days7.reduce((sum, k) => sum + (analytics.dailyLog[k]?.interventions ?? 0), 0);
  const lastWeek = days7Last.reduce((sum, k) => sum + (analytics.dailyLog[k]?.interventions ?? 0), 0);
  const delta = document.getElementById('stat-interventions-delta');
  if (lastWeek > 0) {
    delta.style.display = 'inline-block';
    if (thisWeek < lastWeek) {
      delta.className = 'stat-delta trend-down';
      delta.textContent = `↓ ${lastWeek - thisWeek} vs last week`;
    } else if (thisWeek > lastWeek) {
      delta.className = 'stat-delta trend-up';
      delta.textContent = `↑ ${thisWeek - lastWeek} vs last week`;
    } else {
      delta.className = 'stat-delta trend-same';
      delta.textContent = '= same as last week';
    }
  }

  // 7-day spark chart
  const sparkData = days7.map(k => analytics.dailyLog[k]?.interventions ?? 0);
  renderSparkChart(days7.map(shortDayLabel), sparkData);
}

// ─── Render: Spark / Mini Bar Chart ──────────────────────────────────────────
function renderSparkChart(labels, data) {
  const ctx = document.getElementById('sparkChart');
  if (!ctx) return;

  if (sparkChartInstance) sparkChartInstance.destroy();

  sparkChartInstance = new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [{
        data,
        backgroundColor: data.map((v, i) =>
          i === data.length - 1
            ? 'rgba(168,213,194,0.8)'
            : 'rgba(127,181,160,0.35)'
        ),
        borderRadius: 4,
        borderSkipped: false,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: ctx => ` ${ctx.parsed.y} intervention${ctx.parsed.y !== 1 ? 's' : ''}`,
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          border: { display: false },
          ticks: { font: { size: 10 } },
        },
        y: {
          grid: { color: 'rgba(255,255,255,0.05)' },
          border: { display: false },
          ticks: { stepSize: 1, font: { size: 10 } },
          min: 0,
        },
      },
    },
  });
}

// ─── Render: Site Breakdown Bars ──────────────────────────────────────────────
function renderSiteBreakdown(analytics) {
  const container = document.getElementById('siteBreakdown');
  if (!container) return;

  // Tally interventions per site from dailyLog entries
  // dailyLog entries don't store per-site breakdowns in this architecture,
  // so we show an aggregated note. For a real deployment you'd add per-site
  // tracking in the dailyLog. Here we display top-level stats gracefully.
  const total = analytics.totalInterventions;

  if (total === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">📊</div>
        <p>No data yet.<br>Browse some sites to see results.</p>
      </div>`;
    return;
  }

  // Derive simulated site data from stored siteLog if available
  const siteLog = analytics.siteLog || {};
  const sites = Object.entries(siteLog).sort((a, b) => b[1] - a[1]).slice(0, 5);

  if (sites.length === 0) {
    container.innerHTML = `
      <div style="font-size:12.5px; color: var(--muted); line-height:1.7;">
        ${total} total intervention${total > 1 ? 's' : ''} recorded.<br>
        Per-site breakdown builds up over time.
      </div>`;
    return;
  }

  const maxVal = sites[0][1];
  container.innerHTML = sites.map(([site, count]) => `
    <div class="site-row">
      <span class="site-name">${site}</span>
      <div class="site-bar-bg">
        <div class="site-bar-fill" style="width:${(count / maxVal) * 100}%"></div>
      </div>
      <span class="site-count">${count}</span>
    </div>
  `).join('');
}

// ─── Render: Trends Section Charts ────────────────────────────────────────────
function renderTrends(analytics) {
  const days = lastNDays(7);
  const labels = days.map(shortDayLabel);

  const interventionsData = days.map(k => analytics.dailyLog[k]?.interventions ?? 0);
  const timeSavedData     = days.map(k =>
    Math.round((analytics.dailyLog[k]?.timeSavedMs ?? 0) / 60000)
  );

  // Bar chart: interventions
  const barCtx = document.getElementById('trendsBarChart');
  if (barCtx) {
    if (trendsBarInstance) trendsBarInstance.destroy();
    trendsBarInstance = new Chart(barCtx, {
      type: 'bar',
      data: {
        labels,
        datasets: [{
          label: 'Triggers',
          data: interventionsData,
          backgroundColor: 'rgba(127,181,160,0.4)',
          borderColor: 'rgba(168,213,194,0.8)',
          borderWidth: 1.5,
          borderRadius: 6,
          borderSkipped: false,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: 'rgba(26,42,36,0.9)',
            borderColor: 'rgba(127,181,160,0.3)',
            borderWidth: 1,
          },
        },
        scales: {
          x: { grid: { display: false }, border: { display: false } },
          y: {
            grid: { color: 'rgba(255,255,255,0.05)' },
            border: { display: false },
            min: 0,
            ticks: { stepSize: 1 },
          },
        },
      },
    });
  }

  // Line chart: time saved
  const lineCtx = document.getElementById('timeSavedChart');
  if (lineCtx) {
    if (timeSavedInstance) timeSavedInstance.destroy();
    timeSavedInstance = new Chart(lineCtx, {
      type: 'line',
      data: {
        labels,
        datasets: [{
          label: 'Minutes saved',
          data: timeSavedData,
          borderColor: 'rgba(168,213,194,0.9)',
          backgroundColor: 'rgba(127,181,160,0.08)',
          borderWidth: 2,
          pointBackgroundColor: 'rgba(168,213,194,0.9)',
          pointRadius: 4,
          pointHoverRadius: 6,
          fill: true,
          tension: 0.4,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: 'rgba(26,42,36,0.9)',
            borderColor: 'rgba(127,181,160,0.3)',
            borderWidth: 1,
            callbacks: {
              label: ctx => ` ${ctx.parsed.y} min saved`,
            },
          },
        },
        scales: {
          x: { grid: { display: false }, border: { display: false } },
          y: {
            grid: { color: 'rgba(255,255,255,0.05)' },
            border: { display: false },
            min: 0,
          },
        },
      },
    });
  }

  // Weekly summary text
  const weeklyDiv = document.getElementById('weeklySummary');
  if (weeklyDiv) {
    const weekTotal = interventionsData.reduce((a, b) => a + b, 0);
    const weekTimeMins = timeSavedData.reduce((a, b) => a + b, 0);
    const busiestDay = days[interventionsData.indexOf(Math.max(...interventionsData))];
    const busiestLabel = busiestDay ? shortDayLabel(busiestDay) : '—';

    if (weekTotal === 0) {
      weeklyDiv.innerHTML = `<div style="color:var(--muted);font-size:13px;">No interventions this week. Either you've been very mindful, or MindGuard needs more time on those sites! 🌿</div>`;
    } else {
      weeklyDiv.innerHTML = `
        <div>📌 <strong>${weekTotal}</strong> intervention${weekTotal !== 1 ? 's' : ''} this week</div>
        <div>⏱ Approximately <strong>${weekTimeMins} minute${weekTimeMins !== 1 ? 's' : ''}</strong> of doomscrolling interrupted</div>
        <div>📅 Busiest day: <strong>${busiestLabel}</strong> with ${Math.max(...interventionsData)} trigger${Math.max(...interventionsData) !== 1 ? 's' : ''}</div>
        <div style="margin-top:4px;font-size:12px;color:var(--muted);">
          ${weekTotal >= 5 ? '⚠️ High activity week. Consider reducing social media time.' : '✅ Relatively low activity. Great mindfulness!'}
        </div>
      `;
    }
  }
}

// ─── Render: History Log ──────────────────────────────────────────────────────
function renderHistory(analytics) {
  const container = document.getElementById('historyList');
  if (!container) return;

  const log = analytics.dailyLog || {};
  const sortedDays = Object.keys(log).sort((a, b) => b.localeCompare(a));

  if (sortedDays.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">🗓</div>
        <p>No history yet.<br>Once MindGuard saves you from a doomscroll,<br>events will appear here.</p>
      </div>`;
    return;
  }

  container.innerHTML = sortedDays.slice(0, 30).map(day => {
    const entry = log[day];
    const isToday = day === dateKey(0);
    const isYesterday = day === dateKey(1);
    const dateDisplay = isToday ? 'Today' : isYesterday ? 'Yesterday' : shortDayLabel(day);
    const timeSavedMin = Math.round((entry.timeSavedMs || 0) / 60000);

    return `
      <div class="glass" style="padding:12px 14px; display:flex; justify-content:space-between; align-items:center;">
        <div>
          <div style="font-size:13px;color:var(--cream);font-weight:500;">${dateDisplay}</div>
          <div style="font-size:11px;color:var(--muted);margin-top:3px;">
            ${timeSavedMin > 0 ? `~${timeSavedMin}m of scrolling interrupted` : 'Intervention recorded'}
          </div>
        </div>
        <div style="text-align:right;">
          <div style="font-family:'Fraunces',serif;font-size:22px;font-weight:300;color:var(--sage-lt);">${entry.interventions}</div>
          <div style="font-size:10px;color:var(--muted);">trigger${entry.interventions !== 1 ? 's' : ''}</div>
        </div>
      </div>
    `;
  }).join('');
}

// ─── Load & Populate Settings ─────────────────────────────────────────────────
async function loadSettings() {
  try {
    const res = await bgMessage({ type: 'GET_SETTINGS' });
    const s = res?.settings || {};

    const scrollInput   = document.getElementById('set-scroll');
    const timeInput     = document.getElementById('set-time');
    const cooldownInput = document.getElementById('set-cooldown');

    if (scrollInput)   scrollInput.value   = s.maxScrollPixels ?? 30000;
    if (timeInput)     timeInput.value     = Math.round((s.maxActiveTimeMs ?? 900000) / 60000);
    if (cooldownInput) cooldownInput.value = Math.round((s.interventionCooldownMs ?? 300000) / 60000);
  } catch (err) {
    console.warn('[MindGuard Dashboard] Could not load settings:', err);
  }
}

// ─── Save Settings Handler ────────────────────────────────────────────────────
document.getElementById('btnSaveSettings')?.addEventListener('click', async () => {
  const scroll   = parseInt(document.getElementById('set-scroll')?.value   || '30000', 10);
  const time     = parseInt(document.getElementById('set-time')?.value     || '15',    10);
  const cooldown = parseInt(document.getElementById('set-cooldown')?.value || '5',     10);

  const settings = {
    maxScrollPixels:       Math.max(1000, scroll),
    maxActiveTimeMs:       Math.max(1, time)     * 60 * 1000,
    interventionCooldownMs: Math.max(1, cooldown) * 60 * 1000,
  };

  try {
    await bgMessage({ type: 'SAVE_SETTINGS', settings });
    showToast('✓ Settings saved');
  } catch (err) {
    showToast('⚠ Could not save settings');
    console.error('[MindGuard Dashboard] Save failed:', err);
  }
});

// ─── Reset Analytics Handler ──────────────────────────────────────────────────
document.getElementById('btnReset')?.addEventListener('click', async () => {
  const confirmed = window.confirm(
    'Reset all MindGuard analytics?\n\nThis will clear your history, trends, and statistics. This cannot be undone.'
  );
  if (!confirmed) return;

  try {
    await bgMessage({ type: 'RESET_ANALYTICS' });
    showToast('Analytics reset');
    await loadAndRenderAll(); // Refresh dashboard
  } catch (err) {
    showToast('⚠ Reset failed');
  }
});

// ─── Main Data Load & Render ──────────────────────────────────────────────────
async function loadAndRenderAll() {
  try {
    const res = await bgMessage({ type: 'GET_ANALYTICS' });
    const analytics = res?.data || { totalInterventions: 0, totalTimeSavedMs: 0, dailyLog: {} };

    renderOverview(analytics);
    renderSiteBreakdown(analytics);
    renderTrends(analytics);
    renderHistory(analytics);
  } catch (err) {
    console.warn('[MindGuard Dashboard] Failed to load analytics:', err.message);
    // Background might not be up yet (MV3 service worker sleeping)
    // Try reading directly from storage as fallback
    chrome.storage.local.get(['analytics'], (result) => {
      const analytics = result.analytics || { totalInterventions: 0, totalTimeSavedMs: 0, dailyLog: {} };
      renderOverview(analytics);
      renderSiteBreakdown(analytics);
      renderTrends(analytics);
      renderHistory(analytics);
    });
  }
}

// ─── Detect full-page vs popup mode ──────────────────────────────────────────
if (window.outerWidth > 500) {
  document.body.classList.add('full-page');
}

// ─── Init ─────────────────────────────────────────────────────────────────────
(async function init() {
  await Promise.all([loadAndRenderAll(), loadSettings()]);
})();

// Refresh every 30 seconds while dashboard is open
setInterval(loadAndRenderAll, 30_000);
