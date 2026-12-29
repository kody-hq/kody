import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { filePackBytes } from '#universal/file-storage.ts'

export function normalizeFileStorageQuota(fallbackBytes: number) {
	return Number.isSafeInteger(fallbackBytes) && fallbackBytes > 0
		? fallbackBytes
		: 0
}

// Keep admission and the transfer cutover's compare-and-set on exactly the
// same rule. A per-workspace override is absolute, and zero disables writes.
export function fileStorageQuotaSql(org: string, fallback: string) {
	return `SELECT defaultBytes,overrideBytes,packs,
		COALESCE(overrideBytes,CASE WHEN defaultBytes=0 THEN 0 ELSE
			MIN(9007199254740991,defaultBytes+packs*${filePackBytes}) END) AS includedBytes
	FROM (
		SELECT COALESCE((SELECT included_bytes FROM file_storage_default_quota WHERE id=1),${fallback}) AS defaultBytes,
			(SELECT included_bytes FROM file_storage_quota_overrides WHERE org_id=${org}) AS overrideBytes,
			COALESCE((SELECT packs FROM file_storage_billing WHERE org_id=${org}
				AND subscription_id IS NOT NULL AND period_end>unixepoch()
				AND (status='active' OR (status='awaiting_payment' AND renewal_grace_until>unixepoch()))),0) AS packs
	)`
}

export async function readFileStorageQuota(
	db: D1Database,
	fallbackBytes: number,
	orgId?: OwnerId,
) {
	const row = await db
		.prepare(fileStorageQuotaSql('?1', '?2'))
		.bind(orgId ?? null, normalizeFileStorageQuota(fallbackBytes))
		.first<{
			defaultBytes: number
			overrideBytes: number | null
			includedBytes: number
			packs: number
		}>()
	if (!row) throw new Error('File storage allowance is unavailable.')
	return row
}
