-- Single-use claims for MCP OAuth authorization codes. The provider keeps the
-- grant in Workers KV (read, check, write back), so concurrent exchanges of
-- one code could both pass its unused check. `/oauth/token` claims the code
-- hash here first; only the INSERT winner reaches the provider.

CREATE TABLE oauth_authorization_code_claims (
	code_hash TEXT PRIMARY KEY NOT NULL,
	claim_id TEXT NOT NULL,
	state TEXT NOT NULL CHECK (state IN ('pending', 'consumed')),
	expires_at TEXT NOT NULL,
	created_at TEXT NOT NULL
);

CREATE INDEX oauth_authorization_code_claims_expires_at_idx
	ON oauth_authorization_code_claims (expires_at);
