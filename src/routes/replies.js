const express = require('express');
const router = express.Router();
const { getDb } = require('../db/database');
const { defaultDateRange } = require('../utils/date-helpers');

// GET /api/replies?start&end&sentiment=all|positive|negative|neutral|unknown
router.get('/', (req, res) => {
  const { start, end } = { ...defaultDateRange(), ...req.query };
  const sentiment = req.query.sentiment || 'all';
  const limit = Math.min(parseInt(req.query.limit) || 100, 500);
  const offset = parseInt(req.query.offset) || 0;
  const db = getDb();

  const query = `
    SELECT r.*, c.name as campaign_name
    FROM replies r
    JOIN campaigns c ON r.campaign_id = c.id
    WHERE r.reply_date BETWEEN ? AND ?
      AND (? = 'all' OR r.sentiment = ?)
    ORDER BY r.reply_date DESC
    LIMIT ? OFFSET ?
  `;

  const rows = db.prepare(query).all(start, end, sentiment, sentiment, limit, offset);

  // Sentiment summary
  const summary = db.prepare(`
    SELECT sentiment, COUNT(*) as count
    FROM replies
    WHERE reply_date BETWEEN ? AND ?
    GROUP BY sentiment
  `).all(start, end);

  res.json({
    period: { start, end },
    summary: summary.reduce((acc, s) => { acc[s.sentiment] = s.count; return acc; }, {}),
    total: rows.length,
    replies: rows
  });
});

module.exports = router;
