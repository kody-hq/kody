-- When an app profile's grants were last set (ADR 0104): by a clean publish,
-- an owner's approval, or an approval carried forward to a new publisher.
-- A denied call logged before this time is settled, so the owner's waiting
-- item for it clears. Purely additive: an older Worker ignores the column.

ALTER TABLE package_app_authority ADD COLUMN profile_grants_applied_at TEXT;
