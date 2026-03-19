const lemlist = require('./lemlist');
const instantly = require('./instantly');
const { today, yesterday, eachDay } = require('../utils/date-helpers');

async function runDailyFetch(targetDate) {
  const date = targetDate || yesterday();
  console.log(`\n=== Daily Fetch: ${date} ===\n`);

  const results = await Promise.allSettled([
    lemlist.fetchForDate(date),
    instantly.fetchForDate(date)
  ]);

  for (const r of results) {
    if (r.status === 'rejected') {
      console.error('Fetch error:', r.reason?.message || r.reason);
    }
  }

  console.log(`\n=== Fetch complete ===\n`);
}

async function backfill(startDate, endDate) {
  const dates = eachDay(startDate, endDate || today());
  console.log(`\nBackfilling ${dates.length} days: ${startDate} to ${endDate || today()}\n`);

  for (const date of dates) {
    try {
      await runDailyFetch(date);
    } catch (err) {
      console.error(`Backfill error for ${date}:`, err.message);
    }
    // Small pause between days
    await new Promise(resolve => setTimeout(resolve, 500));
  }

  console.log('\nBackfill complete!\n');
}

async function backfillInstantlyOnly(startDate, endDate) {
  const dates = eachDay(startDate, endDate || today());
  console.log(`\n[startup] Backfilling Instantly only: ${dates.length} days\n`);
  for (const date of dates) {
    try {
      await instantly.fetchForDate(date);
    } catch (err) {
      console.error(`[startup] Instantly backfill error for ${date}:`, err.message);
    }
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  console.log('[startup] Instantly backfill complete.\n');
}

module.exports = { runDailyFetch, backfill, backfillInstantlyOnly };
