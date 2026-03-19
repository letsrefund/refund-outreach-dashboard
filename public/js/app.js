// State
let state = {
  source: 'all',
  dateRange: '30d',
  start: null,
  end: null
};

let charts = {};

function getDateRange() {
  const now = new Date();
  const end = now.toISOString().split('T')[0];
  let start;
  switch (state.dateRange) {
    case '7d': start = daysAgo(7); break;
    case '30d': start = daysAgo(30); break;
    case '90d': start = daysAgo(90); break;
    case 'month': {
      const d = new Date(now.getFullYear(), now.getMonth(), 1);
      start = d.toISOString().split('T')[0];
      break;
    }
    case 'all': start = '2024-01-01'; break;
    default: start = daysAgo(30);
  }
  return { start, end };
}

function daysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString().split('T')[0];
}

// --- UI Updates ---

function setSource(src) {
  state.source = src;
  document.querySelectorAll('.tab-button').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.source === src);
  });
  refreshAll();
}

function setDateRange(range) {
  state.dateRange = range;
  document.querySelectorAll('.date-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.range === range);
  });
  refreshAll();
}

function destroyCharts() {
  Object.values(charts).forEach(c => { try { c.destroy(); } catch(e) {} });
  charts = {};
}

async function refreshAll() {
  const { start, end } = getDateRange();
  const src = state.source;

  // Show loading state on KPI cards immediately
  document.getElementById('kpiGrid').innerHTML = `
    <div class="metric-card"><div class="metric-label">Total Emails Sent</div><div class="metric-value" style="color:#6b7280">...</div></div>
    <div class="metric-card"><div class="metric-label">Reply Rate</div><div class="metric-value" style="color:#6b7280">...</div></div>
    ${src !== 'lemlist' ? '<div class="metric-card"><div class="metric-label">Positive Reply Rate</div><div class="metric-value" style="color:#6b7280">...</div></div>' : ''}
    <div class="metric-card"><div class="metric-label">Bounce Rate</div><div class="metric-value" style="color:#6b7280">...</div></div>
    <div class="metric-card"><div class="metric-label">Delivered</div><div class="metric-value" style="color:#6b7280">...</div></div>
  `;
  document.getElementById('lastUpdated').textContent = `${start} to ${end}`;

  // Destroy all charts before re-rendering
  destroyCharts();

  // Load charts/tables immediately from DB (fast)
  try {
    const [daily, campaignData, ranking, repliesData, bounceData, abData] =
      await Promise.all([
        api.getDaily(start, end, src),
        api.getCampaigns(start, end, 'reply_rate', 'desc', src),
        api.getRanking(start, end, 5),
        api.getReplies(start, end, 'all'),
        api.getBounceDomains(start, end),
        api.getAbTests(start, end)
      ]);

    renderTimeline(daily);
    renderCampaignTable(campaignData);
    renderRanking(ranking);
    renderReplies(repliesData);
    renderBounces(bounceData);
    renderAbTests(abData);
  } catch (err) {
    console.error('Charts/tables error:', err);
  }

  // Load KPI cards — Instantly is live, Lemlist comes from pre-computed cache
  try {
    const overview = await api.getOverview(start, end, src);
    // If Lemlist cache isn't warm yet, show Instantly data + a note
    if (overview._meta?.cache_warming) {
      document.getElementById('kpiGrid').innerHTML += `
        <div style="grid-column:1/-1;font-size:0.8rem;color:#f59e0b;padding:0.5rem 0;">
          ⏳ Lemlist KPIs loading in background (~2 min on first start) — Instantly data shown below
        </div>`;
    }
    renderKPIs(overview);
    renderPlatformComparison(overview);
  } catch (err) {
    console.error('Overview error:', err);
    document.getElementById('kpiGrid').innerHTML =
      '<div class="metric-card"><div class="metric-label" style="color:#ef4444">Failed to load overview</div></div>';
  }
}

// --- Renderers ---

