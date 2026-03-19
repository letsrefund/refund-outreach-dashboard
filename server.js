require('dotenv').config();
const express = require('express');
const path = require('path');
const { initCron } = require('./src/cron');
const { runDailyFetch, backfill, backfillInstantlyOnly } = require('./src/fetchers');
const { scheduleRefresh } = require('./src/fetchers/overview-cache');
const { daysAgo, yesterday } = require('./src/utils/date-helpers');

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

app.listen(PORT, () => {
  console.log(`re:fund Outreach Dashboard running on port ${PORT}`);
  initCron();
  // Warm the Lemlist overview cache in the background on startup
  scheduleRefresh();
  // Auto-backfill timeline if DB is empty (happens on every fresh deploy with no persistent volume).
  // Delay 5s so the Lemlist overview cache warms up first and doesn't compete for the API rate limit.
  try {
    const { getDb } = require('./src/db/database');
    const count = getDb().prepare('SELECT COUNT(*) as n FROM daily_snapshots').get().n;
    if (count === 0) {
      console.log('[startup] DB is empty — auto-backfilling last 90 days in background...');
      setTimeout(async () => {
        try {
          const { backfillTimeline: lemlistTimeline } = require('./src/fetchers/lemlist');
          await backfillInstantlyOnly(daysAgo(90), yesterday());
          await lemlistTimeline(daysAgo(30), yesterday());
        } catch (err) {
          console.error('[startup] Auto-backfill error:', err.message);
        }
      }, 30000);
    }
  } catch (err) {
    console.error('[startup] Auto-backfill check failed:', err.message);
  }
});
