// effect-edge: host waitUntil callback for detached entitlement warning delivery
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { canonicalJsonStringify } from '@kody-internal/shared/canonical-json.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestCredential } from '@kody-internal/shared/request-context.ts'
import { sha256Base64Url } from '@kody-internal/shared/sha256.ts'
import {
	nextUtcDayStart,
	nextUtcWeekStart,
	utcDayKey,
} from '@kody-internal/shared/date-keys.ts'
import {
	sendEntitlementWarningNow,
	userEntitlementApproachingThreshold,
	type UserEntitlementWarningKind,
} from '#worker/entitlements/user-entitlement-warning-emails.ts'
import {
	entitlementResourceLabels,
	executeCallsPerMinutePerSeat,
	resolveEntitlementLimit,
} from '#universal/plans.ts'
import type { CredentialCallMap } from '#worker/credentials/credential-call-map.ts'
import type { OrgBudgetGateContext } from '#worker/entitlements/budget-gate.ts'
import {
	consumeExecuteUniqueWorkerDay,
	resolveLiveEntitlementForResource,
	type ExecuteUniqueWorkerDayUsage,
	type ExecuteUniqueWorkerUsage,
} from '#worker/entitlements/service.ts'
import { userMeterRpc } from '#worker/entitlements/user-meter-client.ts'
import { recordUsage } from '#worker/usage/record-usage.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	findWalletGuardLimitError,
	prepareWalletGuard,
} from '#worker/wallet-guard/enforce.ts'
import type { ClaimWorkerDay } from './executor.ts'

/**
 * Per-seat base for the hosted execute runaway brake. The org limit is
 * seats × this (min one seat), then admin overrides may raise it via
 * {@link resolveEntitlementLimit}. Production's busiest org-minute over
 * the 30 days to 2026-10-10 was 64 calls, so 300 (about 5×) never touches
 * real one-seat work while still bounding a fan-out storm that only hits
 * warm workers and so never reaches the unique-worker cap.
 */
export const executeCallsPerMinutePerOrg = executeCallsPerMinutePerSeat

export const executeRateLimitedErrorCode = 'execute_rate_limited' as const

/**
 * Identical execute calls (same code and same params) one
 * connection may start per window before the loop brake refuses. Polling a
 * status every 3 seconds stays under it; a back-to-back retry loop (each
 * call returns in a second or two) trips it within the first minute. The
 * brake only covers calls that cannot differ, so any change to code or
 * params runs normally.
 */
export const identicalExecuteCallsPerWindow = 20
export const identicalExecuteCallWindowMs = 60_000

export const executeLoopDetectedErrorCode = 'execute_loop_detected' as const

/**
 * Brake refusals are caller-clearable (wait or stop looping), so they are
 * {@link McpCallerError}s: they stay on `mcp-event` lines and out of Sentry.
 */
export class ExecuteLoopDetectedError extends McpCallerError {
	readonly code = executeLoopDetectedErrorCode
	readonly retryAfterMs: number

	constructor(input: { repeats: number; retryAfterMs: number }) {
		const seconds = Math.max(1, Math.ceil(input.retryAfterMs / 1000))
		const windowSeconds = identicalExecuteCallWindowMs / 1000
		super(
			`Execute loop detected: this connection ran the same code with the same params ${input.repeats} times in the last ${windowSeconds}s. You are probably looping. Stop and read the last result before retrying, or change the code or params. The same call is refused for ${seconds}s.`,
		)
		this.name = 'ExecuteLoopDetectedError'
		this.retryAfterMs = input.retryAfterMs
	}
}

/**
 * Repeat key for the loop brake: the connection (credential, acting user,
 * and the caller's conversation id when it sent one) plus the exact code,
 * canonical params, and the normalized credentials call map
 * (so equivalent pick shapes share a key).
 */
export function executeRepeatKey(input: {
	credential: Pick<RequestCredential, 'kind' | 'id'> | null
	actorUserId: string | null
	conversationId: string | undefined
	code: string | undefined
	params: Record<string, unknown> | undefined
	credentials?: CredentialCallMap | null
}) {
	return legacy('sha256Base64Url.executeRepeatKey', () =>
		sha256Base64Url(
			canonicalJsonStringify({
				credentialKind: input.credential?.kind ?? null,
				credentialId: input.credential?.id ?? null,
				actorUserId: input.actorUserId,
				conversationId: input.conversationId ?? null,
				code: input.code ?? null,
				params: input.params ?? null,
				...(input.credentials
					? { credentials: Object.fromEntries(input.credentials) }
					: {}),
			}),
		),
	)
}

