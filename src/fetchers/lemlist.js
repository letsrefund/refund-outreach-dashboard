const https = require('https');
const { RateLimiter } = require('../utils/rate-limiter');
const { classifyReply } = require('../classifier/reply-classifier');
const db = require('../db/database');

const limiter = new RateLimiter(20, 2000);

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
  const apiKey = process.env.LEMLIST_API_KEY;
  if (!apiKey) throw new Error('LEMLIST_API_KEY not set');
  const basicAuth = Buffer.from(`:${apiKey}`).toString('base64');
  return {
    'Authorization': `Basic ${basicAuth}`,
    'Content-Type': 'application/json'
  };
}

async function fetchCampaigns() {
  const headers = getHeaders();
  await limiter.acquire();
  const campaigns = await httpsGet('api.lemlist.com', '/api/campaigns', headers);
  if (!Array.isArray(campaigns)) return [];
  return campaigns.map(c => ({
    id: c._id,
    source: 'lemlist',
    name: c.name || 'Unnamed',
    status: c.status || null,
    created_at: c.createdAt || null
  }));
}

async function fetchCampaignStats(campaignId, date) {
  const headers = getHeaders();
  const startDate = new Date(date).toISOString();
  const endDate = new Date(date + 'T23:59:59.999Z').toISOString();
  const path = `/api/v2/campaigns/${campaignId}/stats?startDate=${startDate}&endDate=${endDate}`;

  await limiter.acquire();
  const stats = await httpsGet('api.lemlist.com', path, headers);

  return {
    campaign_id: campaignId,
    snapshot_date: date,
    source: 'lemlist',
    emails_sent: stats.messagesSent || 0,
    emails_opened: stats.opened || 0,
    emails_clicked: stats.clicked || 0,
    emails_replied: stats.replied || 0,
    emails_bounced: stats.messagesBounced || 0,
    emails_unsubscribed: 0
  };
}

async function fetchActivitiesForDay(date) {
  const headers = getHeaders();
  const path = `/api/activities?fromDate=${date}&toDate=${date}&limit=1000`;

  await limiter.acquire();
  const activities = await httpsGet('api.lemlist.com', path, headers);

  if (!Array.isArray(activities)) return [];

  if (activities.length >= 100) {
    console.warn(`  [lemlist] Warning: ${activities.length} activities on ${date}, may be truncated`);
  }

  return activities;
}

function processActivities(activities, date) {
  // Group by campaign + step for step_metrics
  const stepMap = {}; // key: campaignId:stepNumber
  const replies = [];
  const bounceEvents = [];

  for (const a of activities) {
    const type = (a.type || '').toLowerCase();
    const campaignId = a.campaignId;
    const stepNum = a.stepNumber || 1;
    const key = `${campaignId}:${stepNum}`;

    if (!stepMap[key]) {
      stepMap[key] = {
        campaign_id: campaignId,
        snapshot_date: date,
        step_number: stepNum,
        emails_sent: 0,
        emails_replied: 0,
        emails_bounced: 0
      };
    }

    if (type.includes('emailssent') || type === 'emailsent') {
      stepMap[key].emails_sent++;
    }
    if (type.includes('emailsreplied') || type === 'emailreplied') {
      stepMap[key].emails_replied++;
      const classified = classifyReply(a.replyText || a.text || null);
      replies.push({
        campaign_id: campaignId,
        source: 'lemlist',
        lead_email: a.leadEmail || null,
        reply_date: date,
        sentiment: classified.sentiment,
        sentiment_keywords: JSON.stringify(classified.keywords),
        reply_snippet: (a.replyText || a.text || '').substring(0, 200) || null,
        step_number: stepNum
      });
    }
    if (type.includes('emailsbounced') || type === 'emailbounced') {
      stepMap[key].emails_bounced++;
      const email = a.leadEmail || '';
      const domain = email.includes('@') ? email.split('@')[1].toLowerCase() : null;
      bounceEvents.push({
        campaign_id: campaignId,
        source: 'lemlist',
        lead_email: email || null,
        bounce_date: date,
        domain: domain,
        step_number: stepNum
      });
    }
  }

  return {
    stepMetrics: Object.values(stepMap),
    replies,
    bounces: bounceEvents
  };
}

