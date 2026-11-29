import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	readCurrentEntitlementResourceUsage,
	type EntitlementUsageEnv,
} from '#worker/entitlements/service.ts'
import { listMemoriesByUserId } from '#mcp/memory/repo.ts'
import {
	userHasFirstExecute,
	userHasFirstSearch,
} from '#worker/identity/activation-stamps.ts'
import type {
	OnboardingChecklistItem,
	OnboardingChecklistItemId,
} from '#universal/onboarding-process.ts'

/**
 * Derived onboarding progress. Every item is computed from data the platform
 * already stores. Dismissal lives on `users.onboarding_checklist_dismissed_at`.
 */

import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
export type { OnboardingChecklistItem, OnboardingChecklistItemId }

export type OnboardingChecklist = {
	items: Array<OnboardingChecklistItem>
	complete: boolean
}

export type OnboardingChecklistEnv = Pick<Env, 'APP_DB'> & EntitlementUsageEnv

/**
 * Compute the checklist from existing signals: MCP OAuth grants (passed in),
 * a Step 2 access win (first search, memory, execute, or package), a second host grant,
 * and the saved-package meter. Individual probe failures fail open to "not
 * done" so a storage blip never breaks onboarding surfaces. The optional
 * first-win email loop is not a checklist item.
 */
// Activation and dismissal are person-keyed. Resources are org-keyed.
// OAuth and activation APIs still brand their person storage keys as OwnerId.
export const loadOnboardingAccessWin = Effect.fn('mcp.loadOnboardingAccessWin')(
	function* (
		env: OnboardingChecklistEnv,
		userId: OwnerId,
		personId: OwnerId,
	): Effect.fn.Return<boolean> {
		const now = yield* DateTime.nowAsDate
		const [firstSearch, execute, memories, savedPackages] = yield* Effect.all(
			[
				legacy('userHasFirstSearch', () =>
					userHasFirstSearch(env.APP_DB, personId),
				).pipe(Effect.orElseSucceed(() => false)),
				legacy('userHasFirstExecute', () =>
					userHasFirstExecute(env.APP_DB, personId),
				).pipe(Effect.orElseSucceed(() => false)),
				legacy('listMemoriesByUserId.onboardingAccessWin', () =>
					listMemoriesByUserId(env.APP_DB, userId, { limit: 1 }),
				).pipe(
					Effect.map((rows) => rows.length > 0),
					Effect.orElseSucceed(() => false),
				),
				legacy('readCurrentEntitlementResourceUsage.onboardingAccessWin', () =>
					readCurrentEntitlementResourceUsage({
						db: env.APP_DB,
						env,
						userId,
						resource: 'saved_packages',
						now,
					}),
				).pipe(
					Effect.map((count) => count > 0),
					Effect.orElseSucceed(() => false),
				),
			],
			{ concurrency: 4 },
		)
		return firstSearch || execute || memories || savedPackages
	},
)

/**
 * Newest active memory subject for Step 3 reuse chrome. This is newest-active,
 * not a recorded Step 2 snapshot — the chip truncates long subjects and hides
 * if nothing sensible remains. Fail-open to null so a storage blip never
 * invents an artifact.
 */
export function loadOnboardingAccessWinMemorySubject(
	env: OnboardingChecklistEnv,
	userId: OwnerId,
) {
	return legacy('listMemoriesByUserId.onboardingSubject', () =>
		listMemoriesByUserId(env.APP_DB, userId, {
			statuses: ['active'],
			limit: 1,
		}),
	).pipe(
		Effect.map((rows) => rows[0]?.subject.trim() || null),
		Effect.catchCause(() => Effect.succeed(null)),
	)
}

export const deriveOnboardingChecklist = Effect.fn(
	'mcp.deriveOnboardingChecklist',
)(function* (input: {
	env: OnboardingChecklistEnv
	userId: OwnerId
	personId: OwnerId
	emailVerified: boolean
	hasMcpClient: boolean
	hasAccessWin?: boolean
	hasSecondMcpClient?: boolean
	savedPackageCount?: number
	now?: Date
}): Effect.fn.Return<OnboardingChecklist> {
	const { env, userId } = input
	const now = input.now ?? (yield* DateTime.nowAsDate)
	const [hasAccessWin, savedPackages] = yield* Effect.all(
		[
			input.hasAccessWin === undefined
				? loadOnboardingAccessWin(env, userId, input.personId)
				: Effect.succeed(input.hasAccessWin),
			input.savedPackageCount !== undefined
				? Effect.succeed(input.savedPackageCount)
				: legacy(
						'readCurrentEntitlementResourceUsage.onboardingChecklist',
						() =>
							readCurrentEntitlementResourceUsage({
								db: env.APP_DB,
								env,
								userId,
								resource: 'saved_packages',
								now,
							}),
					).pipe(Effect.orElseSucceed(() => 0)),
		],
		{ concurrency: 2 },
	)

	const items: Array<OnboardingChecklistItem> = [
		{ id: 'verify-email', done: input.emailVerified },
		{ id: 'connect-agent', done: input.hasMcpClient },
		{ id: 'give-access', done: hasAccessWin === true },
		{
			id: 'connect-second-agent',
			done: input.hasSecondMcpClient === true,
		},
		{ id: 'install-starter', done: savedPackages > 0 },
	]
	return {
		items,
		complete: items.every((item) => item.done),
	}
})

export function readOnboardingChecklistDismissed(input: {
	env: Pick<Env, 'APP_DB'>
	personId: OwnerId
}): Effect.Effect<boolean> {
	return readDismissedAtColumn(input.env.APP_DB, input.personId).pipe(
		Effect.map(Boolean),
		Effect.orElseSucceed(() => false),
	)
}

export const dismissOnboardingChecklist = Effect.fn(
	'mcp.dismissOnboardingChecklist',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	personId: OwnerId
}): Effect.fn.Return<void, unknown> {
	const dismissedAt = (yield* DateTime.nowAsDate).toISOString()
	yield* writeDismissedAtColumn(input.env.APP_DB, input.personId, dismissedAt)
})

function readDismissedAtColumn(db: D1Database, personId: OwnerId) {
	return outbound(
		'mcp.onboardingChecklist.readDismissedAt',
		() =>
			db
				.prepare(
					`SELECT onboarding_checklist_dismissed_at
			 FROM users
			 WHERE stable_user_id = ?
			 ${andLiveDeletedAtSql()} LIMIT 1`,
				)
				.bind(personId)
				.first<{ onboarding_checklist_dismissed_at: string | null }>(),
		{ timeout: 'Infinity' },
	).pipe(
		Effect.map((row) => row?.onboarding_checklist_dismissed_at?.trim() || null),
	)
}

function writeDismissedAtColumn(
	db: D1Database,
	personId: OwnerId,
	dismissedAt: string,
) {
	return outbound(
		'mcp.onboardingChecklist.dismiss',
		() =>
			db
				.prepare(
					`UPDATE users
			 SET onboarding_checklist_dismissed_at = ?,
			     updated_at = CURRENT_TIMESTAMP
			 WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(dismissedAt, personId)
				.run(),
		{ timeout: 'Infinity' },
	).pipe(Effect.mapError(outboundCause))
}
