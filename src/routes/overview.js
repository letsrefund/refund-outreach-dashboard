const express = require('express');
const router = express.Router();
const https = require('https');
const { defaultDateRange } = require('../utils/date-helpers');
const { getCachedLemlist, getStandardPeriods } = require('../fetchers/overview-cache');

// ---- Instantly live call (single endpoint, fast) ----

function getInstantlyOverview(start, end) {
  return new Promise((resolve) => {
    const apiKey = process.env.INSTANTLY_API_KEY;
    if (!apiKey) return resolve(null);

    const headers = { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
    const path = `/api/v2/campaigns/analytics/overview?start_date=${start}&end_date=${end}`;

    const req = https.request({ hostname: 'api.instantly.ai', path, method: 'GET', headers }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try {
          const body = JSON.parse(data);
          const d = body.data || body;
          resolve({
            total_sent:             d.emails_sent_count         || 0,
            // Instantly native includes automatic replies (OOO, auto-responders) in its reply count.
            // reply_count = human replies; reply_count_automatic = auto replies. Sum both to match native.
            total_replied:          (d.reply_count || 0) + (d.reply_count_automatic || 0),
            total_bounced:          d.bounced_count             || 0,
            total_opened:           d.open_count_unique         || 0,
            // Instantly's native "Reply rate" divides by unique new leads contacted,
            // not total emails sent (the same lead may receive multiple follow-ups).
            total_contacted:        d.new_leads_contacted_count || d.contacted_count || 0,
            // Leads manually marked "Interested" in Instantly CRM — equivalent to positive replies.
            total_positive_replies: d.total_interested          || 0,
          });
        } catch (e) { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.end();
  });
}

function calcRates(m) {
  const s = m.total_sent || 0;
  // For reply rate: use unique leads contacted when available (matches Instantly native).
  // Lemlist doesn't provide this field, so it falls back to emails_sent.
  const replyDenom = m.total_contacted > 0 ? m.total_contacted : s;
  return {
    ...m,
    reply_rate:          replyDenom > 0 ? ((m.total_replied           / replyDenom) * 100).toFixed(2) : '0.00',
    bounce_rate:         s          > 0 ? ((m.total_bounced           / s)          * 100).toFixed(2) : '0.00',
    positive_reply_rate: replyDenom > 0 ? (((m.total_positive_replies || 0) / replyDenom) * 100).toFixed(2) : '0.00',
  };
}

// Check if a date range matches a cached period.
// Tolerates up to 2 days drift on both start and end (handles midnight date rollover).
function findCacheMatch(start, end) {
  const { getAllCached } = require('../fetchers/overview-cache');
  const allEntries = getAllCached(); // array of { key, start, end, data }
  const reqStart = new Date(start).getTime();
  const reqEnd   = new Date(end).getTime();
  const TWO_DAYS = 2 * 86400000;

  let best = null;
  let bestDiff = Infinity;

  for (const entry of allEntries) {
    const eStart = new Date(entry.start).getTime();
    const eEnd   = new Date(entry.end).getTime();
    const diff = Math.abs(eStart - reqStart) + Math.abs(eEnd - reqEnd);
    if (diff <= TWO_DAYS && diff < bestDiff) {
      best = entry.data;
      bestDiff = diff;
    }
  }
  return best;
}

// GET /api/metrics/overview?start=YYYY-MM-DD&end=YYYY-MM-DD&source=all|lemlist|instantly
router.get('/overview', async (req, res) => {
  const { start, end } = { ...defaultDateRange(), ...req.query };
  const source = req.query.source || 'all';

  const zero = { total_sent: 0, total_replied: 0, total_bounced: 0, total_opened: 0 };

  try {
    // Fetch in parallel where possible
    const [lemlistRaw, instantlyRaw] = await Promise.all([
      // Lemlist: cache hit (instant) or null (cache not warmed yet)
      Promise.resolve(
        (source === 'instantly') ? null : (findCacheMatch(start, end) || null)
      ),
      // Instantly: single live API call (~300ms)
      (source === 'lemlist') ? Promise.resolve(null) : getInstantlyOverview(start, end),
    ]);

    const l = lemlistRaw || zero;
    const i = instantlyRaw || zero;
    const lemlistReady = !!lemlistRaw;
    const instantlyReady = !!instantlyRaw;

    const combined = source === 'lemlist'   ? l
                   : source === 'instantly' ? i
                   : {
                       total_sent:              l.total_sent      + i.total_sent,
                       total_replied:           l.total_replied   + i.total_replied,
                       total_bounced:           l.total_bounced   + i.total_bounced,
                       total_opened:            l.total_opened    + i.total_opened,
                       // Sum unique contacts for combined reply rate denominator
                       total_contacted:         (l.total_contacted || l.total_sent) + (i.total_contacted || i.total_sent),
                       total_positive_replies:  (l.total_positive_replies || 0) + (i.total_positive_replies || 0),
                     };

    const platforms = {};
    if (source !== 'instantly') platforms.lemlist   = calcRates(l);
    if (source !== 'lemlist')   platforms.instantly = calcRates(i);

    res.json({
      period: { start, end },
      combined: calcRates(combined),
      platforms,
      _meta: {
        lemlist_cached:   lemlistReady,
        instantly_live:   instantlyReady,
        cache_warming:    !lemlistReady && source !== 'instantly',
      },
    });
  } catch (err) {
    console.error('Overview error:', err.message);
    res.status(500).json({ error: 'Failed to fetch overview' });
  }
});

module.exports = router;
