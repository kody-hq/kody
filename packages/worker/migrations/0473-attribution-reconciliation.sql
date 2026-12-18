-- Cover the hourly cross-owner reconciliation in date and key order.
-- Keep the owner-leading indexes used by customer usage views.
CREATE INDEX idx_usage_attribution_reconciliation
  ON usage_attribution_daily (day, user_id, package_id, meter);
CREATE INDEX idx_visitor_attribution_reconciliation
  ON package_app_visitor_attribution_daily (
    day, user_id, package_id, visitor_user_id, visitor_profile_id, billed_org_id, meter
  );