async function fetchForDate(date) {
  console.log(`[lemlist] Fetching data for ${date}...`);
  const logId = db.startFetchLog('lemlist', 'daily', date);
  const errors = [];
  let campaignsProcessed = 0;
  let activitiesProcessed = 0;

  try {
    // 1. Get campaign list and upsert
    const campaigns = await fetchCampaigns();
    for (const c of campaigns) {
      db.upsertCampaign(c);
    }

    // 2. Per-campaign stats for daily_snapshots
    for (const c of campaigns) {
      try {
        const snapshot = await fetchCampaignStats(c.id, date);
        db.upsertDailySnapshot(snapshot);
        campaignsProcessed++;
      } catch (err) {
        errors.push(`Campaign ${c.name}: ${err.message}`);
      }
    }

    // 3. Activities for step_metrics, replies, bounces
    const activities = await fetchActivitiesForDay(date);
    activitiesProcessed = activities.length;
    const processed = processActivities(activities, date);

    for (const step of processed.stepMetrics) {
      try { db.upsertStepMetric(step); } catch (e) { /* skip if campaign not in DB */ }
    }

    // Derive campaign-level daily_snapshots from activities (overrides fetchCampaignStats zeros)
    const campaignTotals = {};
    for (const step of processed.stepMetrics) {
      const cid = step.campaign_id;
      if (!campaignTotals[cid]) {
        campaignTotals[cid] = {
          campaign_id: cid, snapshot_date: date, source: 'lemlist',
          emails_sent: 0, emails_opened: 0, emails_clicked: 0,
          emails_replied: 0, emails_bounced: 0, emails_unsubscribed: 0
        };
      }
      campaignTotals[cid].emails_sent += step.emails_sent;
      campaignTotals[cid].emails_replied += step.emails_replied;
      campaignTotals[cid].emails_bounced += step.emails_bounced;
    }
    for (const snap of Object.values(campaignTotals)) {
      try { db.upsertDailySnapshot(snap); } catch (e) { /* skip */ }
    }
    for (const reply of processed.replies) {
      try { db.upsertReply(reply); } catch (e) { /* skip duplicates */ }
    }
    for (const bounce of processed.bounces) {
      try { db.upsertBounce(bounce); } catch (e) { /* skip duplicates */ }
    }

    console.log(`[lemlist] Done: ${campaignsProcessed} campaigns, ${activitiesProcessed} activities`);
    db.completeFetchLog(logId, 'completed', campaignsProcessed, activitiesProcessed, errors.length ? errors : null);
  } catch (err) {
    console.error(`[lemlist] Error: ${err.message}`);
    db.completeFetchLog(logId, 'failed', campaignsProcessed, activitiesProcessed, [err.message]);
    throw err;
  }
}

/**
 * Backfill daily_snapshots for the timeline chart.
 * Fetches campaign list once, then per-campaign stats for each historical day.
 * Uses the same upsert pattern as fetchForDate so daily cron runs never double-count.
 */
async function backfillTimeline(startDate, endDate) {
  const { eachDay } = require('../utils/date-helpers');

  const campaigns = await fetchCampaigns();
  for (const c of campaigns) db.upsertCampaign(c);

  const dates = eachDay(startDate, endDate);
  console.log(`[lemlist] Timeline backfill via activities: ${dates.length} days`);

  for (const date of dates) {
    try {
      const activities = await fetchActivitiesForDay(date);

      const campaignMap = {};
      for (const a of activities) {
        const cid = a.campaignId;
        if (!cid) continue;
        if (!campaignMap[cid]) {
          campaignMap[cid] = {
            campaign_id: cid, snapshot_date: date, source: 'lemlist',
            emails_sent: 0, emails_opened: 0, emails_clicked: 0,
            emails_replied: 0, emails_bounced: 0, emails_unsubscribed: 0
          };
        }
        const type = (a.type || '').toLowerCase();
        if (type.includes('emailssent') || type === 'emailsent') campaignMap[cid].emails_sent++;
        if (type.includes('emailsreplied') || type === 'emailreplied') campaignMap[cid].emails_replied++;
        if (type.includes('emailsbounced') || type === 'emailbounced') campaignMap[cid].emails_bounced++;
        if (type.includes('emailsopened') || type === 'emailopened') campaignMap[cid].emails_opened++;
        if (type.includes('emailsclicked') || type === 'emailclicked') campaignMap[cid].emails_clicked++;
      }

      for (const snapshot of Object.values(campaignMap)) {
        try { db.upsertDailySnapshot(snapshot); } catch (e) { /* skip if campaign not in DB */ }
      }
    } catch (err) {
      console.error(`[lemlist] Timeline backfill error ${date}:`, err.message);
    }
    await new Promise(r => setTimeout(r, 200));
  }
  console.log('[lemlist] Timeline backfill complete.');
}

module.exports = { fetchForDate, fetchCampaigns, backfillTimeline };
