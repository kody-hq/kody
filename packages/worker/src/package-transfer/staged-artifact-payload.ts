import { createHash } from 'node:crypto'
import { OrgTransferStagingError } from '#worker/org-transfer/staging-error.ts'
import {
	putPublishedPayload,
	readPublishedPayloadStream,
} from '#worker/package-runtime/published-payload-kv.ts'
import { transferIdFromArtifactKey } from '#worker/package-runtime/transfer-artifact-keys.ts'
import { registerOrgTransferArtifactKey } from './staged-artifact-journal.ts'

type Payload = Parameters<typeof putPublishedPayload>[2]

function hashPayload(payload: Payload) {
	const hash = createHash('sha256')
	if (typeof payload === 'string') hash.update(payload)
	else for (const chunk of payload()) hash.update(chunk)
	return hash.digest('hex')
}

async function hashStoredPayload(kv: KVNamespace, key: string) {
	const stream = await readPublishedPayloadStream(kv, key)
	if (!stream) return null
	const hash = createHash('sha256')
	const reader = stream.getReader()
	try {
		for (;;) {
			const chunk = await reader.read()
			if (chunk.done) return hash.digest('hex')
			hash.update(chunk.value)
		}
	} finally {
		reader.releaseLock()
	}
}

export function transferPayloadWriter(env: Env, transferId: string) {
	return async (key: string, payload: Payload) => {
		if (transferIdFromArtifactKey(key) !== transferId)
			throw new OrgTransferStagingError('staged_artifact_integrity_failed')
		const sha256 = hashPayload(payload)
		const kv = env.BUNDLE_ARTIFACTS_KV
		await registerOrgTransferArtifactKey({
			db: env.APP_DB,
			transferId,
			key,
			sha256,
		})
		const found = await hashStoredPayload(kv, key)
		if (found === sha256) return
		if (found !== null)
			throw new OrgTransferStagingError('staged_artifact_integrity_failed')
		await putPublishedPayload(kv, key, payload)
	}
}

export async function verifyOrgTransferArtifactPayloads(
	env: Env,
	transferId: string,
) {
	let after = ''
	for (;;) {
		const { results: rows } = await env.APP_DB.prepare(
			`SELECT r.resource_key, r.content_sha256 FROM org_transfer_staged_resources r
			 JOIN org_transfer_staging t USING (transfer_id)
			 WHERE r.transfer_id = ? AND r.kind = 'artifact' AND r.resource_key > ?
			  AND t.state = 'staging' AND t.expires_at_ms > unixepoch('subsec') * 1000
			 ORDER BY r.resource_key LIMIT 16`,
		)
			.bind(transferId, after)
			.all<{ resource_key: string; content_sha256: string }>()
		for (const row of rows) {
			if (
				!row.content_sha256 ||
				transferIdFromArtifactKey(row.resource_key) !== transferId ||
				(await hashStoredPayload(env.BUNDLE_ARTIFACTS_KV, row.resource_key)) !==
					row.content_sha256
			) {
				throw new Error(
					'Staged artifact payload failed integrity verification.',
				)
			}
		}
		if (rows.length < 16) return
		after = rows.at(-1)!.resource_key
	}
}
