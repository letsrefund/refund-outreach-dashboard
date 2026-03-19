require('dotenv').config();
const express = require('express');
const path = require('path');
const { initCron } = require('./src/cron');
const { runDailyFetch } = require('./src/fetchers');
const { scheduleRefresh } = require('./src/fetchers/overview-cache');

const app = express();
const PORT = process.env.PORT || 3000;

// ---- Basic auth (optional) ----
// Set DASHBOARD_PASSWORD env var to enable. If unset, no auth required (local dev).
const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD;
if (DASHBOARD_PASSWORD) {
  app.use((req, res, next) => {
    // Skip auth for health check
    if (req.path === '/api/health') return next();

    const auth = req.headers.authorization;
    if (auth && auth.startsWith('Basic ')) {
      const [, user, pass] = Buffer.from(auth.slice(6), 'base64').toString().match(/^([^:]*):(.*)$/) || [];
      if (pass === DASHBOARD_PASSWORD) return next();
    }
    res.set('WWW-Authenticate', 'Basic realm="re:fund Dashboard"');
    res.status(401).send('Authentication required');
  });
}

// Serve static frontend
app.use(express.static(path.join(__dirname, 'public')));

// API routes
app.use('/api/metrics', require('./src/routes/overview'));
app.use('/api/metrics', require('./src/routes/daily'));
app.use('/api/campaigns', require('./src/routes/campaigns'));
app.use('/api/replies', require('./src/routes/replies'));
app.use('/api/bounces', require('./src/routes/bounces'));
app.use('/api/ab-tests', require('./src/routes/ab-tests'));

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Manual fetch trigger (daily DB snapshot)
app.post('/api/fetch/trigger', express.json(), async (req, res) => {
  const adminKey = process.env.ADMIN_KEY;
  if (adminKey && req.headers['x-api-key'] !== adminKey) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const date = req.body?.date || null;
  runDailyFetch(date).catch(err => console.error('Manual fetch error:', err.message));
  res.json({ status: 'fetch triggered', date: date || 'yesterday' });
});

// Debug routes (admin key protected)
app.use('/api/debug', (req, res, next) => {
  const adminKey = process.env.ADMIN_KEY;
  if (adminKey && req.headers['x-api-key'] !== adminKey) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}, require('./src/routes/debug'));

// Manual Lemlist overview cache refresh
app.post('/api/cache/refresh', express.json(), (req, res) => {
  const adminKey = process.env.ADMIN_KEY;
  if (adminKey && req.headers['x-api-key'] !== adminKey) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  scheduleRefresh();
  res.json({ status: 'cache refresh scheduled' });
});

// SPA fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, async () => {
  console.log(`re:fund Outreach Dashboard running on port ${PORT}`);
  initCron();
  scheduleRefresh();

  // On startup, if DB is empty, backfill last 90 days of Instantly data for the timeline.
  const db = require('./src/db/database');
  const { eachDay, daysAgo, yesterday } = require('./src/utils/date-helpers');
  const { fetchForDate: instantlyFetch } = require('./src/fetchers/instantly');
  setTimeout(async () => {
    try {
      const count = db.getDb().prepare('SELECT COUNT(*) as n FROM daily_snapshots').get().n;
      if (count === 0) {
        // Instantly: 90 days
        console.log('[startup] DB empty — backfilling Instantly (90 days)...');
        for (const date of eachDay(daysAgo(90), yesterday())) {
          try { await instantlyFetch(date); } catch (e) { /* skip */ }
          await new Promise(r => setTimeout(r, 300));
        }
        console.log('[startup] Instantly done. Backfilling Lemlist (30 days)...');
        // Lemlist: 30 days (fetchForDate uses fetchCampaignStats — correct per-day counts)
        const { fetchForDate: lemlistFetch } = require('./src/fetchers/lemlist');
        for (const date of eachDay(daysAgo(30), yesterday())) {
          try { await lemlistFetch(date); } catch (e) { /* skip */ }
          await new Promise(r => setTimeout(r, 500));
        }
        console.log('[startup] Lemlist done. Backfill complete.');
      }
    } catch (err) {
      console.error('[startup] Backfill error:', err.message);
    }
  }, 5000);
});
