-- CI OIDC token exchange (trusted publishing) for profiles. A CI job sends a
-- short-lived OIDC JWT from its issuer and gets a short-lived profile token
-- when a trust rule on that profile matches. Purely additive and gated by the
-- `ci-oidc-exchange` flag, so an older Worker ignores these tables.
--
-- `oidc_issuers`: custom issuers an org adds (built-in issuers such as GitHub
-- Actions live in code). `pinned_key_thumbprints_json` is an optional pin
-- (RFC 7638 SHA-256 thumbprints); `seen_key_thumbprints_json` is the last JWKS
-- seen, for key change alerts.
CREATE TABLE oidc_issuers (
	id TEXT PRIMARY KEY NOT NULL,
	org_id TEXT NOT NULL,
	issuer_url TEXT NOT NULL,
	label TEXT NOT NULL,
	preset TEXT,
	pinned_key_thumbprints_json TEXT,
	seen_key_thumbprints_json TEXT,
	created_by_user_id TEXT NOT NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX oidc_issuers_org_url ON oidc_issuers (org_id, issuer_url);

-- `issuer_ref` is `builtin:<id>` or an `oidc_issuers.id` in the same org.
-- `conditions_json` is a list of claim conditions that must all match.
-- `scopes_json` lists the token scopes the exchange mints (profile grants still
-- narrow them at run time).
CREATE TABLE profile_oidc_trust_rules (
	id TEXT PRIMARY KEY NOT NULL,
	org_id TEXT NOT NULL,
	profile_id TEXT NOT NULL REFERENCES profiles (id) ON DELETE CASCADE,
	issuer_ref TEXT NOT NULL,
	description TEXT NOT NULL DEFAULT '',
	conditions_json TEXT NOT NULL,
	token_lifetime_seconds INTEGER NOT NULL CHECK (
		token_lifetime_seconds BETWEEN 60 AND 21600
	),
	scopes_json TEXT NOT NULL,
	created_by_user_id TEXT NOT NULL,
	created_by_profile_id TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	last_used_at TEXT
);

CREATE INDEX profile_oidc_trust_rules_profile ON profile_oidc_trust_rules (
	profile_id
);

CREATE INDEX profile_oidc_trust_rules_org_issuer ON profile_oidc_trust_rules (
	org_id,
	issuer_ref
);

-- Each exchanged JWT id is burned once per issuer; a second insert is a replay.
-- Rows are pruned after the JWT expires.
CREATE TABLE oidc_exchange_jtis (
	issuer_url TEXT NOT NULL,
	jti TEXT NOT NULL,
	org_id TEXT NOT NULL,
	expires_at TEXT NOT NULL,
	PRIMARY KEY (issuer_url, jti)
);

CREATE INDEX oidc_exchange_jtis_expires ON oidc_exchange_jtis (expires_at);
