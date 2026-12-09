-- An app profile's recorded grants that wait for an owner (ADR 0104): a
-- private app whose publish scan was uncertain asks for access its profile
-- does not hold yet. 'pending' until an owner approves (the grants apply and
-- this clears) or denies ('denied'). The reasons are the scan's, for review.
-- Purely additive: an older Worker ignores the columns.

ALTER TABLE package_app_authority ADD COLUMN profile_grants_review TEXT;
ALTER TABLE package_app_authority ADD COLUMN profile_grants_review_reasons_json TEXT;
