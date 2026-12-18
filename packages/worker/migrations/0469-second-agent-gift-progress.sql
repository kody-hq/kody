-- Scanning may checkpoint several people in a single second.
CREATE TABLE second_agent_gift_cursor (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    after_id TEXT NOT NULL
);

INSERT INTO second_agent_gift_cursor (singleton, after_id) VALUES (1, '');

CREATE INDEX orgs_pending_second_agent_gift_credit
    ON orgs (second_agent_gift_invoice_credit_requested_at, id)
    WHERE second_agent_gift_invoice_credit_requested_at IS NOT NULL
      AND second_agent_gift_invoice_credit_id IS NULL
      AND deleted_at IS NULL AND deleting_at IS NULL;
