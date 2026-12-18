-- A cross-owner watchdog cannot seek through owner-leading alarm indexes.
-- Use the id to break ties when many jobs share the same scheduled minute.
CREATE INDEX idx_jobs_watchdog_due ON jobs(next_run_at, id)
WHERE enabled = 1 AND kill_switch_enabled = 0;

-- Keep only occurrence fences that currently block the next run or retry.
CREATE INDEX idx_jobs_watchdog_stuck ON jobs(id)
WHERE enabled = 1 AND kill_switch_enabled = 0
  AND last_completed_scheduled_for IS NOT NULL
  AND last_completed_scheduled_for = COALESCE(retry_scheduled_for, next_run_at);
