const express = require('express');
const router = express.Router();
const { getDb } = require('../db/database');
const { defaultDateRange } = require('../utils/date-helpers');

// GET /api/bounces/domains?start&end&min_count=1
router.get('/domains', (req, res) => {
  const { start, end } = { ...defaultDateRange(), ...req.query };
  const minCount = parseInt(req.query.min_count) || 1;
  const db = getDb();

  const query = `
    SELECT
      domain,
      COUNT(*) as bounce_count,
      COUNT(DISTINCT campaign_id) as campaigns_affected,
      GROUP_CONCAT(DISTINCT source) as sources
    FROM bounces
    WHERE bounce_date BETWEEN ? AND ?
      AND domain IS NOT NULL
    GROUP BY domain
    HAVING bounce_count >= ?
    ORDER BY bounce_count DESC
    LIMIT 100
  `;

  const rows = db.prepare(query).all(start, end, minCount);

  const totalBounces = db.prepare(`
    SELECT COUNT(*) as total FROM bounces WHERE bounce_date BETWEEN ? AND ?
  `).get(start, end);

  res.json({
    period: { start, end },
    total_bounces: totalBounces.total,
    domains: rows
  });
});

module.exports = router;
