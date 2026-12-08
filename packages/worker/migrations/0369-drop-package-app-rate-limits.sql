-- Requires: the Worker from #5967 is live in production, so kody.appRateLimit
-- counts in PackageAppRateLimitBucket Durable Objects and nothing reads or
-- writes this table.

DROP TABLE IF EXISTS package_app_rate_limits;
