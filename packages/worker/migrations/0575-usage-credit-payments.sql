-- Legacy fixed-amount settings never authorize a usage refill. Only an
-- explicit settings save binds consent to the current billing customer.
ALTER TABLE credit_wallets ADD COLUMN usage_refill_version TEXT NOT NULL DEFAULT '';
ALTER TABLE credit_wallets ADD COLUMN usage_refill_customer_id TEXT;
ALTER TABLE credit_wallets ADD COLUMN usage_refill_threshold_cents INTEGER;
ALTER TABLE credit_wallets ADD COLUMN usage_refill_target_cents INTEGER;
ALTER TABLE credit_wallets ADD COLUMN usage_refill_cap_cents INTEGER;
ALTER TABLE credit_wallets ADD COLUMN usage_refill_failed_at TEXT;
ALTER TABLE credit_wallets ADD COLUMN usage_checkout_version INTEGER NOT NULL DEFAULT 0;

-- One immutable request per attempt. A timeout leaves the slot occupied
-- until Stripe proves the outcome, including across settings and month changes.
CREATE TABLE usage_credit_payments (
	id TEXT PRIMARY KEY NOT NULL,
	org_id TEXT NOT NULL,
	kind TEXT NOT NULL CHECK (kind IN ('top_up', 'auto_refill')),
	amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
	month TEXT NOT NULL,
	customer_id TEXT,
	payment_method_id TEXT,
	return_url TEXT,
	checkout_version INTEGER,
	stripe_reference TEXT UNIQUE,
	status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed')),
	created_at TEXT NOT NULL,
	UNIQUE (org_id, checkout_version)
);

CREATE UNIQUE INDEX idx_usage_credit_pending
	ON usage_credit_payments (org_id) WHERE status = 'pending';
