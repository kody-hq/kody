-- Manual runs, deferred completions and schedule edits must not move this clock.
ALTER TABLE jobs ADD COLUMN scheduled_start_ms INTEGER;
