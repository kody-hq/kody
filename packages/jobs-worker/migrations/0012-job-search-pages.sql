-- A stable order that doesn't move as jobs run or change schedules.
CREATE INDEX idx_jobs_search_by_user ON jobs(user_id, id) WHERE deleted_at IS NULL;
