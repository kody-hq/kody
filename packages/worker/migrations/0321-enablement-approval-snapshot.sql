-- What a person approved when an approval-gated enablement (a webhook URL or
-- an inbound-email sender rule) turned on: the minted URL, credential picks,
-- apply destinations, and the package's capabilities and needs at that
-- version. enablementEnable turns an off row back on without a new approval
-- only while the current state still matches it. NULL means no approval is on
-- record (rows from before this column, or a revoked approval).
ALTER TABLE enablements ADD COLUMN approval_json TEXT;