function renderKPIs(data) {
  const c = data.combined;
  const sent = c.total_sent || 0;
  const delivered = sent - (c.total_bounced || 0);
  const deliveryPct = sent > 0 ? ((delivered / sent) * 100).toFixed(1) : '0.0';

  const posRate = c.positive_reply_rate || '0.00';
  const posCount = c.total_positive_replies || 0;
  const showPositive = state.source !== 'lemlist';
  const positiveSubtitle = state.source === 'all'
    ? `${posCount.toLocaleString()} positive replies (Instantly only)`
    : `${posCount.toLocaleString()} positive replies`;

  document.getElementById('kpiGrid').innerHTML = `
    <div class="metric-card">
      <div class="metric-label">Total Emails Sent</div>
      <div class="metric-value">${sent.toLocaleString()}</div>
      <div class="metric-subtitle">${state.dateRange === '7d' ? 'Last 7 days' : state.dateRange === '30d' ? 'Last 30 days' : state.dateRange}</div>
    </div>
    <div class="metric-card">
      <div class="metric-label">Reply Rate</div>
      <div class="metric-value positive">${c.reply_rate}%</div>
      <div class="metric-subtitle">${(c.total_replied || 0).toLocaleString()} replies</div>
    </div>
    ${showPositive ? `
    <div class="metric-card">
      <div class="metric-label">Positive Reply Rate</div>
      <div class="metric-value positive">${posRate}%</div>
      <div class="metric-subtitle">${positiveSubtitle}</div>
    </div>` : ''}
    <div class="metric-card">
      <div class="metric-label">Bounce Rate</div>
      <div class="metric-value ${parseFloat(c.bounce_rate) > 3 ? 'warning' : ''}">${c.bounce_rate}%</div>
      <div class="metric-subtitle">${(c.total_bounced || 0).toLocaleString()} bounces</div>
    </div>
    <div class="metric-card">
      <div class="metric-label">Delivered</div>
      <div class="metric-value">${delivered.toLocaleString()}</div>
      <div class="metric-subtitle">${deliveryPct}% delivery rate</div>
    </div>
  `;
}

function renderTimeline(data) {
  // Destroy only the timeline chart (not all charts)
  if (charts.timeline) { try { charts.timeline.destroy(); } catch(e) {} delete charts.timeline; }

  const canvas = document.getElementById('timelineChart');
  const container = canvas.parentElement;

  // Remove any existing empty state
  const existing = container.querySelector('.timeline-empty');
  if (existing) existing.remove();

  if (data.data && data.data.length > 0) {
    canvas.style.display = '';
    charts.timeline = createTimelineChart(canvas.getContext('2d'), data.data);
  } else {
    canvas.style.display = 'none';
    const msg = document.createElement('div');
    msg.className = 'empty-state timeline-empty';
    msg.textContent = 'No data for this period — refreshes daily at 8:00 AM and 8:00 PM CET';
    container.appendChild(msg);
  }
}

function renderPlatformComparison(data) {
  const ctx = document.getElementById('platformChart');
  const container = document.getElementById('platformChartContainer');
  if (!ctx || !container) return;
  if (data.platforms && Object.keys(data.platforms).length > 1) {
    container.style.display = 'block';
    charts.platform = createPlatformChart(ctx.getContext('2d'), data.platforms);
  } else {
    container.style.display = 'none';
  }
}

function renderCampaignTable(data) {
  const tbody = document.getElementById('campaignTableBody');
  if (!data.campaigns || data.campaigns.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-state">No campaign data yet</td></tr>';
    return;
  }

  tbody.innerHTML = data.campaigns.map(c => {
    // Positive reply rate only available for Instantly (total_interested from CRM)
    const posRate = (c.source === 'instantly' && c.positive_reply_rate != null) ? c.positive_reply_rate : null;
    const posDisplay = posRate !== null ? `${posRate}%` : '—';
    return `
    <tr>
      <td>${escHtml(c.name)}</td>
      <td><span class="badge-source badge-${c.source}">${c.source}</span></td>
      <td class="mono">${c.total_sent.toLocaleString()}</td>
      <td class="mono">${c.total_replied}</td>
      <td class="mono ${c.reply_rate >= 5 ? 'positive' : ''}">${c.reply_rate}%</td>
      <td class="mono ${posRate > 0 ? 'positive' : ''}">${posDisplay}</td>
      <td class="mono ${c.bounce_rate > 3 ? 'warning' : ''}">${c.bounce_rate}%</td>
    </tr>
  `}).join('');
}

