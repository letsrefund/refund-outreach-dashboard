const express = require('express');
const router = express.Router();
const { getDb } = require('../db/database');
const { defaultDateRange } = require('../utils/date-helpers');
const { findCampaignBreakdownMatch } = require('../fetchers/overview-cache');
const { fetchAllCampaignStats } = require('../fetchers/instantly');

// Pseudo-campaign ID used only for workspace timeline storage — never shown in tables.
const WORKSPACE_ID = 'instantly_workspace';

/**
 * Merge and sort a campaign array.
 * Numeric fields from the cache arrive as numbers; from DB they may be strings.
 */
function sortCampaigns(campaigns, sortCol, order) {
  const allowedSorts = ['reply_rate', 'bounce_rate', 'total_sent', 'total_replied', 'name'];
  const col = allowedSorts.includes(sortCol) ? sortCol : 'reply_rate';

  return campaigns.slice().sort((a, b) => {
    const aVal = col === 'name' ? (a.name || '') : (parseFloat(a[col]) || 0);
    const bVal = col === 'name' ? (b.name || '') : (parseFloat(b[col]) || 0);
    if (order === 'asc') return aVal < bVal ? -1 : aVal > bVal ? 1 : 0;
    return aVal > bVal ? -1 : aVal < bVal ? 1 : 0;
  });
}

// GET /api/campaigns?start&end&sort=reply_rate&order=desc&source=all
router.get('/', async (req, res) => {
  const { start, end } = { ...defaultDateRange(), ...req.query };
  const source  = req.query.source || 'all';
  const sortCol = req.query.sort   || 'reply_rate';
  const order   = req.query.order === 'asc' ? 'asc' : 'desc';
  const db = getDb();

  try {
    let campaigns = [];

    // ── Lemlist ────────────────────────────────────────────────────────────────
    // Strategy:
    //   1. Try pre-computed per-campaign cache (accurate, computed with full date range).
    //   2. Fallback to daily_snapshots from DB.
    //      NOTE: daily_snapshots for Lemlist stores cumulative all-time totals per day
    //      (Lemlist V2 stats ignores the date filter on single-day queries). The fallback
    //      is therefore potentially overcounted but shows different values per campaign —
    //      acceptable until cache warms.
    if (source !== 'instantly') {
      const cached = findCampaignBreakdownMatch(start, end);
      if (cached) {
        campaigns = campaigns.concat(cached);
      } else {
        // Fallback: DB
        const rows = db.prepare(`
          SELECT
            c.id, c.name, c.source, c.status, c.ab_group, c.ab_variant,
            COALESCE(SUM(ds.emails_sent),    0) as total_sent,
            COALESCE(SUM(ds.emails_replied), 0) as total_replied,
            COALESCE(SUM(ds.emails_bounced), 0) as total_bounced,
            COALESCE((
              SELECT COUNT(*) FROM replies r
              WHERE r.campaign_id = c.id AND r.sentiment = 'positive'
                AND r.reply_date BETWEEN ? AND ?
            ), 0) as total_positive_replies,
            CASE WHEN SUM(ds.emails_sent) > 0
              THEN ROUND(SUM(ds.emails_replied) * 100.0 / SUM(ds.emails_sent), 2)
              ELSE 0 END as reply_rate,
            CASE WHEN SUM(ds.emails_sent) > 0
              THEN ROUND(SUM(ds.emails_bounced) * 100.0 / SUM(ds.emails_sent), 2)
              ELSE 0 END as bounce_rate,
            CASE WHEN SUM(ds.emails_sent) > 0
              THEN ROUND((
                SELECT COUNT(*) FROM replies r
                WHERE r.campaign_id = c.id AND r.sentiment = 'positive'
                  AND r.reply_date BETWEEN ? AND ?
              ) * 100.0 / SUM(ds.emails_sent), 2)
              ELSE 0 END as positive_reply_rate
          FROM campaigns c
          LEFT JOIN daily_snapshots ds ON c.id = ds.campaign_id
            AND ds.snapshot_date BETWEEN ? AND ?
          WHERE c.source = 'lemlist'
          GROUP BY c.id
          HAVING total_sent > 0
        `).all(start, end, start, end, start, end);
        campaigns = campaigns.concat(rows);
      }
    }

    // ── Instantly ──────────────────────────────────────────────────────────────
    // Always fetch live using a multi-day date range.
    // Multi-day queries return accurate per-campaign data (single-day is broken for campaign_id).
    if (source !== 'lemlist') {
      try {
        const instantlyCampaigns = await fetchAllCampaignStats(start, end);
        campaigns = campaigns.concat(instantlyCampaigns);
      } catch (err) {
        console.error('[campaigns] Instantly live fetch error:', err.message);
        // Non-fatal — return Lemlist data at minimum
      }
    }

    // Exclude workspace pseudo-campaign from listings
    campaigns = campaigns.filter(c => c.id !== WORKSPACE_ID);

    res.json({
      period: { start, end },
      campaigns: sortCampaigns(campaigns, sortCol, order),
    });
  } catch (err) {
    console.error('Campaigns route error:', err.message);
    res.status(500).json({ error: 'Failed to fetch campaigns' });
  }
});

