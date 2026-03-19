const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '../../data/dashboard.db');
let db;

function getDb() {
  if (!db) {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');

    const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
    db.exec(schema);
  }
  return db;
}

// --- A/B test extraction from campaign names ---

function extractAbInfo(name) {
  // "Campaign v1" / "Campaign v2"
  let m = name.match(/^(.+?)\s+v(\d+)$/i);
  if (m) return { group: m[1].trim(), variant: `v${m[2]}` };

  // "Campaign A" / "Campaign B"
  m = name.match(/^(.+?)\s+([A-C])$/);
  if (m) return { group: m[1].trim(), variant: m[2] };

  // "Campaign - Test 1"
  m = name.match(/^(.+?)\s*[-–]\s*(?:test|variant)\s*(\d+|[a-c])$/i);
  if (m) return { group: m[1].trim(), variant: m[2] };

  return { group: null, variant: null };
}

// --- Campaign operations ---

const upsertCampaignStmt = () => getDb().prepare(`
  INSERT INTO campaigns (id, source, name, status, created_at, ab_group, ab_variant)
  VALUES (@id, @source, @name, @status, @created_at, @ab_group, @ab_variant)
  ON CONFLICT(id) DO UPDATE SET
    name = @name,
    status = @status,
    last_updated_at = datetime('now'),
    ab_group = @ab_group,
    ab_variant = @ab_variant
`);

function upsertCampaign(campaign) {
  const ab = extractAbInfo(campaign.name);
  return upsertCampaignStmt().run({
    id: campaign.id,
    source: campaign.source,
    name: campaign.name,
    status: campaign.status || null,
    created_at: campaign.created_at || null,
    ab_group: ab.group,
    ab_variant: ab.variant
  });
}

// --- Daily snapshot operations ---

const upsertSnapshotStmt = () => getDb().prepare(`
  INSERT INTO daily_snapshots
    (campaign_id, snapshot_date, source, emails_sent, emails_opened,
     emails_clicked, emails_replied, emails_bounced, emails_unsubscribed)
  VALUES (@campaign_id, @snapshot_date, @source, @emails_sent, @emails_opened,
          @emails_clicked, @emails_replied, @emails_bounced, @emails_unsubscribed)
  ON CONFLICT(campaign_id, snapshot_date) DO UPDATE SET
    emails_sent = @emails_sent,
    emails_opened = @emails_opened,
    emails_clicked = @emails_clicked,
    emails_replied = @emails_replied,
    emails_bounced = @emails_bounced,
    emails_unsubscribed = @emails_unsubscribed,
    fetched_at = datetime('now')
`);

function upsertDailySnapshot(row) {
  return upsertSnapshotStmt().run(row);
}

// --- Step metrics ---

const upsertStepStmt = () => getDb().prepare(`
  INSERT INTO step_metrics (campaign_id, snapshot_date, step_number, emails_sent, emails_replied, emails_bounced)
  VALUES (@campaign_id, @snapshot_date, @step_number, @emails_sent, @emails_replied, @emails_bounced)
  ON CONFLICT(campaign_id, snapshot_date, step_number) DO UPDATE SET
    emails_sent = @emails_sent,
    emails_replied = @emails_replied,
    emails_bounced = @emails_bounced
`);

function upsertStepMetric(row) {
  return upsertStepStmt().run(row);
}

// --- Replies ---

const upsertReplyStmt = () => getDb().prepare(`
  INSERT INTO replies (campaign_id, source, lead_email, reply_date, sentiment, sentiment_keywords, reply_snippet, step_number)
  VALUES (@campaign_id, @source, @lead_email, @reply_date, @sentiment, @sentiment_keywords, @reply_snippet, @step_number)
  ON CONFLICT(campaign_id, lead_email, reply_date) DO UPDATE SET
    sentiment = @sentiment,
    sentiment_keywords = @sentiment_keywords
`);

function upsertReply(row) {
  return upsertReplyStmt().run(row);
}

// --- Bounces ---

const upsertBounceStmt = () => getDb().prepare(`
  INSERT INTO bounces (campaign_id, source, lead_email, bounce_date, domain, step_number)
  VALUES (@campaign_id, @source, @lead_email, @bounce_date, @domain, @step_number)
  ON CONFLICT(campaign_id, lead_email, bounce_date) DO NOTHING
`);

function upsertBounce(row) {
  return upsertBounceStmt().run(row);
}

// --- Fetch log ---

function startFetchLog(source, fetchType, targetDate) {
  const stmt = getDb().prepare(`
    INSERT INTO fetch_log (source, fetch_type, target_date) VALUES (?, ?, ?)
  `);
  return stmt.run(source, fetchType, targetDate).lastInsertRowid;
}

function completeFetchLog(id, status, campaignsProcessed, activitiesProcessed, errors) {
  const stmt = getDb().prepare(`
    UPDATE fetch_log SET
      status = ?, completed_at = datetime('now'),
      campaigns_processed = ?, activities_processed = ?, errors = ?
    WHERE id = ?
  `);
  return stmt.run(status, campaignsProcessed, activitiesProcessed, errors ? JSON.stringify(errors) : null, id);
}

// --- Positive reply queries ---

/**
 * Returns a map of { campaign_id: positiveReplyCount } for Lemlist campaigns
 * within the given date range.
 */
function getPositiveRepliesGroupedByCampaign(start, end) {
  const rows = getDb().prepare(`
    SELECT campaign_id, COUNT(*) as count
    FROM replies
    WHERE sentiment = 'positive'
      AND reply_date >= ?
      AND reply_date <= ?
      AND source = 'lemlist'
    GROUP BY campaign_id
  `).all(start, end);
  const map = {};
  for (const r of rows) map[r.campaign_id] = r.count;
  return map;
}

module.exports = {
  getDb,
  upsertCampaign,
  upsertDailySnapshot,
  upsertStepMetric,
  upsertReply,
  upsertBounce,
  startFetchLog,
  completeFetchLog,
  getPositiveRepliesGroupedByCampaign,
};
