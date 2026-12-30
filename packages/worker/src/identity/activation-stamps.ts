/**
 * Write-once activation timestamps on `users` for the post-auth factory funnel.
 * Prefer these first-seen columns over reconstructing from usage/MCP warehouses.
 * Never throws: activation metering must not break MCP, execute, or package paths.
 */

import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	isoTimestampDayKey,
	utcSqliteTimestamp,
} from '@kody-internal/shared/date-keys.ts'
import type { OnboardingFunnelStage } from '#universal/onboarding-funnel-point.ts'
import type { OnboardingFunnelEnv } from './onboarding-funnel-event.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'

function nowIso(at?: string) {
	return at ?? new Date().toISOString()
}

/** The `users` columns that decide whether an MCP connection stamp writes. */
export type McpConnectionStamps = {
	firstMcpConnectedAt: string | null
	mcpClientName: string | null
	lastActiveAt: string | null
}

function storedMcpClientName(clientName: string | null | undefined) {
	return clientName?.trim().slice(0, 200) || null
}

/** UTC day of a stored timestamp, or null when it is missing or malformed. */
function storedUtcDay(timestamp: string | null) {
	if (!timestamp) return null
	if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?Z?$/.test(timestamp)) {
		return null
	}
	const day = isoTimestampDayKey(timestamp)
	return Number.isNaN(Date.parse(day)) ? null : day
}

/**
 * Whether the UPDATE in {@link stampFirstMcpConnected} may match a user row
 * that was just read. Keep it in step with that WHERE clause. False means the
 * stamp would write nothing; an unreadable last-active value answers true and
 * leaves the decision to the SQL.
 */
export function mcpConnectionStampMayWrite(
	stamps: McpConnectionStamps,
	input: { clientName?: string | null; at?: string },
): boolean {
	if (stamps.firstMcpConnectedAt === null) return true
	if (stamps.mcpClientName === null && storedMcpClientName(input.clientName)) {
		return true
	}
	const lastActiveDay = storedUtcDay(stamps.lastActiveAt)
	return (
		lastActiveDay === null ||
		lastActiveDay < isoTimestampDayKey(nowIso(input.at))
	)
}

/**
 * Stamp first successful MCP/agent connection and optional client name.
 * Also refreshes last_active_at when the calendar day advances.
 * Returns true only when this call successfully wrote the first transition
 * (`first_mcp_connected_at` NULL -> non-null). Never throws.
 */
export async function stampFirstMcpConnected(
	db: D1Database,
	input: {
		stableUserId: string
		clientName?: string | null
		at?: string
	},
): Promise<boolean> {
	try {
		const at = nowIso(input.at)
		const clientName = storedMcpClientName(input.clientName)
		const results = await runOnD1Primary(() =>
			db.batch([
				db
					.prepare(
						`SELECT first_mcp_connected_at
						FROM users
						WHERE stable_user_id = ?1${andLiveDeletedAtSql()}
						LIMIT 1`,
					)
					.bind(input.stableUserId),
				db
					.prepare(
						`UPDATE users
						SET first_mcp_connected_at = COALESCE(first_mcp_connected_at, ?1),
							mcp_client_name = CASE
								WHEN mcp_client_name IS NULL AND ?2 IS NOT NULL THEN ?2
								ELSE mcp_client_name
							END,
							last_active_at = CASE
								WHEN last_active_at IS NULL THEN ?1
								WHEN date(last_active_at) < date(?1) THEN ?1
								ELSE last_active_at
							END,
							updated_at = CASE
								WHEN first_mcp_connected_at IS NULL
									OR (mcp_client_name IS NULL AND ?2 IS NOT NULL)
									OR last_active_at IS NULL
									OR date(last_active_at) < date(?1)
								THEN ?3
								ELSE updated_at
							END
						WHERE stable_user_id = ?4
							AND (
								first_mcp_connected_at IS NULL
								OR (mcp_client_name IS NULL AND ?2 IS NOT NULL)
								OR last_active_at IS NULL
								OR date(last_active_at) < date(?1)
							)${andLiveDeletedAtSql()}`,
					)
					.bind(at, clientName, utcSqliteTimestamp(), input.stableUserId),
			]),
		)
		type BatchStatementResult<Row = unknown> = {
			success?: boolean
			results?: Array<Row>
			meta?: { changes?: number }
		}
		const beforeResult = results[0] as
			| BatchStatementResult<{ first_mcp_connected_at: string | null }>
			| undefined
		const updateResult = results[1] as BatchStatementResult | undefined
		if (
			!beforeResult ||
			!updateResult ||
			beforeResult.success === false ||
			updateResult.success === false
		) {
			return false
		}
		const beforeRow = beforeResult.results?.[0]
		if (!beforeRow || beforeRow.first_mcp_connected_at !== null) {
			return false
		}
		return (updateResult.meta?.changes ?? 0) > 0
	} catch (error) {
		reportHandledError('activation-stamp-mcp-failed', error)
		return false
	}
}