export class ExecuteRateLimitedError extends McpCallerError {
	readonly code = executeRateLimitedErrorCode
	readonly retryAfterMs: number

	constructor(input: { limitPerMinute: number; retryAfterMs: number }) {
		const seconds = Math.max(1, Math.ceil(input.retryAfterMs / 1000))
		super(
			`Execute rate limit: this account started ${input.limitPerMinute} execute calls in the last minute, the runaway safety limit. Wait ${seconds}s before retrying, and check for an agent loop or unbounded fan-out.`,
		)
		this.name = 'ExecuteRateLimitedError'
		this.retryAfterMs = input.retryAfterMs
	}
}

/** Machine-readable brake refusal for the execute tool's structured error. */
export function executeAdmissionStructuredContent(error: unknown) {
	if (
		error instanceof ExecuteRateLimitedError ||
		error instanceof ExecuteLoopDetectedError
	) {
		return {
			admission: { code: error.code, retryAfterMs: error.retryAfterMs },
		}
	}
	const walletGuardError = findWalletGuardLimitError(error)
	if (walletGuardError) return { rateLimit: walletGuardError.details }
	return {}
}

/** Refuses the call before any claim, bundle, or sandbox work. */
export const admitHostedExecuteCall = Effect.fn('mcp.admitHostedExecuteCall')(
	function* (input: {
		env: Env
		ownerId: OwnerId
		email: string | null | undefined
		/** From `walletGuardActorUserId`; null for automation. */
		actorUserId: string | null
		repeatKey?: string
		now?: Date
	}) {
		const now = input.now ?? (yield* DateTime.nowAsDate)
		const entitlement = yield* legacy(
			'resolveLiveEntitlementForResource.executeAdmission',
			() =>
				resolveLiveEntitlementForResource({
					db: input.env.APP_DB,
					userId: input.ownerId,
					email: input.email,
					resource: 'execute_calls_per_minute',
					now,
				}),
		)
		const limitPerMinute = resolveEntitlementLimit(
			entitlement,
			'execute_calls_per_minute',
			now,
		)
		const walletGuard = yield* legacy(
			'prepareWalletGuard.executeAdmission',
			() =>
				prepareWalletGuard({
					env: input.env,
					ownerId: input.ownerId,
					email: input.email,
					actorUserId: input.actorUserId,
					guard: 'execute',
					now,
				}),
		)
		const admission = yield* legacy('userMeterRpc.admitExecuteCall', () =>
			userMeterRpc({
				env: input.env,
				userId: input.ownerId,
			}).admitExecuteCall({
				nowMs: now.getTime(),
				limitPerMinute,
				...(walletGuard ? { walletGuard: { checks: walletGuard.checks } } : {}),
				...(input.repeatKey
					? {
							repeat: {
								key: input.repeatKey,
								limit: identicalExecuteCallsPerWindow,
								windowMs: identicalExecuteCallWindowMs,
							},
						}
					: {}),
			}),
		)
		if (admission.admitted) return
		switch (admission.reason) {
			case 'wallet_guard': {
				if (!walletGuard) {
					return yield* Effect.fail(
						new Error('Execute was refused by a wallet guard it did not send.'),
					)
				}
				return yield* Effect.fail(walletGuard.refuse(admission))
			}
			case 'rate':
				return yield* Effect.fail(
					new ExecuteRateLimitedError({
						limitPerMinute,
						retryAfterMs: admission.retryAfterMs,
					}),
				)
			case 'repeat':
				return yield* Effect.fail(
					new ExecuteLoopDetectedError({
						repeats: admission.repeats,
						retryAfterMs: admission.retryAfterMs,
					}),
				)
			default: {
				const exhaustive: never = admission
				return yield* Effect.fail(
					new Error(`Unknown execute admission: ${String(exhaustive)}`),
				)
			}
		}
	},
)

/**
 * Capped claim for the top-level hosted execute worker: one
 * `execute_unique_workers_per_day` unit per new worker per UTC day, and the
 * matching `dynamic_worker_day` usage event. Reports the counts after every
 * claim (repeats included) through `onUsage`, and mails the 80% / 100%
 * warning from the claim that crosses it.
 */
