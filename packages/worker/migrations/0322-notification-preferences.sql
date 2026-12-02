-- Per person, per kind, per channel notification choices. A missing row means
-- the kind's default in universal/notification-catalog.ts. Locked cells are
-- never stored. `source` records where the latest choice came from.
CREATE TABLE notification_preferences (
	user_id TEXT NOT NULL,
	kind TEXT NOT NULL,
	channel TEXT NOT NULL CHECK (channel IN ('email', 'app', 'browser', 'agent')),
	enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
	source TEXT NOT NULL CHECK (
		source IN ('settings', 'signup', 'email_link', 'admin', 'newsletter_page')
	),
	updated_at TEXT NOT NULL,
	PRIMARY KEY (user_id, kind, channel)
);

-- One row per browser profile that granted web push to a signed-in person.
CREATE TABLE browser_push_subscriptions (
	id TEXT PRIMARY KEY NOT NULL,
	user_id TEXT NOT NULL,
	endpoint TEXT NOT NULL UNIQUE,
	p256dh TEXT NOT NULL,
	auth TEXT NOT NULL,
	label TEXT NOT NULL,
	enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	last_used_at TEXT
);

CREATE INDEX idx_browser_push_subscriptions_user
	ON browser_push_subscriptions (user_id);

-- Tips unsubscribes turn every tips email kind off.
INSERT INTO notification_preferences (user_id, kind, channel, enabled, source, updated_at)
SELECT o.user_id, k.kind, 'email', 0, 'email_link', o.opted_out_at
FROM user_tips_email_opt_outs o
CROSS JOIN (
	SELECT 'connect_agent' AS kind
	UNION ALL SELECT 'keep_package'
	UNION ALL SELECT 'second_agent'
	UNION ALL SELECT 'cooling_home'
	UNION ALL SELECT 'advocate_referral'
) k
WHERE true
ON CONFLICT (user_id, kind, channel) DO NOTHING;

DROP TABLE user_tips_email_opt_outs;

-- Newsletter choices made on the account move as they are.
INSERT INTO notification_preferences (user_id, kind, channel, enabled, source, updated_at)
SELECT stable_user_id, 'newsletter', 'email', marketing_email_opt_in,
	COALESCE(marketing_email_opt_in_source, 'settings'),
	COALESCE(marketing_email_opt_in_updated_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM users
WHERE marketing_email_opt_in_updated_at IS NOT NULL OR marketing_email_opt_in = 1
ON CONFLICT (user_id, kind, channel) DO NOTHING;

-- A verified account with no choice of its own but a confirmed public
-- sign-up for the same address is subscribed.
INSERT INTO notification_preferences (user_id, kind, channel, enabled, source, updated_at)
SELECT u.stable_user_id, 'newsletter', 'email', 1, 'newsletter_page', s.confirmed_at
FROM users u
JOIN newsletter_signups s
	ON s.email = u.email AND s.status = 'confirmed' AND s.confirmed_at IS NOT NULL
WHERE u.email_verified_at IS NOT NULL
	AND u.deleted_at IS NULL AND u.deleting_at IS NULL
	AND u.marketing_email_opt_in_updated_at IS NULL
ON CONFLICT (user_id, kind, channel) DO NOTHING;

ALTER TABLE users DROP COLUMN marketing_email_opt_in;
ALTER TABLE users DROP COLUMN marketing_email_opt_in_updated_at;
ALTER TABLE users DROP COLUMN marketing_email_opt_in_source;
