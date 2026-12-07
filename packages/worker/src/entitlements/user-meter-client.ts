import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { userMeterDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import {
	BudgetLimitError,
	budgetLimitErrorCode,
	type BudgetLimitErrorDetails,
} from './errors.ts'
import type {
	UserMeter,
	UserMeterBudgetCheckInput,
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

/**
 * The only way to run the UserMeter budget check (lint rule
 * `kody-custom/user-meter-budget-check-via-helper`). Records the delta only
 * when allowed, and throws BudgetLimitError on denial. Fails closed: a
 * malformed or missing result refuses.
 */
export async function checkUserMeterBudgetAndRecord(input: {
	env: UserMeterEnv
	userId: OwnerId
	check: UserMeterBudgetCheckInput
}): Promise<UserMeterBudgetSpendState> {
	const meter = userMeterRpc(input) as UserMeterRpc &
		Pick<UserMeter, 'checkBudgetAndRecord'>
	const result = await meter.checkBudgetAndRecord(input.check)
	return unwrapBudgetCheckResult(result)
}

function unwrapBudgetCheckResult(result: unknown): UserMeterBudgetSpendState {
	if (isRecord(result)) {
		if (result.outcome === 'allowed' && isBudgetSpendState(result.state)) {
			return result.state
		}
		if (
			result.outcome === 'denied' &&
			isBudgetLimitErrorDetails(result.details)
		) {
			throw new BudgetLimitError(result.details)
		}
	}
	throw new Error(
		'UserMeter budget check returned a malformed result; refusing.',
	)
}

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
