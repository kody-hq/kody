-- The existing paused_reason constraint covers the three original reasons.
-- Leave those values and that constraint intact during a rolling deployment.
-- A profile pause keeps state = 'paused' and records its detail separately.
ALTER TABLE enablements ADD COLUMN profile_pause_reason TEXT
	CHECK (profile_pause_reason IS NULL OR profile_pause_reason = 'profile_inactive');
ALTER TABLE enablements ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;

-- A pause can change twice in one millisecond. Advance a revision even for
-- legacy writers and same-time off/on cycles. The trigger's own update
-- writes only revision and therefore never triggers another increment.
CREATE TRIGGER enablements_advance_revision
AFTER UPDATE OF state, paused_reason, profile_pause_reason, paused_permission, paused_resource_type,
	paused_resource_id, paused_credential_id, paused_at, enabled_at, disabled_at,
	org_id, package_id, trigger_kind, trigger_name, instance_id, enabler_user_id,
	enabler_scopes_json, enabler_profile_id, sender_kind, sender_value,
	credential_mapping_json ON enablements
BEGIN
	UPDATE enablements SET revision = OLD.revision + 1 WHERE id = NEW.id;
END;

-- The run gate checks per-trigger picks in credential_mappings. Invalidate
-- decisions based on an earlier pick, even for writers on the previous
-- Worker version. Defaults and a repeat save of the same picks have no effect.
CREATE TRIGGER enablement_mapping_insert_revision
AFTER INSERT ON credential_mappings WHEN NEW.target = 'enablement'
BEGIN
	UPDATE enablements SET revision = revision + 1 WHERE id = NEW.enablement_id;
END;

CREATE TRIGGER enablement_mapping_delete_revision
AFTER DELETE ON credential_mappings WHEN OLD.target = 'enablement'
BEGIN
	UPDATE enablements SET revision = revision + 1 WHERE id = OLD.enablement_id;
END;

CREATE TRIGGER enablement_mapping_update_revision
AFTER UPDATE OF org_id, package_id, need_key, target, person_user_id,
	enablement_id, credential_ids_json ON credential_mappings
WHEN (OLD.target = 'enablement' OR NEW.target = 'enablement') AND (
	OLD.org_id <> NEW.org_id OR OLD.package_id <> NEW.package_id
	OR OLD.need_key <> NEW.need_key OR OLD.target <> NEW.target
	OR OLD.person_user_id <> NEW.person_user_id OR OLD.enablement_id <> NEW.enablement_id
	OR OLD.credential_ids_json <> NEW.credential_ids_json
)
BEGIN
	UPDATE enablements SET revision = revision + 1
	WHERE id IN (OLD.enablement_id, NEW.enablement_id) AND id <> '';
END;
