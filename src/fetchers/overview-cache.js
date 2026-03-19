/**
 * Pre-computed overview cache for Lemlist KPIs + per-campaign breakdowns.
 *
 * Lemlist requires ~87 sequential API calls to aggregate across all campaigns,
 * which takes ~10s. We pre-compute the 5 standard time ranges once per day
 * (and on server startup) so the overview route is always an instant cache hit.
 *
 * The same loop that computes workspace totals also captures per-campaign data,
 * which the campaign table uses instead of the inaccurate daily_snapshots.
 *
 * Instantly uses a single aggregate endpoint for the overview, so it stays live per-request.
 */

const https = require('https');
const { today, daysAgo } = require('../utils/date-helpers');
const { getPositiveRepliesGroupedByCampaign } = require('../db/database');

// ---- In-memory caches ----
// Workspace KPI totals: key = "YYYY-MM-DD|YYYY-MM-DD"
const lemlistCache = new Map();
// Per-campaign breakdowns: key = "YYYY-MM-DD|YYYY-MM-DD"
const campaignBreakdownCache = new Map();
let refreshInProgress = false;

function getStandardPeriods() {
  const t = today();
  const firstOfMonth = new Date();
  firstOfMonth.setDate(1);
  const monthStart = firstOfMonth.toISOString().split('T')[0];

  return [
    { key: `${daysAgo(7)}|${t}`,   start: daysAgo(7),   end: t },
    { key: `${daysAgo(30)}|${t}`,  start: daysAgo(30),  end: t },
    { key: `${daysAgo(90)}|${t}`,  start: daysAgo(90),  end: t },
    { key: `${monthStart}|${t}`,   start: monthStart,   end: t },
    { key: `2024-01-01|${t}`,      start: '2024-01-01', end: t },
  ];
}

// ---- Lemlist API helpers ----

function httpsGetLemlist(path, headers) {
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname: 'api.lemlist.com', path, method: 'GET', headers }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        if (res.statusCode === 429) { resolve({ _rateLimited: true }); return; }
        try { resolve(JSON.parse(data)); }
        catch (e) { resolve({}); }
      });
    });
    req.on('error', () => resolve({}));
    req.end();
  });
}

// Simple A/B extraction (mirrors database.js logic)
function extractAbInfo(name) {
  let m = name.match(/^(.+?)\s+v(\d+)$/i);
  if (m) return { group: m[1].trim(), variant: `v${m[2]}` };
  m = name.match(/^(.+?)\s+([A-C])$/);
  if (m) return { group: m[1].trim(), variant: m[2] };
  m = name.match(/^(.+?)\s*[-–]\s*(?:test|variant)\s*(\d+|[a-c])$/i);
  if (m) return { group: m[1].trim(), variant: m[2] };
  return { group: null, variant: null };
}

/**
 * Compute Lemlist workspace totals AND per-campaign breakdown for a date range.
 * Returns { workspace: {...}, breakdown: [{id, name, source, total_sent, ...}] }
 */
