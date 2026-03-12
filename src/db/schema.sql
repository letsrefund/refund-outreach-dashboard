-- re:fund Outreach Dashboard Schema

CREATE TABLE IF NOT EXISTS campaigns (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL CHECK(source IN ('lemlist', 'instantly')),
  name TEXT NOT NULL,
  status TEXT,
  created_at TEXT,
  first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  ab_group TEXT,
  ab_variant TEXT
);

CREATE INDEX IF NOT EXISTS idx_campaigns_source ON campaigns(source);
CREATE INDEX IF NOT EXISTS idx_campaigns_ab_group ON campaigns(ab_group);

CREATE TABLE IF NOT EXISTS daily_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id),
  snapshot_date TEXT NOT NULL,
  source TEXT NOT NULL,
  emails_sent INTEGER NOT NULL DEFAULT 0,
  emails_opened INTEGER NOT NULL DEFAULT 0,
  emails_clicked INTEGER NOT NULL DEFAULT 0,
  emails_replied INTEGER NOT NULL DEFAULT 0,
  emails_bounced INTEGER NOT NULL DEFAULT 0,
  emails_unsubscribed INTEGER NOT NULL DEFAULT 0,
  fetched_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(campaign_id, snapshot_date)
);

CREATE INDEX IF NOT EXISTS idx_snapshots_date ON daily_snapshots(snapshot_date);
CREATE INDEX IF NOT EXISTS idx_snapshots_campaign ON daily_snapshots(campaign_id);
CREATE INDEX IF NOT EXISTS idx_snapshots_source_date ON daily_snapshots(source, snapshot_date);

CREATE TABLE IF NOT EXISTS step_metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id),
  snapshot_date TEXT NOT NULL,
  step_number INTEGER NOT NULL,
  emails_sent INTEGER NOT NULL DEFAULT 0,
  emails_replied INTEGER NOT NULL DEFAULT 0,
  emails_bounced INTEGER NOT NULL DEFAULT 0,
  UNIQUE(campaign_id, snapshot_date, step_number)
);

CREATE INDEX IF NOT EXISTS idx_steps_campaign_date ON step_metrics(campaign_id, snapshot_date);

CREATE TABLE IF NOT EXISTS replies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id),
  source TEXT NOT NULL,
  lead_email TEXT,
  reply_date TEXT NOT NULL,
  sentiment TEXT CHECK(sentiment IN ('positive', 'negative', 'neutral', 'unknown'))
           NOT NULL DEFAULT 'unknown',
  sentiment_keywords TEXT,
  reply_snippet TEXT,
  step_number INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(campaign_id, lead_email, reply_date)
);

CREATE INDEX IF NOT EXISTS idx_replies_date ON replies(reply_date);
CREATE INDEX IF NOT EXISTS idx_replies_sentiment ON replies(sentiment);
CREATE INDEX IF NOT EXISTS idx_replies_campaign ON replies(campaign_id);

CREATE TABLE IF NOT EXISTS bounces (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id),
  source TEXT NOT NULL,
  lead_email TEXT,
  bounce_date TEXT NOT NULL,
  domain TEXT,
  step_number INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(campaign_id, lead_email, bounce_date)
);

CREATE INDEX IF NOT EXISTS idx_bounces_date ON bounces(bounce_date);
CREATE INDEX IF NOT EXISTS idx_bounces_domain ON bounces(domain);

CREATE TABLE IF NOT EXISTS fetch_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  fetch_type TEXT NOT NULL,
  target_date TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT,
  campaigns_processed INTEGER DEFAULT 0,
  activities_processed INTEGER DEFAULT 0,
  errors TEXT,
  status TEXT CHECK(status IN ('running', 'completed', 'failed'))
         NOT NULL DEFAULT 'running'
);
