-- Deleting a package left rows that only mean something while it exists:
-- its enablements (cron, subscription, webhook), its webhook endpoints (whose
-- URLs still accepted deliveries for a package that was gone), and a few
-- package-keyed grants and queues. Jobs live in JOBS_DB and were removed, so
-- the leftover cron enablements never fired, but every leftover row still
-- showed in enablement lists.
--
-- A saved_packages row is hard-deleted only by packageDelete, account
-- deletion, and the soft-delete purge; an org soft-delete keeps it (restorable)
-- and an org transfer re-points it. So an AFTER DELETE trigger removes the
-- dependents in the same statement for every path, and this migration deletes
-- the rows already left behind by packages that have no saved_packages row at
-- all (soft-deleted packages count as present).
--

CREATE INDEX IF NOT EXISTS enablements_package ON enablements (package_id);

DELETE FROM enablements
WHERE NOT EXISTS (
	SELECT 1 FROM saved_packages WHERE saved_packages.id = enablements.package_id
);

DELETE FROM webhook_apply_destination_grants
WHERE NOT EXISTS (
	SELECT 1 FROM saved_packages WHERE saved_packages.id = webhook_apply_destination_grants.package_id
);

DELETE FROM webhook_apply_destination_pending
WHERE NOT EXISTS (
	SELECT 1 FROM saved_packages WHERE saved_packages.id = webhook_apply_destination_pending.package_id
);

DELETE FROM webhook_endpoints
WHERE NOT EXISTS (
	SELECT 1 FROM saved_packages
	WHERE saved_packages.id = webhook_endpoints.package_id
);

DELETE FROM package_git_write_minters
WHERE NOT EXISTS (
	SELECT 1 FROM saved_packages
	WHERE saved_packages.id = package_git_write_minters.package_id
);

DELETE FROM credential_mapping_proposals
WHERE NOT EXISTS (
	SELECT 1 FROM saved_packages
	WHERE saved_packages.id = credential_mapping_proposals.package_id
);

DELETE FROM package_app_capability_allowances
WHERE NOT EXISTS (
	SELECT 1 FROM saved_packages
	WHERE saved_packages.id = package_app_capability_allowances.package_id
);

DELETE FROM saved_package_search_index_debt
WHERE NOT EXISTS (
	SELECT 1 FROM saved_packages
	WHERE saved_packages.id = saved_package_search_index_debt.package_id
);

CREATE TRIGGER package_dependents_delete_on_saved_package_delete
AFTER DELETE ON saved_packages
BEGIN
	DELETE FROM enablements WHERE package_id = OLD.id;
	DELETE FROM webhook_apply_destination_grants WHERE package_id = OLD.id;
	DELETE FROM webhook_apply_destination_pending WHERE package_id = OLD.id;
	DELETE FROM webhook_endpoints WHERE package_id = OLD.id;
	DELETE FROM package_git_write_minters WHERE package_id = OLD.id;
	DELETE FROM credential_mapping_proposals WHERE package_id = OLD.id;
	DELETE FROM package_app_capability_allowances WHERE package_id = OLD.id;
	DELETE FROM saved_package_search_index_debt WHERE package_id = OLD.id;
END;
