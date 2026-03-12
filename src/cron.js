const cron = require('node-cron');
const { runDailyFetch } = require('./fetchers');
const { yesterday, today } = require('./utils/date-helpers');
const { scheduleRefresh } = require('./fetchers/overview-cache');

function initCron() {
  // 6:00 AM UTC (8:00 AM CET) — fetch yesterday's complete data + today's partial, then refresh cache
  cron.schedule('0 6 * * *', async () => {
    console.log('[cron] Morning fetch starting...');
    try {
      await runDailyFetch(yesterday());
      await runDailyFetch(today());
      scheduleRefresh(); // Refresh KPI cache with fresh data
    } catch (err) {
      console.error('[cron] Morning fetch error:', err.message);
    }
  });

  // 6:00 PM UTC (8:00 PM CET) — update today's running totals
  cron.schedule('0 18 * * *', async () => {
    console.log('[cron] Evening fetch starting...');
    try {
      await runDailyFetch(today());
    } catch (err) {
      console.error('[cron] Evening fetch error:', err.message);
    }
  });

  console.log('[cron] Scheduler initialized (6 AM + 6 PM UTC)');
}

module.exports = { initCron };
