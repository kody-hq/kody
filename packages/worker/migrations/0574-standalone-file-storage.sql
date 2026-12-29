-- A workspace can buy file space without a seat plan or credit wallet.
-- Only a paid subscription provides capacity. A pending checkout never does.
CREATE TABLE file_storage_billing (
	org_id TEXT PRIMARY KEY NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
	checkout_id TEXT NOT NULL UNIQUE,
	customer_id TEXT UNIQUE,
	subscription_id TEXT UNIQUE,
	price_id TEXT NOT NULL,
	interval TEXT NOT NULL CHECK (interval IN ('month','year')),
	packs INTEGER NOT NULL CHECK (packs BETWEEN 1 AND 100),
	status TEXT NOT NULL,
	period_end INTEGER,
	cancel_at_period_end INTEGER NOT NULL DEFAULT 0 CHECK (cancel_at_period_end IN (0,1)),
	renewal_grace_until INTEGER,
	version TEXT NOT NULL,
	locked_until INTEGER NOT NULL DEFAULT 0
);
