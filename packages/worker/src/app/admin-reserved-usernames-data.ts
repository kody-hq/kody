import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import type { AdminReservedUsernamesLoaderData } from '#universal/loader-data.ts'
import { loadReservedUsernameAdminSnapshot } from '#worker/identity/reserved-username-settings.ts'

export const loadAdminReservedUsernamesData = Effect.fn(
	'admin-reserved-usernames-data.loadAdminReservedUsernamesData',
)(function* (
	env: Env,
): Effect.fn.Return<AdminReservedUsernamesLoaderData, unknown> {
	const snapshot = yield* legacy(
		'admin-reserved-usernames-data.loadReservedUsernameAdminSnapshot',
		() => loadReservedUsernameAdminSnapshot(env),
	)
	return {
		ok: true,
		...snapshot,
	}
})
