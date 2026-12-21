CREATE INDEX dr_paced_restore_drill_running_expiry
ON dr_paced_restore_drill_runs (COALESCE(lease_until, -1), day)
WHERE status = 'running';
