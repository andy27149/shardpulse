-- ShardPulse Billing D1 Schema (Cloudflare Worker)
CREATE TABLE IF NOT EXISTS webhook_events (
  event_id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  event_type TEXT NOT NULL,
  license_id TEXT,
  processed_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS issued_licenses (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  checkout_id TEXT NOT NULL,
  subscription_id TEXT NOT NULL DEFAULT '',
  product_id TEXT NOT NULL DEFAULT '',
  tier TEXT NOT NULL,
  org TEXT NOT NULL,
  email TEXT NOT NULL,
  amount_cents INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'USD',
  buyer_country TEXT NOT NULL DEFAULT '',
  license_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  delivery_status TEXT NOT NULL DEFAULT 'queued',
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  canceled_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_issued_checkout ON issued_licenses(checkout_id);
CREATE INDEX IF NOT EXISTS idx_issued_sub ON issued_licenses(subscription_id, issued_at DESC);
