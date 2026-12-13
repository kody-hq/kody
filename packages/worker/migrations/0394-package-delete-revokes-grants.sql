-- Deleting a package left its `package` and `app` grants live (both name the
-- package id). Org binding counts any live grant, so an outside collaborator
-- whose only grant was on the deleted package stayed bound to the org and
-- could still pick it and mint org-bound OAuth tokens.
--
-- Extend the saved_packages AFTER DELETE cascade (0356) so every hard-delete
-- path soft-deletes those grants (as a revoke does), revokes pending package
-- and app grant invites, and bumps the org access epoch so cached access
-- decisions refresh. Then retire the grants and invites already left behind
-- by packages that have no saved_packages row.

UPDATE orgs
SET access_epoch = access_epoch + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE deleted_at IS NULL
	AND EXISTS (
		SELECT 1 FROM grants g
		WHERE g.org_id = orgs.id
			AND g.resource_type IN ('package', 'app')
			AND g.deleted_at IS NULL
			AND NOT EXISTS (
				SELECT 1 FROM saved_packages sp WHERE sp.id = g.resource_id
			)
	);

UPDATE grants
SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE resource_type IN ('package', 'app')
	AND deleted_at IS NULL
	AND NOT EXISTS (
		SELECT 1 FROM saved_packages sp WHERE sp.id = grants.resource_id
	);

UPDATE invites
SET status = 'revoked'
WHERE kind = 'grant'
	AND resource_type IN ('package', 'app')
	AND status = 'pending'
	AND NOT EXISTS (
		SELECT 1 FROM saved_packages sp WHERE sp.id = invites.resource_id
	);

DROP TRIGGER IF EXISTS package_grants_revoke_on_saved_package_delete;

CREATE TRIGGER package_grants_revoke_on_saved_package_delete
AFTER DELETE ON saved_packages
BEGIN
	UPDATE orgs
	SET access_epoch = access_epoch + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE id = OLD.user_id
		AND deleted_at IS NULL
		AND EXISTS (
			SELECT 1 FROM grants
			WHERE org_id = OLD.user_id
				AND resource_type IN ('package', 'app')
				AND resource_id = OLD.id
				AND deleted_at IS NULL
		);
	UPDATE grants
	SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE org_id = OLD.user_id
		AND resource_type IN ('package', 'app')
		AND resource_id = OLD.id
		AND deleted_at IS NULL;
	UPDATE invites
	SET status = 'revoked'
	WHERE org_id = OLD.user_id
		AND kind = 'grant'
		AND resource_type IN ('package', 'app')
		AND resource_id = OLD.id
		AND status = 'pending';
END;
