/**
 * Workers-unit APP_DB starts empty; production applies migration
 * `0387-oauth-authorization-code-claims.sql`. Suites that exchange MCP OAuth
 * authorization codes on `/oauth/token` create the claim table first.
 */
export async function ensureOAuthAuthorizationCodeClaimsTestSchema(
	db: D1Database,
) {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS oauth_authorization_code_claims (
				code_hash TEXT PRIMARY KEY NOT NULL,
				claim_id TEXT NOT NULL,
				state TEXT NOT NULL CHECK (state IN ('pending', 'consumed')),
				expires_at TEXT NOT NULL,
				created_at TEXT NOT NULL
			)`,
		)
		.run()
}
