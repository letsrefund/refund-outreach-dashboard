/**
 * Live API queries for KPI overview — queries both APIs with the actual
 * selected date range instead of summing stored daily snapshots.
 *
 * Used by /api/metrics/overview so timeframe filtering is always accurate.
 */

const https = require('https');

function httpsGet(hostname, path, headers) {
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname, path, method: 'GET', headers }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode === 429) {
          reject(new Error('Rate limited'));
          return;
        }
        try { resolve(JSON.parse(data)); }
        catch (e) { resolve({}); } // Return empty object on parse error, don't throw
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function getLemlistOverview(start, end) {
  const apiKey = process.env.LEMLIST_API_KEY;
  if (!apiKey) return null;

  const basicAuth = Buffer.from(`:${apiKey}`).toString('base64');
  const headers = { 'Authorization': `Basic ${basicAuth}`, 'Content-Type': 'application/json' };

  // Get campaign list
  const campaigns = await httpsGet('api.lemlist.com', '/api/campaigns', headers);
  if (!Array.isArray(campaigns)) return null;

  let sent = 0, replied = 0, bounced = 0, opened = 0;

  const startISO = new Date(start).toISOString();
  const endISO = new Date(end + 'T23:59:59.999Z').toISOString();

  // Query each campaign's V2 stats for the full date range
  // Use same URL format as the working fetch-data.js (no encoding on ISO dates)
  for (const c of campaigns) {
    try {
      const path = `/api/v2/campaigns/${c._id}/stats?startDate=${startISO}&endDate=${endISO}&channels=["email"]`;
      const stats = await httpsGet('api.lemlist.com', path, headers);
      sent += stats.messagesSent || 0;
      replied += stats.replied || 0;
      bounced += stats.messagesBounced || 0;
      opened += stats.opened || 0;
    } catch (e) {
      if (e.message === 'Rate limited') {
        // Back off and retry once
        await new Promise(r => setTimeout(r, 2000));
        try {
          const path = `/api/v2/campaigns/${c._id}/stats?startDate=${startISO}&endDate=${endISO}&channels=["email"]`;
          const stats = await httpsGet('api.lemlist.com', path, headers);
          sent += stats.messagesSent || 0;
          replied += stats.replied || 0;
          bounced += stats.messagesBounced || 0;
        } catch (_) { /* skip */ }
      }
      // otherwise skip
    }
    // Respect rate limit: 20 req / 2s
    await new Promise(r => setTimeout(r, 110));
  }

  return { total_sent: sent, total_replied: replied, total_bounced: bounced, total_opened: opened };
}

async function getInstantlyOverview(start, end) {
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey) return null;

  const headers = { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
  const path = `/api/v2/campaigns/analytics/overview?start_date=${start}&end_date=${end}`;

  const response = await httpsGet('api.instantly.ai', path, headers);
  const data = response.data || response;

  return {
    total_sent: data.emails_sent_count || 0,
    total_replied: data.reply_count || 0,
    total_bounced: data.bounced_count || 0,
    total_opened: data.open_count_unique || 0
  };
}

module.exports = { getLemlistOverview, getInstantlyOverview };
