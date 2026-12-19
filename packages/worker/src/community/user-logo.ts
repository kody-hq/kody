import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

/** Permanent: a converted org can retain its old owner's key indefinitely.
 * Keep any exact reference, including rows that can still be restored.
 * Fresh uploads have distinct keys so a later writer cannot reuse this
 * object while the delete is in flight. */
export async function deleteUnreferencedUserLogo(input: {
	db: D1Database
	env: Pick<Env, 'COMMUNITY_ASSETS'>
	table: 'user_oauth_apps' | 'mcp_server_settings'
	key: string
}) {
	const referenced = await input.db
		.prepare(`SELECT 1 FROM ${input.table} WHERE logo_key = ? LIMIT 1`)
		.bind(input.key)
		.first()
	if (referenced) return
	await withDeadline(
		{ label: 'community_assets.delete', timeoutMs: outboundTimeoutMs.r2 },
		() => input.env.COMMUNITY_ASSETS.delete(input.key),
	)
}
