import * as Effect from 'effect/Effect'
import { toEffectError } from '@kody-internal/shared/effect/failure.ts'
import {
	durableObject,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { userMeterDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import {
	BudgetLimitError,
	budgetLimitErrorCode,
	coerceBudgetLimitError,
	type BudgetLimitErrorDetails,
} from './errors.ts'
import type {
	UserMeterBudgetCheckInput,
	UserMeterBudgetCheckResult,
	UserMeterBudgetSpendState,
	UserMeterRpc,
} from './user-meter-do.ts'

export type UserMeterEnv = {
	USER_METER?: DurableObjectNamespace
}

export function userMeterNamespace(
	env: UserMeterEnv,
): DurableObjectNamespace | null {
	return env.USER_METER ?? null
}

/**
 * Typed UserMeter RPC stub; throws when `USER_METER` is missing.
 * `userId` is the durable object name key (org id for team billing; for
 * personal orgs the org id equals the owner user id).
 */
export function userMeterRpc(input: {
	env: UserMeterEnv
	userId: OwnerId
}): UserMeterRpc {
	const namespace = userMeterNamespace(input.env)
	if (!namespace) {
		throw new Error('USER_METER Durable Object binding is not configured.')
	}
	return namespace.get(
		namespace.idFromName(userMeterDurableObjectName(input.userId)),
	) as unknown as UserMeterRpc
}

export type { UserMeterRpc }

type UserMeterBudgetCheckRpc = {
	checkBudgetAndRecord: (
		input: UserMeterBudgetCheckInput,
	) => Promise<UserMeterBudgetCheckResult>
	/** Throwing form on UserMeter code deployed before checkBudgetAndRecord. */
	assertWithinBudgetAndRecord: (
		input: UserMeterBudgetCheckInput,
	) => Promise<UserMeterBudgetSpendState>
}

/**
 * The only way to run the UserMeter budget check (lint rule
 * `kody-custom/user-meter-budget-check-via-helper`). Records the delta only
 * when allowed, and throws BudgetLimitError on denial. Fails closed: a
 * malformed or missing result refuses.
 */
export const checkUserMeterBudgetAndRecord = Effect.fn(
	'user-meter-client.checkUserMeterBudgetAndRecord',
)(function* (input: {
	env: UserMeterEnv
	userId: OwnerId
	check: UserMeterBudgetCheckInput
}): Effect.fn.Return<UserMeterBudgetSpendState, unknown> {
	const meter = yield* Effect.try({
		try: () => userMeterRpc(input) as unknown as UserMeterBudgetCheckRpc,
		catch: toEffectError,
	})
	const result = yield* durableObject(
		'user-meter-client.checkUserMeterBudgetAndRecord',
		() => meter.checkBudgetAndRecord(input.check),
	).pipe(
		Effect.catch((failure) => {
			const error = outboundCause(failure)
			const budgetError = coerceBudgetLimitError(error)
			if (budgetError)
				return Effect.fail(new BudgetLimitError(budgetError.details))
			if (!isMissingRpcMethodError(error)) return Effect.fail(failure)
			return legacyBudgetCheck(meter, input.check)
		}),
	)
	return yield* unwrapBudgetCheckResult(result)
})

const legacyBudgetCheck = Effect.fn('user-meter-client.legacyBudgetCheck')(
	function* (
		meter: UserMeterBudgetCheckRpc,
		check: UserMeterBudgetCheckInput,
	): Effect.fn.Return<unknown, unknown> {
		const state = yield* durableObject(
			'user-meter-client.legacyBudgetCheck',
			() => meter.assertWithinBudgetAndRecord(check),
		).pipe(
			Effect.mapError((failure) => {
				const budgetError = coerceBudgetLimitError(outboundCause(failure))
				return budgetError ? new BudgetLimitError(budgetError.details) : failure
			}),
		)
		return { outcome: 'allowed' as const, state }
	},
)

function isMissingRpcMethodError(error: unknown) {
	return (
		error instanceof Error &&
		/RPC receiver does not implement/.test(error.message)
	)
}

const unwrapBudgetCheckResult = Effect.fn(
	'user-meter-client.unwrapBudgetCheckResult',
)(function* (result: unknown) {
	if (isRecord(result)) {
		if (result.outcome === 'allowed' && isBudgetSpendState(result.state)) {
			return result.state
		}
		if (
			result.outcome === 'denied' &&
			isBudgetLimitErrorDetails(result.details)
		) {
			return yield* Effect.fail(new BudgetLimitError(result.details))
		}
	}
	return yield* Effect.fail(
		new Error('UserMeter budget check returned a malformed result; refusing.'),
	)
})

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value)
}

function isBudgetSpendState(
	value: unknown,
): value is UserMeterBudgetSpendState {
	return (
		isRecord(value) &&
		typeof value.month === 'string' &&
		isRecord(value.users) &&
		Object.values(value.users).every(isFiniteNumber) &&
		isFiniteNumber(value.automationMicroUsd)
	)
}

function isBudgetLimitErrorDetails(
	value: unknown,
): value is BudgetLimitErrorDetails {
	return (
		isRecord(value) &&
		value.code === budgetLimitErrorCode &&
		(value.kind === 'user' || value.kind === 'automation') &&
		typeof value.orgSlug === 'string' &&
		(value.actorUsername === undefined ||
			typeof value.actorUsername === 'string') &&
		isFiniteNumber(value.spentMicroUsd) &&
		isFiniteNumber(value.budgetMicroUsd)
	)
}