async function computeLemlistPeriod(start, end) {
  const apiKey = process.env.LEMLIST_API_KEY;
  if (!apiKey) return null;

  const basicAuth = Buffer.from(`:${apiKey}`).toString('base64');
  const headers = { 'Authorization': `Basic ${basicAuth}`, 'Content-Type': 'application/json' };

  const campaigns = await httpsGetLemlist('/api/campaigns', headers);
  if (!Array.isArray(campaigns)) return null;

  const startISO = new Date(start).toISOString();
  const endISO   = new Date(end + 'T23:59:59.999Z').toISOString();

  let sent = 0, replied = 0, bounced = 0, opened = 0;
  const breakdown = [];

  for (const c of campaigns) {
    // No channels filter → includes email + LinkedIn messages (matching Lemlist's native multi-channel view).
    // channels=["email"] was previously used but excluded LinkedIn messages/replies from sequences.
    const path = `/api/v2/campaigns/${c._id}/stats?startDate=${startISO}&endDate=${endISO}`;
    let stats = await httpsGetLemlist(path, headers);

    if (stats._rateLimited) {
      await new Promise(r => setTimeout(r, 3000));
      stats = await httpsGetLemlist(path, headers);
    }

    const cSent    = stats.messagesSent    || 0;
    const cReplied = stats.replied         || 0;
    const cBounced = stats.messagesBounced || 0;
    const cOpened  = stats.opened          || 0;

    sent    += cSent;
    replied += cReplied;
    bounced += cBounced;
    opened  += cOpened;

    if (cSent > 0) {
      const ab = extractAbInfo(c.name || '');
      breakdown.push({
        id:            c._id,
        name:          c.name || 'Unnamed',
        source:        'lemlist',
        ab_group:      ab.group,
        ab_variant:    ab.variant,
        status:        c.status || null,
        total_sent:    cSent,
        total_replied: cReplied,
        total_bounced: cBounced,
        reply_rate:    parseFloat(((cReplied / cSent) * 100).toFixed(2)),
        bounce_rate:   parseFloat(((cBounced / cSent) * 100).toFixed(2)),
      });
    }

    await new Promise(r => setTimeout(r, 120)); // 120ms → well under 20req/2s
  }

  // Enrich breakdown with positive reply counts from DB (single batch query)
  const positiveMap = getPositiveRepliesGroupedByCampaign(start, end);
  let totalPositive = 0;
  for (const entry of breakdown) {
    const pos = positiveMap[entry.id] || 0;
    entry.total_positive_replies = pos;
    entry.positive_reply_rate = entry.total_sent > 0
      ? parseFloat(((pos / entry.total_sent) * 100).toFixed(2))
      : 0;
    totalPositive += pos;
  }

  return {
    workspace: {
      total_sent: sent,
      total_replied: replied,
      total_bounced: bounced,
      total_opened: opened,
      total_positive_replies: totalPositive,
      positive_reply_rate: sent > 0 ? parseFloat(((totalPositive / sent) * 100).toFixed(2)) : 0,
    },
    breakdown,
  };
}

// ---- Public API ----

/** Get cached Lemlist workspace totals for a date range. Returns null if not cached yet. */
function getCachedLemlist(start, end) {
  return lemlistCache.get(`${start}|${end}`) || null;
}

/** Get cached per-campaign Lemlist breakdown for a date range. Returns null if not cached. */
function getCampaignBreakdown(start, end) {
  return campaignBreakdownCache.get(`${start}|${end}`) || null;
}

/**
 * Find the closest cached campaign breakdown within a 2-day tolerance.
 * Handles midnight date rollover when cached end date drifts by 1 day.
 */
function findCampaignBreakdownMatch(start, end) {
  const reqStart = new Date(start).getTime();
  const reqEnd   = new Date(end).getTime();
  const TWO_DAYS = 2 * 86400000;

  let best = null;
  let bestDiff = Infinity;

  for (const [key, data] of campaignBreakdownCache.entries()) {
    const [kStart, kEnd] = key.split('|');
    const diff = Math.abs(new Date(kStart).getTime() - reqStart)
               + Math.abs(new Date(kEnd).getTime()   - reqEnd);
    if (diff <= TWO_DAYS && diff < bestDiff) {
      best = data;
      bestDiff = diff;
    }
  }
  return best;
}

/** Refresh all 5 standard periods in the background. Runs sequentially to stay under rate limits. */
async function refreshAll() {
  if (refreshInProgress) return;
  refreshInProgress = true;
  console.log('[overview-cache] Starting Lemlist overview + campaign breakdown refresh...');

  const periods = getStandardPeriods();
  for (const p of periods) {
    try {
      const result = await computeLemlistPeriod(p.start, p.end);
      if (result) {
        lemlistCache.set(p.key, { ...result.workspace, computedAt: new Date().toISOString() });
        campaignBreakdownCache.set(p.key, result.breakdown);
        console.log(`[overview-cache] ${p.start}→${p.end}: ${result.workspace.total_sent} sent, ${result.breakdown.length} campaigns with activity`);
      }
    } catch (err) {
      console.error(`[overview-cache] Error for ${p.key}:`, err.message);
    }
  }

  refreshInProgress = false;
  console.log('[overview-cache] Refresh complete.');
}

/** Kick off a background refresh (non-blocking). */
function scheduleRefresh() {
  setImmediate(() => refreshAll().catch(err => console.error('[overview-cache]', err.message)));
}

/** Return all cached workspace entries as array of { key, start, end, data } for fuzzy matching. */
function getAllCached() {
  const result = [];
  for (const [key, data] of lemlistCache.entries()) {
    const [start, end] = key.split('|');
    result.push({ key, start, end, data });
  }
  return result;
}

module.exports = {
  getCachedLemlist,
  getCampaignBreakdown,
  findCampaignBreakdownMatch,
  getAllCached,
  refreshAll,
  scheduleRefresh,
  getStandardPeriods,
};
