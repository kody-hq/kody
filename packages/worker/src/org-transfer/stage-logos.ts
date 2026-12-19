import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type { OrgTransferLogoCopy } from './plan.ts'
import { orgTransferStagingTerminalStates } from './staging-state.ts'

// A PUT can finish after a timeout or after an immediate compensating
// delete. Allow the same grace after expiry as for staged artifact writers.
const writerGraceMs = 3 * 60_000

/** Reserve each destination immediately before its copy. Earlier uploads
 * can outlast the journal and the janitor's grace period. The returned
 * statement must run in the same batch that makes these keys live. */
export async function stageOrgTransferLogos(
	db: D1Database,
	transferId: string | undefined,
	copies: Array<OrgTransferLogoCopy>,
	copyLogo: (copy: OrgTransferLogoCopy) => Promise<void>,
): Promise<Array<D1PreparedStatement>> {
	if (!copies.length) return []
	if (!transferId) throw new Error('Missing logo transfer journal.')
	const reserve = db.prepare(
		`INSERT INTO org_transfer_logo_copies (logo_key, transfer_id, cleanup_after_ms)
		 SELECT ?, transfer_id, expires_at_ms + ? FROM org_transfer_staging
		 WHERE transfer_id = ? AND state = 'staging'
		   AND expires_at_ms > unixepoch('subsec') * 1000`,
	)
	const keys: Array<string> = []
	for (const copy of copies) {
		// Keep the reviewed owner and directory. Each attempt owns its copy.
		const directory = copy.toKey.slice(0, copy.toKey.lastIndexOf('/') + 1)
		const extension = copy.toKey.match(/\.[^./]+$/)?.[0] ?? ''
		// Logo URLs use the first 16 hex digits to version the image.
		const tag = /\/([0-9a-f]{16})[^/]*$/.exec(copy.fromKey)?.[1]
		copy.toKey = `${directory}${tag ? tag + '-' : ''}transfer-${crypto.randomUUID()}${extension}`
		const result = await reserve
			.bind(copy.toKey, writerGraceMs, transferId)
			.run()
		if (result.meta.changes !== 1)
			throw new Error('Logo transfer staging is no longer active.')
		keys.push(copy.toKey)
		await copyLogo(copy)
	}
	return [
		db
			.prepare(
				`DELETE FROM org_transfer_logo_copies
			 WHERE transfer_id = ? AND logo_key IN (SELECT value FROM json_each(?))`,
			)
			.bind(transferId, JSON.stringify(keys)),
	]
}

/** Journal decisions are terminal. Only uncommitted copies can remain
 * here after cutover, including a previous attempt on the same journal. */
export async function sweepOrgTransferLogos(env: Env, now: number) {
	const { results } = await env.APP_DB.prepare(
		`UPDATE org_transfer_logo_copies SET cleanup_after_ms = ?
		 WHERE logo_key IN (
		   SELECT c.logo_key FROM org_transfer_logo_copies c
		   JOIN org_transfer_staging t ON t.transfer_id = c.transfer_id
		   WHERE c.cleanup_after_ms <= ? AND t.state IN ${orgTransferStagingTerminalStates}
		   ORDER BY c.cleanup_after_ms, c.logo_key LIMIT 8
		 )
		 RETURNING logo_key`,
	)
		.bind(now + writerGraceMs, now)
		.all<{ logo_key: string }>()
	for (const { logo_key: key } of results) {
		try {
			if (!/\/(?:[a-f0-9]{16}-)?transfer-[a-f0-9-]{36}(?:\.[^./]+)?$/.test(key))
				throw new Error('Refusing to delete a non-transfer logo key.')
			await withDeadline(
				{ label: 'community_assets.delete', timeoutMs: outboundTimeoutMs.r2 },
				() => env.COMMUNITY_ASSETS.delete(key),
			)
			await env.APP_DB.prepare(
				'DELETE FROM org_transfer_logo_copies WHERE logo_key = ?',
			)
				.bind(key)
				.run()
		} catch (error) {
			reportHandledError('org-transfer-cleanup-logo', error)
		}
	}
}
