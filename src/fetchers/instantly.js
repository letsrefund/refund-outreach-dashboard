const https = require('https');
const db = require('../db/database');

// Special pseudo-campaign used to store workspace-level daily totals for the timeline chart.
// Per-campaign Instantly daily snapshots are NOT stored because the Instantly API returns
// identical workspace totals for all campaigns when using single-day + campaign_id queries.
// Per-campaign data is fetched live in the campaigns route using multi-day date ranges.
const WORKSPACE_ID = 'instantly_workspace';

function httpsGet(hostname, path, headers) {
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname, path, method: 'GET', headers }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          reject(new Error(`Parse error: ${e.message}`));
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function getHeaders() {
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey) throw new Error('INSTANTLY_API_KEY not set');
  return {
    'Authorization': `Bearer ${apiKey}`,
    'Content-Type': 'application/json'
  };
}

async function fetchCampaigns() {
  const headers = getHeaders();
  let allCampaigns = [];
  let startingAfter = null;

  // Paginate through all campaigns
  while (true) {
    let path = '/api/v2/campaigns?limit=100';
    if (startingAfter) path += `&starting_after=${startingAfter}`;

    const response = await httpsGet('api.instantly.ai', path, headers);
    const items = response.items || (Array.isArray(response) ? response : []);
    if (items.length === 0) break;

    allCampaigns = allCampaigns.concat(items);
    startingAfter = response.next_starting_after;
    if (!startingAfter) break;
  }

  return allCampaigns.map(c => ({
    id: c.id,
    source: 'instantly',
    name: c.name || 'Unnamed',
    status: c.status !== undefined ? String(c.status) : null,
    created_at: c.timestamp_created || null
  }));
}

/**
 * Fetch workspace-level daily total for a single date (no campaign_id filter).
 * The Instantly API returns correct totals without campaign_id even for single-day ranges.
 */
async function fetchWorkspaceTotalForDate(date) {
  const headers = getHeaders();
  const path = `/api/v2/campaigns/analytics/overview?start_date=${date}&end_date=${date}`;

  const response = await httpsGet('api.instantly.ai', path, headers);
  const data = response.data || response;

  return {
    campaign_id: WORKSPACE_ID,
    snapshot_date: date,
    source: 'instantly',
    emails_sent: data.emails_sent_count || 0,
    emails_opened: data.open_count_unique || 0,
    emails_clicked: data.link_click_count_unique || 0,
    emails_replied: data.reply_count || 0,
    emails_bounced: data.bounced_count || 0,
    emails_unsubscribed: data.unsubscribed_count || 0
  };
}

/**
 * Fetch per-campaign stats for a date range.
 *
 * Uses /api/v2/campaigns/analytics (NOT /overview) — this endpoint returns an array
 * with one entry per campaign, correctly filtered by date range.
 *
 * NOTE: /api/v2/campaigns/analytics/overview with campaign_id filter is BROKEN.
 * It returns identical workspace-level totals for every campaign_id supplied.
 * Never use that endpoint for per-campaign data.
 */
async function fetchAllCampaignStats(start, end) {
  const headers = getHeaders();

  // Single call returns all campaigns with activity in the date range
  let path = `/api/v2/campaigns/analytics?limit=100`;
  if (start) path += `&start_date=${start}`;
  if (end)   path += `&end_date=${end}`;

  const response = await httpsGet('api.instantly.ai', path, headers);
  const items = Array.isArray(response) ? response : [];

  return items.map(c => {
    const sent      = c.emails_sent_count         || 0;
    // Instantly native includes automatic replies (OOO, auto-responders) in its reply count.
    // reply_count = human replies; reply_count_automatic = auto-replies. Sum both to match native.
    const replied   = (c.reply_count || 0) + (c.reply_count_automatic || 0);
    const bounced   = c.bounced_count             || 0;
    // Use unique new leads contacted as reply rate denominator — matches Instantly native dashboard.
    // One lead may receive multiple follow-up emails, so per-email rate understates engagement.
    const contacted = c.new_leads_contacted_count || c.contacted_count || sent;

    return {
      id:            c.campaign_id,
      name:          c.campaign_name || 'Unnamed',
      source:        'instantly',
      ab_group:      null,
      ab_variant:    null,
      status:        c.campaign_status !== undefined ? String(c.campaign_status) : null,
      total_sent:    sent,
      total_replied: replied,
      total_bounced: bounced,
      reply_rate:    contacted > 0 ? parseFloat(((replied / contacted) * 100).toFixed(2)) : 0,
      bounce_rate:   sent      > 0 ? parseFloat(((bounced / sent)      * 100).toFixed(2)) : 0,
    };
  });
}

async function fetchForDate(date) {
  console.log(`[instantly] Fetching data for ${date}...`);
  const logId = db.startFetchLog('instantly', 'daily', date);
  const errors = [];
  let campaignsProcessed = 0;

  try {
    // 1. Get campaigns and upsert
    const campaigns = await fetchCampaigns();
    for (const c of campaigns) {
      db.upsertCampaign(c);
    }
    campaignsProcessed = campaigns.length;

    // 2. Ensure workspace pseudo-campaign exists (needed as FK for daily_snapshots)
    db.upsertCampaign({
      id: WORKSPACE_ID,
      source: 'instantly',
      name: 'Workspace (All Campaigns)',
      status: 'active',
      created_at: null
    });

    // 3. Store ONE workspace-level daily snapshot for the timeline chart.
    //    Per-campaign single-day queries return workspace totals for ALL campaigns —
    //    they would all be identical. We therefore skip per-campaign snapshots and
    //    use live multi-day API calls in the campaigns route instead.
    try {
      const workspace = await fetchWorkspaceTotalForDate(date);
      if (workspace.emails_sent > 0 || workspace.emails_replied > 0 || workspace.emails_bounced > 0) {
        db.upsertDailySnapshot(workspace);
      }
    } catch (err) {
      errors.push(`Workspace snapshot: ${err.message}`);
    }

    console.log(`[instantly] Done: ${campaignsProcessed} campaigns (1 workspace daily snapshot)`);
    db.completeFetchLog(logId, 'completed', campaignsProcessed, 0, errors.length ? errors : null);
  } catch (err) {
    console.error(`[instantly] Error: ${err.message}`);
    db.completeFetchLog(logId, 'failed', campaignsProcessed, 0, [err.message]);
    throw err;
  }
}

module.exports = { fetchForDate, fetchCampaigns, fetchAllCampaignStats };