export async function userHasFirstExecute(
	db: D1Database,
	userId: string,
): Promise<boolean> {
	try {
		const row = await db
			.prepare(
				`SELECT first_execute_at
				 FROM users
				 WHERE stable_user_id = ?
				 ${andLiveDeletedAtSql()} LIMIT 1`,
			)
			.bind(userId)
			.first<{ first_execute_at: string | null }>()
		return Boolean(row?.first_execute_at)
	} catch (error) {
		reportHandledError('user-has-first-execute', error)
		return false
	}
}

export async function userHasFirstSearch(
	db: D1Database,
	userId: string,
): Promise<boolean> {
	try {
		const row = await db
			.prepare(
				`SELECT first_search_at
				 FROM users
				 WHERE stable_user_id = ?
				 ${andLiveDeletedAtSql()} LIMIT 1`,
			)
			.bind(userId)
			.first<{ first_search_at: string | null }>()
		return Boolean(row?.first_search_at)
	} catch (error) {
		reportHandledError('user-has-first-search', error)
		return false
	}
}

const activationClaimColumns = [
	'first_execute_at',
	'first_search_at',
	'first_saved_package_at',
	'first_secret_at',
	'first_integration_at',
	'first_job_at',
] as const

type ActivationClaimColumn = (typeof activationClaimColumns)[number]

const activationClaimStage: Record<
	ActivationClaimColumn,
	OnboardingFunnelStage
> = {
	first_execute_at: 'first_execute',
	first_search_at: 'first_search',
	first_saved_package_at: 'first_package',
	first_secret_at: 'first_secret',
	first_integration_at: 'first_integration',
	first_job_at: 'first_job',
}

function activationColumnLiteral(column: ActivationClaimColumn) {
	switch (column) {
		case 'first_execute_at':
			return 'first_execute_at'
		case 'first_search_at':
			return 'first_search_at'
		case 'first_saved_package_at':
			return 'first_saved_package_at'
		case 'first_secret_at':
			return 'first_secret_at'
		case 'first_integration_at':
			return 'first_integration_at'
		case 'first_job_at':
			return 'first_job_at'
		default: {
			const exhaustive: never = column
			throw new Error(`Unknown activation stamp: ${String(exhaustive)}`)
		}
	}
}

function activationClaimSql(column: ActivationClaimColumn) {
	const name = activationColumnLiteral(column)
	return `UPDATE users
		SET ${name} = ?1,
			last_active_at = CASE
				WHEN last_active_at IS NULL THEN ?1
				WHEN date(last_active_at) < date(?1) THEN ?1
				ELSE last_active_at
			END,
			updated_at = ?2
		WHERE stable_user_id = ?3
			AND ${name} IS NULL`
}

function recordClaimedFunnelStage(
	env: OnboardingFunnelEnv | null | undefined,
	stage: OnboardingFunnelStage,
	userId: string,
) {
	try {
		if (!env?.ONBOARDING_FUNNEL_EVENTS) return
		if (!/^[a-f0-9]{64}$/.test(userId)) return
		env.ONBOARDING_FUNNEL_EVENTS.writeDataPoint({
			indexes: [userId],
			blobs: [stage, '', '', ''],
			doubles: [1],
		})
	} catch (error) {
		console.warn('onboarding-funnel-event-failed', error)
	}
}

export type ActivationClaimStatus = 'claimed' | 'already-set' | 'failed'

type ActivationClaimInput = {
	column: ActivationClaimColumn
	stableUserId: string
	at?: string
	debugLabel: string
	telemetry?: OnboardingFunnelEnv | null
}

