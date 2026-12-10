import { desktopAuthHash, desktopAuthSecret } from './desktop-auth-request.ts'

export async function mintDesktopLoginGrant(input: {
	db: D1Database
	challenge: string
	personId: string
	issuedAt: number
	sessionExpiresAt: number
	rememberMe: boolean
	sourceTokenId?: string
	now?: number
}) {
	const code = desktopAuthSecret()
	const now = input.now ?? Date.now()
	await input.db
		.prepare('DELETE FROM desktop_login_grants WHERE expires_at < ?')
		.bind(now)
		.run()
	await input.db
		.prepare(
			'INSERT INTO desktop_login_grants (code_hash, challenge, person_id, session_issued_at, session_expires_at, remember_me, expires_at, source_token_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
		)
		.bind(
			await desktopAuthHash(code),
			input.challenge,
			input.personId,
			input.issuedAt,
			input.sessionExpiresAt,
			input.rememberMe ? 1 : 0,
			Math.min(now + 90_000, input.sessionExpiresAt),
			input.sourceTokenId ?? null,
		)
		.run()
	return code
}
