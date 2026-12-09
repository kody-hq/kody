-- Single-use nonces for the WebAuthn challenge and social-login state cookies.
-- The signed cookie names the nonce; verify/callback consumes it with an atomic
-- DELETE … RETURNING so a replayed or cleared cookie copy fails closed.

CREATE TABLE auth_ceremony_nonces (
	nonce_hash TEXT PRIMARY KEY NOT NULL,
	purpose TEXT NOT NULL,
	expires_at TEXT NOT NULL,
	created_at TEXT NOT NULL
);

CREATE INDEX auth_ceremony_nonces_expires_at_idx
	ON auth_ceremony_nonces (expires_at);