function renderRanking(data) {
  const bestEl = document.getElementById('bestCampaigns');
  const worstEl = document.getElementById('worstCampaigns');

  if (!data.best || data.best.length === 0) {
    bestEl.innerHTML = '<div class="empty-state">Not enough data (min 10 emails)</div>';
    worstEl.innerHTML = '';
    return;
  }

  bestEl.innerHTML = data.best.map((c, i) => `
    <div style="display:flex;justify-content:space-between;padding:0.5rem 0;border-bottom:1px solid #1f2937;">
      <span>${i + 1}. ${escHtml(c.name)} <span class="badge-source badge-${c.source}">${c.source}</span></span>
      <span class="mono positive">${c.reply_rate}% <span style="color:#6b7280;font-size:0.75rem">(${c.total_sent} sent)</span></span>
    </div>
  `).join('');

  worstEl.innerHTML = data.worst.map((c, i) => `
    <div style="display:flex;justify-content:space-between;padding:0.5rem 0;border-bottom:1px solid #1f2937;">
      <span>${i + 1}. ${escHtml(c.name)} <span class="badge-source badge-${c.source}">${c.source}</span></span>
      <span class="mono danger">${c.reply_rate}% <span style="color:#6b7280;font-size:0.75rem">(${c.total_sent} sent)</span></span>
    </div>
  `).join('');
}

function renderReplies(data) {
  // Sentiment chart
  const ctx = document.getElementById('sentimentChart');
  if (ctx && data.summary) {
    charts.sentiment = createSentimentChart(ctx.getContext('2d'), data.summary);
  }

  // Reply list
  const tbody = document.getElementById('replyTableBody');
  if (!data.replies || data.replies.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-state">No replies tracked yet</td></tr>';
    return;
  }

  tbody.innerHTML = data.replies.slice(0, 20).map(r => `
    <tr>
      <td>${r.reply_date}</td>
      <td>${escHtml(r.campaign_name || '')}</td>
      <td>${r.lead_email ? maskEmail(r.lead_email) : '-'}</td>
      <td><span class="badge badge-${r.sentiment}">${r.sentiment}</span></td>
      <td>${r.step_number ? 'Step ' + r.step_number : '-'}</td>
    </tr>
  `).join('');
}

function renderBounces(data) {
  const tbody = document.getElementById('bounceTableBody');
  if (!data.domains || data.domains.length === 0) {
    tbody.innerHTML = '<tr><td colspan="3" class="empty-state">No bounce data yet</td></tr>';
    return;
  }

  tbody.innerHTML = data.domains.map(d => `
    <tr>
      <td class="mono">${escHtml(d.domain || 'unknown')}</td>
      <td class="mono">${d.bounce_count}</td>
      <td>${d.campaigns_affected} campaign${d.campaigns_affected > 1 ? 's' : ''}</td>
    </tr>
  `).join('');
}

function renderAbTests(data) {
  const container = document.getElementById('abTestContainer');
  if (!data.groups || Object.keys(data.groups).length === 0) {
    container.innerHTML = '<div class="empty-state">No A/B tests detected. Name campaigns with v1/v2 or A/B suffixes.</div>';
    return;
  }

  container.innerHTML = Object.entries(data.groups).map(([group, variants]) => {
    const maxRate = Math.max(...variants.map(v => v.reply_rate));
    return `
      <div class="ab-group">
        <div class="ab-group-title">${escHtml(group)}</div>
        <div class="ab-variants">
          ${variants.map(v => `
            <div class="ab-variant ${v.reply_rate === maxRate && variants.length > 1 ? 'ab-winner' : ''}">
              <div class="ab-variant-name">${escHtml(v.ab_variant)} - ${escHtml(v.name)}</div>
              <div class="ab-variant-rate">${v.reply_rate}%</div>
              <div class="ab-variant-detail">${v.total_sent} sent / ${v.total_replied} replies</div>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }).join('');
}

// --- Helpers ---

function escHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function maskEmail(email) {
  const [user, domain] = email.split('@');
  if (!domain) return email;
  return user.substring(0, 2) + '***@' + domain;
}

// --- Init ---

window.addEventListener('DOMContentLoaded', () => {
  refreshAll();
});
