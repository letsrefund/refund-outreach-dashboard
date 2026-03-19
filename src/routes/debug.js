const express = require('express');
const router = express.Router();
const https = require('https');
const { defaultDateRange } = require('../utils/date-helpers');

function httpsGet(hostname, path, headers) {
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname, path, method: 'GET', headers }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data) }); }
        catch (e) { resolve({ status: res.statusCode, body: data }); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

// GET /api/debug/instantly-raw?start=YYYY-MM-DD&end=YYYY-MM-DD
// Returns full raw Instantly analytics/overview response — use this to discover available fields.
router.get('/instantly-raw', async (req, res) => {
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey) return res.status(500).json({ error: 'INSTANTLY_API_KEY not set' });

  const { start, end } = { ...defaultDateRange(), ...req.query };
  const headers = { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' };

  try {
    const [overview, perCampaign] = await Promise.all([
      httpsGet('api.instantly.ai', `/api/v2/campaigns/analytics/overview?start_date=${start}&end_date=${end}`, headers),
      httpsGet('api.instantly.ai', `/api/v2/campaigns/analytics?limit=5&start_date=${start}&end_date=${end}`, headers),
    ]);

    res.json({
      period: { start, end },
      analytics_overview: overview,
      analytics_per_campaign_sample: perCampaign,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
