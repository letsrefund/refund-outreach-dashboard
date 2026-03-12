#!/usr/bin/env node
/**
 * One-time migration: clean bad Instantly daily_snapshots.
 *
 * The original backfill stored per-campaign Instantly snapshots using single-day
 * queries (start_date = end_date with campaign_id filter). The Instantly API
 * returns WORKSPACE-LEVEL totals for all campaigns in this case, making every
 * campaign's numbers identical. This script:
 *
 *   1. Deletes the bad per-campaign Instantly snapshots.
 *   2. Ensures the 'instantly_workspace' pseudo-campaign exists.
 *   3. Re-fetches workspace totals day-by-day for the last 30 days so the
 *      timeline chart has correct Instantly data.
 *
 * Usage: node scripts/fix-instantly-data.js [days_back]
 *   Default days_back = 30
 */
require('dotenv').config();
const https = require('https');
const { getDb } = require('../src/db/database');
const { daysAgo, today } = require('../src/utils/date-helpers');

const WORKSPACE_ID = 'instantly_workspace';
const DAYS = parseInt(process.argv[2]) || 30;

function httpsGet(hostname, path, headers) {
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname, path, method: 'GET', headers }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(new Error(`Parse error: ${e.message}`)); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function addDays(dateStr, n) {
  const d = new Date(dateStr);
  d.setDate(d.getDate() + n);
  return d.toISOString().split('T')[0];
}

async function run() {
  const db = getDb();
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey) { console.error('INSTANTLY_API_KEY not set'); process.exit(1); }
  const headers = { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' };

  // ── Step 1: Delete bad per-campaign Instantly snapshots ────────────────────
  const before = db.prepare("SELECT COUNT(*) as n FROM daily_snapshots WHERE source = 'instantly'").get().n;
  // Keep only the workspace row (if it already exists from a previous run)
  db.prepare(`DELETE FROM daily_snapshots WHERE source = 'instantly' AND campaign_id != ?`).run(WORKSPACE_ID);
  const after = db.prepare("SELECT COUNT(*) as n FROM daily_snapshots WHERE source = 'instantly'").get().n;
  console.log(`✓ Deleted ${before - after} bad Instantly per-campaign snapshots (kept ${after} workspace rows).`);

  // ── Step 2: Ensure workspace pseudo-campaign exists ────────────────────────
  db.prepare(`
    INSERT INTO campaigns (id, source, name, status, created_at)
    VALUES (?, 'instantly', 'Workspace (All Campaigns)', 'active', datetime('now'))
    ON CONFLICT(id) DO UPDATE SET name = excluded.name
  `).run(WORKSPACE_ID);
  console.log(`✓ Workspace pseudo-campaign ensured.`);

  // ── Step 3: Backfill workspace daily totals for last N days ───────────────
  const startDate = daysAgo(DAYS);
  const endDate   = today();
  console.log(`\nBackfilling Instantly workspace snapshots: ${startDate} → ${endDate}...`);

  let date = startDate;
  let inserted = 0;
  let skipped  = 0;

  while (date <= endDate) {
    try {
      const path = `/api/v2/campaigns/analytics/overview?start_date=${date}&end_date=${date}`;
      const response = await httpsGet('api.instantly.ai', path, headers);
      const data = response.data || response;

      const sent    = data.emails_sent_count  || 0;
      const replied = data.reply_count        || 0;
      const bounced = data.bounced_count      || 0;

      if (sent > 0 || replied > 0 || bounced > 0) {
        db.prepare(`
          INSERT INTO daily_snapshots
            (campaign_id, snapshot_date, source, emails_sent, emails_opened,
             emails_clicked, emails_replied, emails_bounced, emails_unsubscribed)
          VALUES (?, ?, 'instantly', ?, ?, ?, ?, ?, ?)
          ON CONFLICT(campaign_id, snapshot_date) DO UPDATE SET
            emails_sent    = excluded.emails_sent,
            emails_replied = excluded.emails_replied,
            emails_bounced = excluded.emails_bounced,
            fetched_at     = datetime('now')
        `).run(
          WORKSPACE_ID, date,
          sent,
          data.open_count_unique         || 0,
          data.link_click_count_unique   || 0,
          replied, bounced,
          data.unsubscribed_count        || 0
        );
        console.log(`  ${date}: ${sent} sent, ${replied} replied, ${bounced} bounced`);
        inserted++;
      } else {
        skipped++;
      }

      await sleep(300); // avoid hammering the API
    } catch (err) {
      console.warn(`  ${date}: error – ${err.message}`);
    }

    date = addDays(date, 1);
  }

  console.log(`\n✓ Done. ${inserted} workspace snapshots stored, ${skipped} days with zero activity skipped.`);
  console.log('\nRestart the server — the campaign table will now show correct per-campaign data');
  console.log('once the overview cache warms (~1-2 min). Instantly data is always live.\n');
}

run().then(() => process.exit(0)).catch(err => {
  console.error('Migration failed:', err);
  process.exit(1);
});
