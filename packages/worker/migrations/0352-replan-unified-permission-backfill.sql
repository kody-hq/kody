DELETE FROM unified_permission_backfill_snapshots
WHERE json_extract(plan_json, '$.capturedAt') IS NOT
	(SELECT captured_at FROM unified_permission_cutover WHERE id = 1);

DELETE FROM unified_permission_backfill_progress
WHERE captured_at IS NOT
	(SELECT captured_at FROM unified_permission_cutover WHERE id = 1);
