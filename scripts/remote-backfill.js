#!/usr/bin/env node
/**
 * Remote backfill: calls Railway's /api/fetch/trigger for each day in the past N days.
 * Each trigger runs sequentially (waits for completion) to avoid hitting API rate limits.
 *
 * Usage: RAILWAY_URL=https://xxx.railway.app ADMIN_KEY=xxx node scripts/remote-backfill.js [days]
 * Default: 90 days back
 */
require('dotenv').config();
const https = require('https');

const RAILWAY_URL = process.env.RAILWAY_URL || 'https://web-production-8b1c1.up.railway.app';
const ADMIN_KEY   = process.env.ADMIN_KEY   || 'refund-admin-2026';
const DAYS        = parseInt(process.argv[2]) || 90;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function daysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString().split('T')[0];
}

function triggerFetch(date) {
  return new Promise((resolve) => {
    const body = JSON.stringify({ date });
    const url  = new URL('/api/fetch/trigger', RAILWAY_URL);
    const req  = https.request({
      hostname: url.hostname,
      path:     url.pathname,
      method:   'POST',
      headers:  {
        'Content-Type':  'application/json',
        'Content-Length': Buffer.byteLength(body),
        'x-api-key':     ADMIN_KEY,
      },
    }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch(e) { resolve({}); } });
    });
    req.on('error', () => resolve({ error: 'request failed' }));
    req.write(body);
    req.end();
  });
}

async function run() {
  console.log(`\nRemote backfill → ${RAILWAY_URL}`);
  console.log(`Fetching ${DAYS} days of history...\n`);

  for (let i = DAYS; i >= 1; i--) {
    const date = daysAgo(i);
    const result = await triggerFetch(date);
    if (result.error) {
      console.log(`  ${date}: ERROR — ${result.error}`);
    } else {
      console.log(`  ${date}: triggered`);
    }
    // Wait 8 seconds between each day to let the fetch complete before next one starts
    await sleep(8000);
  }

  console.log('\nDone. Timeline data should now be populated on Railway.');
  console.log('Lemlist cache warms automatically on startup (~2 min).');
}

run().catch(err => { console.error(err); process.exit(1); });
