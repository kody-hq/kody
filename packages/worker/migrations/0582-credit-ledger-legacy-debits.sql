-- UserMeter checks the monthly ceiling on both admission and accrual.
-- Index only eligible legacy debits. Including meter and kind lets SQLite
-- check the predicates and sum the amount directly from the index.
CREATE INDEX idx_credit_ledger_legacy_debits
	ON credit_ledger_entries (user_id, month, created_at, amount_micro_usd, meter, kind)
	WHERE kind = 'debit' AND meter <> 'tracked_cost' AND amount_micro_usd < 0;