/**
 * Write-once claim. Returns true only when this call stored the timestamp.
 * Subsequent calls still refresh last_active_at. Never throws.
 */
async function claimActivationStamp(
	db: D1Database,
	input: ActivationClaimInput,
): Promise<boolean> {
	return (await claimActivationStampStatus(db, input)) === 'claimed'
}

async function claimActivationStampStatus(
	db: D1Database,
	input: ActivationClaimInput,
): Promise<ActivationClaimStatus> {
	try {
		const at = nowIso(input.at)
		const result = await db
			.prepare(activationClaimSql(input.column))
			.bind(at, utcSqliteTimestamp(), input.stableUserId)
			.run()
		const first = (result.meta?.changes ?? 0) > 0
		if (!first) {
			await touchLastActiveAt(db, {
				stableUserId: input.stableUserId,
				at,
			})
			return 'already-set'
		}
		recordClaimedFunnelStage(
			input.telemetry,
			activationClaimStage[input.column],
			input.stableUserId,
		)
		return 'claimed'
	} catch (error) {
		reportHandledError(input.debugLabel, error)
		return 'failed'
	}
}

export async function stampFirstExecute(
	db: D1Database,
	input: { stableUserId: string; at?: string },
	telemetry?: OnboardingFunnelEnv | null,
): Promise<boolean> {
	return claimActivationStamp(db, {
		column: 'first_execute_at',
		stableUserId: input.stableUserId,
		at: input.at,
		debugLabel: 'activation-stamp-execute-failed',
		telemetry,
	})
}

/** Search memoizes 'claimed' and 'already-set' per day and retries 'failed'. */
export async function stampFirstSearch(
	db: D1Database,
	input: { stableUserId: string; at?: string },
	telemetry?: OnboardingFunnelEnv | null,
): Promise<ActivationClaimStatus> {
	return claimActivationStampStatus(db, {
		column: 'first_search_at',
		stableUserId: input.stableUserId,
		at: input.at,
		debugLabel: 'activation-stamp-search-failed',
		telemetry,
	})
}

export async function stampFirstSavedPackage(
	db: D1Database,
	input: { stableUserId: string; at?: string },
	telemetry?: OnboardingFunnelEnv | null,
): Promise<boolean> {
	return claimActivationStamp(db, {
		column: 'first_saved_package_at',
		stableUserId: input.stableUserId,
		at: input.at,
		debugLabel: 'activation-stamp-saved-package-failed',
		telemetry,
	})
}

export async function stampFirstSecret(
	db: D1Database,
	input: { stableUserId: string; at?: string },
	telemetry?: OnboardingFunnelEnv | null,
): Promise<boolean> {
	return claimActivationStamp(db, {
		column: 'first_secret_at',
		stableUserId: input.stableUserId,
		at: input.at,
		debugLabel: 'activation-stamp-secret-failed',
		telemetry,
	})
}

export async function stampFirstIntegration(
	db: D1Database,
	input: { stableUserId: string; at?: string },
	telemetry?: OnboardingFunnelEnv | null,
): Promise<boolean> {
	return claimActivationStamp(db, {
		column: 'first_integration_at',
		stableUserId: input.stableUserId,
		at: input.at,
		debugLabel: 'activation-stamp-integration-failed',
		telemetry,
	})
}

export async function stampFirstJob(
	db: D1Database,
	input: { stableUserId: string; at?: string },
	telemetry?: OnboardingFunnelEnv | null,
): Promise<boolean> {
	return claimActivationStamp(db, {
		column: 'first_job_at',
		stableUserId: input.stableUserId,
		at: input.at,
		debugLabel: 'activation-stamp-job-failed',
		telemetry,
	})
}

/** Refresh last_active_at on login (and similar return signals). */
export async function touchLastActiveAt(
	db: D1Database,
	input: { stableUserId: string; at?: string },
): Promise<void> {
	try {
		const at = nowIso(input.at)
		await db
			.prepare(
				`UPDATE users
				SET last_active_at = ?1,
					updated_at = ?2
				WHERE stable_user_id = ?3
					AND (last_active_at IS NULL OR date(last_active_at) < date(?1))${andLiveDeletedAtSql()}`,
			)
			.bind(at, utcSqliteTimestamp(), input.stableUserId)
			.run()
	} catch (error) {
		reportHandledError('activation-touch-last-active-failed', error)
	}
}