// GET /api/campaigns/ranking?start&end&limit=5
router.get('/ranking', async (req, res) => {
  const { start, end } = { ...defaultDateRange(), ...req.query };
  const limit = parseInt(req.query.limit) || 5;
  const db = getDb();
  const MIN_SENT = 10;

  try {
    // Lemlist: cache preferred, fallback to DB
    const cached = findCampaignBreakdownMatch(start, end);
    const lemlist = cached
      ? cached.filter(c => c.total_sent >= MIN_SENT)
      : db.prepare(`
          SELECT
            c.id, c.name, c.source,
            COALESCE(SUM(ds.emails_sent),    0) as total_sent,
            COALESCE(SUM(ds.emails_replied), 0) as total_replied,
            CASE WHEN SUM(ds.emails_sent) > 0
              THEN ROUND(SUM(ds.emails_replied) * 100.0 / SUM(ds.emails_sent), 2)
              ELSE 0 END as reply_rate
          FROM campaigns c
          LEFT JOIN daily_snapshots ds ON c.id = ds.campaign_id
            AND ds.snapshot_date BETWEEN ? AND ?
          WHERE c.source = 'lemlist'
          GROUP BY c.id
          HAVING total_sent >= ${MIN_SENT}
        `).all(start, end);

    // Instantly: live
    let instantly = [];
    try {
      const all = await fetchAllCampaignStats(start, end);
      instantly = all.filter(c => c.total_sent >= MIN_SENT);
    } catch (err) {
      console.error('[ranking] Instantly live fetch error:', err.message);
    }

    const all = [...lemlist, ...instantly].filter(c => c.id !== WORKSPACE_ID);
    const sorted = all.sort((a, b) => (parseFloat(b.reply_rate) || 0) - (parseFloat(a.reply_rate) || 0));

    res.json({
      period: { start, end },
      best:  sorted.slice(0, limit),
      worst: sorted.slice(-limit).reverse(),
    });
  } catch (err) {
    console.error('Ranking route error:', err.message);
    res.status(500).json({ error: 'Failed to fetch ranking' });
  }
});

// GET /api/campaigns/:id?start&end
router.get('/:id', (req, res) => {
  const { start, end } = { ...defaultDateRange(), ...req.query };
  const db = getDb();
  const campaignId = req.params.id;

  const campaign = db.prepare('SELECT * FROM campaigns WHERE id = ?').get(campaignId);
  if (!campaign) return res.status(404).json({ error: 'Campaign not found' });

  const daily = db.prepare(`
    SELECT snapshot_date as date, emails_sent as sent, emails_replied as replied, emails_bounced as bounced
    FROM daily_snapshots WHERE campaign_id = ? AND snapshot_date BETWEEN ? AND ?
    ORDER BY snapshot_date ASC
  `).all(campaignId, start, end);

  const steps = db.prepare(`
    SELECT step_number, SUM(emails_sent) as sent, SUM(emails_replied) as replied, SUM(emails_bounced) as bounced
    FROM step_metrics WHERE campaign_id = ? AND snapshot_date BETWEEN ? AND ?
    GROUP BY step_number ORDER BY step_number ASC
  `).all(campaignId, start, end);

  const replies = db.prepare(`
    SELECT lead_email, reply_date, sentiment, step_number
    FROM replies WHERE campaign_id = ? AND reply_date BETWEEN ? AND ?
    ORDER BY reply_date DESC LIMIT 50
  `).all(campaignId, start, end);

  const bounceDomains = db.prepare(`
    SELECT domain, COUNT(*) as count
    FROM bounces WHERE campaign_id = ? AND bounce_date BETWEEN ? AND ?
    GROUP BY domain ORDER BY count DESC LIMIT 20
  `).all(campaignId, start, end);

  res.json({ campaign, daily, steps, replies, bounce_domains: bounceDomains });
});

module.exports = router;
