import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import * as Effect from 'effect/Effect'

export const readFileStorageQuota = Effect.fn('files.readFileStorageQuota')(
	function* (db: D1Database, fallbackBytes: number, orgId?: OwnerId) {
		const row = yield* d1('files.readFileStorageQuota', () =>
			db
				.prepare(
					`SELECT
				(SELECT included_bytes FROM file_storage_default_quota WHERE id = 1) AS defaultBytes,
				(SELECT included_bytes FROM file_storage_quota_overrides WHERE org_id = ?) AS overrideBytes`,
				)
				.bind(orgId ?? null)
				.first<{ defaultBytes: number | null; overrideBytes: number | null }>(),
		).pipe(Effect.mapError(outboundCause))
		const defaultBytes =
			row?.defaultBytes ??
			(Number.isSafeInteger(fallbackBytes) && fallbackBytes > 0
				? fallbackBytes
				: 0)
		const overrideBytes = row?.overrideBytes ?? null
		return {
			defaultBytes,
			overrideBytes,
			includedBytes: overrideBytes ?? defaultBytes,
		}
	},
)