export function createExecuteWorkerDayClaim(input: {
	env: Env
	ownerId: OwnerId
	email: string | null | undefined
	orgBudget?: OrgBudgetGateContext
	onUsage?: (claimed: ClaimedExecuteUsage) => void
	waitUntil?: (promise: Promise<unknown>) => void
}): ClaimWorkerDay {
	return Effect.fnUntraced(function* (workerId, attribution) {
		const now = yield* DateTime.nowAsDate
		const usage = yield* legacy('consumeExecuteUniqueWorkerDay', () =>
			consumeExecuteUniqueWorkerDay({
				db: input.env.APP_DB,
				env: input.env,
				userId: input.ownerId,
				email: input.email,
				workerId,
				now,
				orgBudget: input.orgBudget,
			}),
		)
		input.onUsage?.({ usage, claimedAt: now })
		if (usage.created) {
			yield* legacy('recordUsage.executeWorkerDay', () =>
				recordUsage(input.env, {
					userId: input.ownerId,
					eventType: 'dynamic_worker_day',
					entityId: workerId,
					outcome: 'success',
					timestamp: now.toISOString(),
					surface: 'execute',
					...attribution,
				}),
			)
			const crossing = executeDailyWarningCrossing(usage)
			if (crossing) {
				const send = legacy('sendEntitlementWarningNow', () =>
					sendEntitlementWarningNow({
						env: input.env,
						ownerId: input.ownerId,
						kind: crossing,
						warning: {
							resource: executeUsageResource,
							label: entitlementResourceLabels[executeUsageResource],
							current: usage.used,
							limit: usage.limit,
							percentOfLimit: usage.used / usage.limit,
						},
						now,
					}),
				).pipe(
					Effect.catch((error) =>
						Effect.sync(() => {
							console.warn('execute-entitlement-warning-send-failed', error)
						}),
					),
				)
				if (input.waitUntil) input.waitUntil(runEdge(send))
				else yield* Effect.forkDetach(send, { startImmediately: true })
			}
		}
		return { created: usage.created }
	})
}

const executeUsageResource = 'execute_unique_workers_per_day' as const

/**
 * The claim that lands exactly on 80% or 100% of the daily limit is the
 * crossing: the counter only moves one unit per new worker, so each window
 * crosses each threshold on exactly one call.
 */
export function executeDailyWarningCrossing(
	usage: Pick<ExecuteUniqueWorkerUsage, 'used' | 'limit'>,
): UserEntitlementWarningKind | null {
	if (usage.limit <= 0) return null
	if (usage.used === usage.limit) return 'reached'
	if (
		usage.used === Math.ceil(usage.limit * userEntitlementApproachingThreshold)
	) {
		return 'approaching'
	}
	return null
}

export type ClaimedExecuteUsage = {
	usage: ExecuteUniqueWorkerDayUsage
	claimedAt: Date
}

/**
 * The claim's counts while they still describe the current window. A run
 * that crosses UTC midnight (or a Monday) would pair yesterday's counts with
 * tomorrow's reset, so the caller re-reads instead.
 */
export function claimedUsageForNow(
	claimed: ClaimedExecuteUsage | null,
	now: Date,
): ExecuteUniqueWorkerUsage | null {
	if (!claimed) return null
	return utcDayKey(claimed.claimedAt) === utcDayKey(now) ? claimed.usage : null
}

export type ExecuteUsageWindow = {
	used: number
	limit: number
	remaining: number
	resetsAt: string
}

export type ExecuteUsageReport = {
	unit: string
	day: ExecuteUsageWindow
	week?: ExecuteUsageWindow
}

/** Remaining hosted execute allowance for every execute response. */
export function buildExecuteUsageReport(
	usage: ExecuteUniqueWorkerUsage,
	now: Date,
): ExecuteUsageReport {
	const window = (used: number, limit: number, resetsAt: Date) => ({
		used,
		limit,
		remaining: Math.max(0, limit - used),
		resetsAt: resetsAt.toISOString(),
	})
	return {
		unit: entitlementResourceLabels[executeUsageResource].replace(
			/ per day$/,
			'',
		),
		day: window(usage.used, usage.limit, nextUtcDayStart(now)),
		...(usage.weekLimit !== null
			? {
					week: window(
						usage.weekUsed ?? 0,
						usage.weekLimit,
						nextUtcWeekStart(now),
					),
				}
			: {}),
	}
}
