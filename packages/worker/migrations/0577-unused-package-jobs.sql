-- The first production observation starts the clock. Historical billing
-- attribution alone cannot distinguish all storage readers from writers.
ALTER TABLE saved_packages ADD COLUMN jobs_observed_at TEXT;
ALTER TABLE saved_packages ADD COLUMN jobs_checked_at TEXT;
ALTER TABLE saved_packages ADD COLUMN output_used_at TEXT;
ALTER TABLE saved_packages ADD COLUMN jobs_warned_at TEXT;
ALTER TABLE saved_packages ADD COLUMN jobs_paused_at TEXT;
ALTER TABLE saved_packages ADD COLUMN idle_job_count INTEGER;

CREATE INDEX idx_enabled_package_jobs ON enablements(org_id, package_id, enabled_at)
 WHERE state = 'on';

-- A notice belongs to the owner and plan that received it.
CREATE TRIGGER reset_idle_jobs_on_transfer AFTER UPDATE OF user_id ON saved_packages
WHEN OLD.user_id <> NEW.user_id
BEGIN
 UPDATE saved_packages SET jobs_observed_at = NULL, jobs_checked_at = NULL,
  output_used_at = NULL, jobs_warned_at = NULL, jobs_paused_at = NULL,
  idle_job_count = NULL WHERE id = NEW.id;
END;

CREATE TRIGGER reset_idle_jobs_on_upgrade AFTER UPDATE OF plan, stripe_plan,
 second_agent_standard_gift_expires_at, referral_standard_credit_expires_at ON orgs
WHEN NEW.plan <> 'free' OR NEW.stripe_plan IS NOT NULL
 OR datetime(NEW.second_agent_standard_gift_expires_at) > CURRENT_TIMESTAMP
 OR datetime(NEW.referral_standard_credit_expires_at) > CURRENT_TIMESTAMP
BEGIN
 UPDATE saved_packages SET jobs_observed_at = NULL, jobs_checked_at = NULL,
  jobs_warned_at = NULL, jobs_paused_at = NULL, idle_job_count = NULL
 WHERE user_id = NEW.id AND jobs_observed_at IS NOT NULL;
END;

-- Invalidate plans already waiting on another enabler's run.
CREATE TRIGGER fence_idle_job_pause AFTER UPDATE OF jobs_paused_at ON saved_packages
WHEN NEW.jobs_paused_at IS NOT NULL AND OLD.jobs_paused_at IS NULL
BEGIN
 UPDATE enablements SET revision = revision + 1
 WHERE org_id = NEW.user_id AND package_id = NEW.id AND state = 'on';
END;
