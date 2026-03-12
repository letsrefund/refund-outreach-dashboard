const express = require('express');
const router = express.Router();
const { getDb } = require('../db/database');
const { defaultDateRange } = require('../utils/date-helpers');

// GET /api/ab-tests?start&end
router.get('/', (req, res) => {
  const { start, end } = { ...defaultDateRange(), ...req.query };
  const db = getDb();

  const query = `
    SELECT
      c.ab_group,
      c.ab_variant,
      c.name,
      c.id,
      c.source,
      COALESCE(SUM(ds.emails_sent), 0) as total_sent,
      COALESCE(SUM(ds.emails_replied), 0) as total_replied,
      COALESCE(SUM(ds.emails_bounced), 0) as total_bounced,
      CASE WHEN SUM(ds.emails_sent) > 0
        THEN ROUND(SUM(ds.emails_replied) * 100.0 / SUM(ds.emails_sent), 2)
        ELSE 0 END as reply_rate,
      CASE WHEN SUM(ds.emails_sent) > 0
        THEN ROUND(SUM(ds.emails_bounced) * 100.0 / SUM(ds.emails_sent), 2)
        ELSE 0 END as bounce_rate
    FROM campaigns c
    JOIN daily_snapshots ds ON c.id = ds.campaign_id
      AND ds.snapshot_date BETWEEN ? AND ?
    WHERE c.ab_group IS NOT NULL
    GROUP BY c.id
    HAVING total_sent > 0
    ORDER BY c.ab_group, c.ab_variant
  `;

  const rows = db.prepare(query).all(start, end);

  // Group by ab_group for easy comparison
  const groups = {};
  for (const row of rows) {
    if (!groups[row.ab_group]) groups[row.ab_group] = [];
    groups[row.ab_group].push(row);
  }

  res.json({ period: { start, end }, groups });
});

module.exports = router;
