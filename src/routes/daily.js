const express = require('express');
const router = express.Router();
const { getDb } = require('../db/database');
const { defaultDateRange } = require('../utils/date-helpers');

// GET /api/metrics/daily?start=YYYY-MM-DD&end=YYYY-MM-DD&source=all|lemlist|instantly
router.get('/daily', (req, res) => {
  const { start, end } = { ...defaultDateRange(), ...req.query };
  const source = req.query.source || 'all';
  const db = getDb();

  const query = `
    SELECT
      snapshot_date as date,
      SUM(emails_sent) as sent,
      SUM(emails_opened) as opened,
      SUM(emails_replied) as replied,
      SUM(emails_bounced) as bounced
    FROM daily_snapshots
    WHERE snapshot_date BETWEEN ? AND ?
      AND (? = 'all' OR source = ?)
    GROUP BY snapshot_date
    ORDER BY snapshot_date ASC
  `;

  const rows = db.prepare(query).all(start, end, source, source);
  res.json({ period: { start, end }, source, data: rows });
});

module.exports = router;
