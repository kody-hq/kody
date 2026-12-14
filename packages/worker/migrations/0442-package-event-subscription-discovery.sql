CREATE INDEX enablements_package_event_topic
	ON enablements (trigger_name, org_id, package_id, enabler_user_id)
	WHERE trigger_kind = 'subscription' AND state <> 'off';
