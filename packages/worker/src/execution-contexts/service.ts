import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import * as Result from 'effect/Result'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	d1,
	outboundCause,
	durableObject,
} from '@kody-internal/shared/effect/outbound.ts'

import {
	base64UrlToBytes,
	utf8ToBase64Url,
} from '@kody-internal/shared/base64.ts'
import {
	listContextNotices,
	type ElevationDetail,
	type MisconfigDetail,
} from './notices.ts'
import { refreshContextNotices, refreshOpenShellNotice } from './box-notices.ts'
import {
	ensureNetworkCapability,
	listMachineCapabilityGrantOrgIds,
} from './machine-capabilities.ts'
import { experimentOffMessage } from '#universal/feature-flags/experiments.ts'
import { bumpAccessEpochStatement } from '#worker/authorization/access-compile.ts'
import {
	ecpMaxChainContexts,
	type EcpCancelReason,
	type EcpGrant,
} from '@kody-internal/shared/execution-context-protocol/index.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { orgAuditWriterFromCaller } from '#worker/orgs/org-audit.ts'
import { upsertGrant, softDeleteGrant } from '#worker/orgs/access-writes.ts'
import { chainCloudOrderError, selfShareError } from './chain-rules.ts'
import {
	ExecutionContextError,
	type ExecutionContextErrorCode,
} from './errors.ts'
import { isExecutionContextsEnabledFor } from './flag.ts'
import {
	ChainConflictError,
	canManageContext,
	canWriteContext,
	chainCounts,
	chainIsTooLong,
	getChain,
	getExecutionContext,
	getExecutionContexts,
	listLiveOrgExecutionContexts,
	listOrgExecutionContexts,
	listOrgExecutionContextsPage,
	type ExecutionContextListPosition,
	type StoredChain,
	loadContextAccess,
	loadContextsAccess,
	parseCapabilities,
	parseGrant,
	parsePublicKey,
	removeOptIn,
	resolveExecutionContextRef,
	sessionStub,
	setOptIn,
	unutilizedNamedMax,
	writeChain,
	type ChainEntry,
	type ContextAccess,
	type ExecutionContextRow,
	type UnusableReason,
	executionContextCommandPermission,
} from './store.ts'
import { optInTrustNotice, sharingTrustNotice } from './trust-copy.ts'
import type { ExecutionContextPause, RunHistoryRow } from './session-do.ts'
import { kodyCloudTarget } from './routing.ts'
import { latestCliVersion } from './latest-cli-version.ts'
import {
	buildAccessRoster,
	executionContextListDefaultLimit,
	executionContextListMaxLimit,
	isOlderCliVersion,
	type ExecutionContextShareGrant,
} from '#universal/execution-contexts.ts'
import { listOrgMembers } from '#worker/orgs/org-members-list.ts'
import { listTeamMembers } from '#worker/orgs/org-teams-list.ts'
import type { RunRecord } from '#worker/run-records/types.ts'

/** Shared logic behind the execution-context MCP capabilities and routes. */

export type ExecutionContextCaller = {
	env: Env
	callerContext: McpCallerContext
	request: RequestContext
	userId: string
	orgId: string
}

export const requireExecutionContextsCaller = Effect.fn(
	'service.requireExecutionContextsCaller',
)(function* (input: {
	env: Env
	callerContext: McpCallerContext
}): Effect.fn.Return<ExecutionContextCaller, unknown> {
	const request = input.callerContext.request
	if (!request?.actor) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 401,
				code: 'insufficient_scope',
				message: 'Execution contexts need a signed-in person.',
			}),
		)
	}
	if (
		!(yield* isExecutionContextsEnabledFor(
			input.env.APP_DB,
			request.actor.userId,
			request.org.id,
		))
	) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 403,
				code: 'feature_disabled',
				message: experimentOffMessage('execution-contexts'),
			}),
		)
	}
	return {
		env: input.env,
		callerContext: input.callerContext,
		request,
		userId: request.actor.userId,
		orgId: request.org.id,
	}
})

function notFound(): never {
	throw new ExecutionContextError({
		status: 404,
		code: 'not_found',
		message:
			'That execution context was not found in this org. It may have been revoked and removed, or it belongs to another org.',
	})
}

export const loadVisibleContext = Effect.fn('service.loadVisibleContext')(
	function* (caller: ExecutionContextCaller, ref: string) {
		const row = yield* resolveExecutionContextRef(
			caller.env.APP_DB,
			caller.orgId,
			ref,
		)
		if (!row) notFound()
		const access = yield* loadContextAccess(caller.env.APP_DB, row, caller)
		return { row, access }
	},
)

const handlesFor = Effect.fn('service.handlesFor')(function* (
	db: D1Database,
	ids: ReadonlyArray<string>,
) {
	const map = new Map<string, string | null>()
	const unique = [...new Set(ids)]
	if (unique.length === 0) return map
	const rows = yield* d1('service.handlesFor.all', () =>
		db
			.prepare(
				`SELECT stable_user_id, username FROM users WHERE stable_user_id IN (${unique.map(() => '?').join(', ')}) AND deleted_at IS NULL`,
			)
			.bind(...unique)
			.all<{ stable_user_id: string; username: string | null }>(),
	).pipe(Effect.mapError(outboundCause))
	for (const row of rows.results) map.set(row.stable_user_id, row.username)
	return map
})

const orgSlugsFor = Effect.fn('service.orgSlugsFor')(function* (
	db: D1Database,
	ids: ReadonlyArray<string>,
) {
	const map = new Map<string, string | null>()
	const unique = [...new Set(ids)]
	if (unique.length === 0) return map
	const rows = yield* d1('service.orgSlugsFor.all', () =>
		db
			.prepare(
				`SELECT id, slug FROM orgs WHERE id IN (${unique.map(() => '?').join(', ')}) AND deleted_at IS NULL`,
			)
			.bind(...unique)
			.all<{ id: string; slug: string | null }>(),
	).pipe(Effect.mapError(outboundCause))
	for (const row of rows.results) map.set(row.id, row.slug)
	return map
})

export function grantSummary(grant: EcpGrant) {
	return {
		fs: grant.fs.length,
		egress: { mode: grant.egress.mode },
		runtime:
			grant.runtime.mode === 'all'
				? ('all' as const)
				: grant.runtime.paths.length === 0
					? ('none' as const)
					: { mode: 'allowlist' as const, count: grant.runtime.paths.length },
		timeoutMs: grant.limits.timeoutMs,
		commands: grant.commands?.enabled === true,
	}
}

function myPermissions(access: ContextAccess) {
	const permissions: Array<string> = []
	if (access.granted || access.isOperator) permissions.push('read', 'execute')
	if (access.canRunCommands) permissions.push('command')
	if (canWriteContext(access)) permissions.push('write')
	if (canManageContext(access)) permissions.push('delete', 'manage_access')
	return permissions
}

const liveStatus = Effect.fn('service.liveStatus')(function* (
	env: Env,
	row: ExecutionContextRow,
) {
	if (row.revoked_at)
		return {
			status: 'revoked' as const,
			acceptingRuns: false,
			lastSeenAt: null,
		}
	{
		const attempt1 = yield* Effect.exit(
			Effect.gen(function* () {
				const status = yield* durableObject(
					'service.liveStatus.getStatus',
					() => sessionStub(env, row.id).getStatus(),
				).pipe(Effect.mapError(outboundCause))
				return {
					status: status.revoked
						? ('revoked' as const)
						: status.online
							? ('online' as const)
							: ('offline' as const),
					acceptingRuns: status.acceptingRuns,
					lastSeenAt: status.lastSeenAt ?? null,
				}
			}),
		)
		if (Exit.isFailure(attempt1)) {
			return {
				status: 'offline' as const,
				acceptingRuns: false,
				lastSeenAt: null,
			}
		}
		return attempt1.value
	}
})

export const formatContexts = Effect.fn('service.formatContexts')(function* (
	caller: ExecutionContextCaller,
	rows: ReadonlyArray<ExecutionContextRow>,
	options: {
		includeSharing?: boolean
		accessById?: ReadonlyMap<string, ContextAccess>
	} = {},
) {
	const db = caller.env.APP_DB
	const [handles, slugs, counts, chain, latestCli] = yield* Effect.all(
		[
			handlesFor(
				db,
				rows.map((row) => row.operator_user_id),
			),
			orgSlugsFor(
				db,
				rows.map((row) => row.org_id),
			),
			chainCounts(
				db,
				rows.map((row) => row.id),
			),
			getChain(db, caller),
			rows.some((row) => row.client_version)
				? latestCliVersion()
				: Effect.succeed(null),
		],
		{ concurrency: 'unbounded' },
	)
	const inChain = new Set(
		chain.entries.flatMap((entry) =>
			entry.kind === 'context' ? [entry.id] : [],
		),
	)
	const accessById =
		options.accessById ?? (yield* loadContextsAccess(db, rows, caller))
	return yield* Effect.forEach(
		rows,
		(row) =>
			Effect.gen(function* () {
				const access = accessById.get(row.id)!
				const grant = parseGrant(row)
				const live = yield* liveStatus(caller.env, row)
				const capabilities = parseCapabilities(row)
				const manage = canManageContext(access)
				return {
					id: row.id,
					name: row.name,
					ownerOrg: { id: row.org_id, slug: slugs.get(row.org_id) ?? null },
					operator: { handle: handles.get(row.operator_user_id) ?? null },
					registeredBy: { handle: handles.get(row.operator_user_id) ?? null },
					isOperator: access.isOperator,
					myPermissions: myPermissions(access),
					status: live.status,
					acceptingRuns: live.acceptingRuns,
					lastSeenAt: live.lastSeenAt ?? row.last_seen_at,
					revokedAt: row.revoked_at,
					paused: yield* pauseView(db, row),
					canPause:
						!row.revoked_at &&
						(access.isOperator || manage || isOrgAdmin(caller)),
					canResume: !row.revoked_at && (access.isOperator || manage),
					canControlDaemon: !row.revoked_at && (access.isOperator || manage),
					canReadDaemonLogs: !row.revoked_at && access.isOperator,
					client: {
						name: row.client_name,
						version: row.client_version,
						latestVersion: latestCli,
						outdated: Boolean(
							(row.client_name === 'kody-cli' ||
								row.client_name === '@kodycodes/cli') &&
							latestCli &&
							row.client_version &&
							isOlderCliVersion(row.client_version, latestCli),
						),
					},
					capabilities: {
						os: capabilities.os ?? null,
						service: capabilities.service ?? null,
						autoUpdate:
							capabilities.autoUpdate === 'on' ||
							capabilities.autoUpdate === 'off'
								? capabilities.autoUpdate
								: null,
						maxConcurrent:
							capabilities.maxConcurrent ?? grant.limits.maxConcurrent,
						features: capabilities.features ?? [],
					},
					grantSummary: grantSummary(grant),
					// Full host access for callers who may already change it.
					...(canWriteContext(access)
						? { hostAccess: { fs: grant.fs, egress: grant.egress } }
						: {}),
					optedIn: access.optedIn,
					canOptIn:
						!row.revoked_at &&
						access.attached &&
						access.granted &&
						!access.optedIn,
					canAddShares: manage,
					usable: access.usable,
					...(access.unusableReason
						? { unusableReason: access.unusableReason }
						: {}),
					chainUsage: {
						inMyChain: inChain.has(row.id),
						chainCount: counts.get(row.id) ?? 0,
					},
					login: {
						kind: row.login_kind ?? 'person',
						recorded: row.login_kind != null,
						profileId: row.login_profile_id ?? null,
						checkedAt: row.login_checked_at ?? null,
					},
					teamId: row.team_id ?? null,
					...(options.includeSharing
						? yield* noticesView(caller, row, manage || isOrgOwner(caller))
						: {}),
					...(options.includeSharing && (manage || isOrgOwner(caller))
						? { sharing: yield* loadSharing(caller, row) }
						: {}),
				}
			}),
		{ concurrency: 'unbounded' },
	)
})

export type ContextView = Effect.Success<
	ReturnType<typeof formatContexts>
>[number]

function isOrgOwner(caller: ExecutionContextCaller) {
	const role = caller.request.membership?.role
	return role === 'owner' || role === 'admin'
}

function encodeListCursor(row: Pick<ExecutionContextRow, 'name' | 'id'>) {
	return utf8ToBase64Url(JSON.stringify([row.name, row.id]))
}

function decodeListCursor(cursor: string): ExecutionContextListPosition {
	{
		const attempt2 = Result.try({
			try: () => {
				const value: unknown = JSON.parse(
					new TextDecoder().decode(base64UrlToBytes(cursor)),
				)
				if (
					Array.isArray(value) &&
					value.length === 2 &&
					typeof value[0] === 'string' &&
					typeof value[1] === 'string'
				) {
					return {
						kind: 'return' as const,
						value: { name: value[0], id: value[1] },
					}
				}
			},
			catch: (error) => error,
		})
		if (Result.isFailure(attempt2)) {
			// Invalid cursor encoding and invalid JSON share the same refusal.
		} else {
			if (attempt2.success?.kind === 'return') {
				return attempt2.success.value
			}
		}
	}
	throw new ExecutionContextError({
		status: 400,
		code: 'invalid_request',
		message:
			'cursor is not valid. Pass nextCursor from a previous executionContextList response.',
	})
}

function canSeeContext(access: ContextAccess, caller: ExecutionContextCaller) {
	return (
		isOrgOwner(caller) ||
		access.isOperator ||
		access.granted ||
		myPermissions(access).length > 0
	)
}

/**
 * Summarize live contexts outside the caller's chain that they can use or
 * opt in to. This reads access, not session status, and names individual
 * contexts only when the total is at most {@link unutilizedNamedMax}.
 */
export const unutilizedSummary = Effect.fn('service.unutilizedSummary')(
	function* (
		caller: ExecutionContextCaller,
		chain?: StoredChain,
	): Effect.fn.Return<
		| {
				count: number
				contexts?: Array<{
					id: string
					name: string
					operator: string | null
					needsOptIn: boolean
				}>
				note: string
		  }
		| undefined,
		unknown
	> {
		const db = caller.env.APP_DB
		const [rows, stored] = yield* Effect.all(
			[
				listLiveOrgExecutionContexts(db, caller.orgId),
				chain ? Effect.succeed(chain) : getChain(db, caller),
			],
			{ concurrency: 'unbounded' },
		)
		const inChain = new Set(
			stored.entries.flatMap((entry) =>
				entry.kind === 'context' ? [entry.id] : [],
			),
		)
		const candidates = rows.filter((row) => !inChain.has(row.id))
		const accessById = yield* loadContextsAccess(db, candidates, caller)
		const unused = candidates.flatMap((row) => {
			const access = accessById.get(row.id)!
			const canOptIn = access.attached && access.granted && !access.optedIn
			return access.usable || canOptIn ? [{ row, access }] : []
		})
		if (unused.length === 0) return undefined
		if (unused.length > unutilizedNamedMax) {
			return {
				count: unused.length,
				note: `There are ${unused.length} unutilized execution context registrations.`,
			}
		}
		const handles = yield* handlesFor(
			db,
			unused.map(({ row }) => row.operator_user_id),
		)
		return {
			count: unused.length,
			contexts: unused.map(({ row, access }) => ({
				id: row.id,
				name: row.name,
				operator: handles.get(row.operator_user_id) ?? null,
				needsOptIn: !access.optedIn,
			})),
			note: `Not in your chain: ${unused
				.map(({ row, access }) =>
					access.optedIn ? row.name : `${row.name} (opt in first)`,
				)
				.join(
					', ',
				)}. Add one with executionChainSet or \`kody chain add <name>\`.`,
		}
	},
)

/**
 * One page of contexts visible to the caller, ordered by name then id. Pass
 * `nextCursor` back as `cursor` for the next page; it is null on the last.
 */
export const listContexts = Effect.fn('service.listContexts')(function* (
	caller: ExecutionContextCaller,
	input: { cursor?: string | null; limit?: number } = {},
) {
	const db = caller.env.APP_DB
	const limit = Math.min(
		executionContextListMaxLimit,
		Math.max(1, Math.floor(input.limit ?? executionContextListDefaultLimit)),
	)
	let after = input.cursor ? decodeListCursor(input.cursor) : null
	const visible: Array<ExecutionContextRow> = []
	const accessById = new Map<string, ContextAccess>()
	while (visible.length <= limit) {
		const batch = yield* listOrgExecutionContextsPage(db, {
			orgId: caller.orgId,
			after,
			limit: limit + 1,
		})
		const access = yield* loadContextsAccess(db, batch, caller)
		for (const row of batch) {
			const rowAccess = access.get(row.id)!
			if (!canSeeContext(rowAccess, caller)) continue
			visible.push(row)
			accessById.set(row.id, rowAccess)
		}
		if (batch.length <= limit) break
		after = batch.at(-1)!
	}
	const page = visible.slice(0, limit)
	const [contexts, unutilized] = yield* Effect.all(
		[formatContexts(caller, page, { accessById }), unutilizedSummary(caller)],
		{ concurrency: 'unbounded' },
	)
	return {
		contexts,
		unutilized,
		nextCursor: visible.length > limit ? encodeListCursor(page.at(-1)!) : null,
	}
})

export const getContextDetail = Effect.fn('service.getContextDetail')(
	function* (caller: ExecutionContextCaller, ref: string) {
		const { row, access } = yield* loadVisibleContext(caller, ref)
		if (!access.isOperator && !access.granted && !isOrgOwner(caller)) notFound()
		const [[view], unutilized] = yield* Effect.all(
			[
				formatContexts(caller, [row], { includeSharing: true }),
				unutilizedSummary(caller),
			],
			{ concurrency: 'unbounded' },
		)
		return { context: view!, unutilized }
	},
)

export const recordContextAudit = Effect.fn('service.recordContextAudit')(
	function* (
		caller: ExecutionContextCaller,
		ecid: string,
		event: string,
		detail?: Record<string, unknown>,
	) {
		{
			const attempt3 = yield* Effect.exit(
				Effect.gen(function* () {
					yield* durableObject('service.recordContextAudit.recordAudit', () =>
						sessionStub(caller.env, ecid).recordAudit({
							event,
							actor: {
								userId: caller.userId,
								handle: caller.request.actor?.username ?? null,
							},
							orgId: caller.orgId,
							...(detail ? { detail } : {}),
						}),
					).pipe(Effect.mapError(outboundCause))
				}),
			)
			if (Exit.isFailure(attempt3)) {
				// Best effort: audit rows are informational and never block a change.
			}
		}
	},
)

// ---------- chain ----------

function chainUpdatedBy(caller: ExecutionContextCaller) {
	const kind = caller.request.credential.kind
	if (kind === 'session') {
		return {
			kind: 'user' as const,
			label: caller.request.actor?.username ?? null,
		}
	}
	return {
		kind: 'agent' as const,
		label: kind,
	}
}

export const chainView = Effect.fn('service.chainView')(function* (
	caller: ExecutionContextCaller,
) {
	const db = caller.env.APP_DB
	const chain = yield* getChain(db, caller)
	const contextIds = chain.entries.flatMap((entry) =>
		entry.kind === 'context' ? [entry.id] : [],
	)
	const rowsById = yield* getExecutionContexts(db, contextIds)
	const accessById = yield* loadContextsAccess(
		db,
		[...rowsById.values()],
		caller,
	)
	const entries = chain.entries.map((entry) => {
		if (entry.kind === 'cloud') return entry
		const row = rowsById.get(entry.id)
		if (!row) {
			return {
				kind: 'context' as const,
				id: entry.id,
				name: null,
				usable: false,
				unusableReason: 'revoked' as UnusableReason,
			}
		}
		const access = accessById.get(row.id)!
		return {
			kind: 'context' as const,
			id: entry.id,
			// Lost access hides a rename made after it.
			name: access.unusableReason === 'not_granted' ? null : row.name,
			usable: access.usable,
			...(access.unusableReason
				? { unusableReason: access.unusableReason }
				: {}),
		}
	})
	return {
		entries,
		strict: !chain.entries.some((entry) => entry.kind === 'cloud'),
		updatedAt: chain.updatedAt,
		updatedBy: chain.updatedBy,
		version: chain.version,
	}
})

export const chainResponse = Effect.fn('service.chainResponse')(function* (
	caller: ExecutionContextCaller,
) {
	const [chain, unutilized] = yield* Effect.all(
		[chainView(caller), unutilizedSummary(caller)],
		{ concurrency: 'unbounded' },
	)
	const { version: _version, ...rest } = chain
	return { chain: rest, unutilized }
})

export const setChain = Effect.fn('service.setChain')(function* (
	caller: ExecutionContextCaller,
	input: {
		entries: ReadonlyArray<ChainEntry>
		ifMatch: string | null | undefined
	},
) {
	const db = caller.env.APP_DB
	const current = yield* chainView(caller)
	const { version, ...currentBody } = current
	if ((input.ifMatch ?? null) !== (current.updatedAt ?? null)) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 409,
				code: 'chain_changed',
				message:
					'Your chain changed since you read it. Re-read it and apply the change again.',
				details: { current: currentBody },
			}),
		)
	}
	const orderError = chainCloudOrderError(input.entries)
	if (orderError) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 400,
				code: 'invalid_request',
				message: orderError.message,
				details: { cloudIndex: orderError.cloudIndex },
			}),
		)
	}
	if (chainIsTooLong(input.entries)) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 422,
				code: 'chain_too_long',
				message: `A chain holds at most ${ecpMaxChainContexts} contexts plus Kody cloud. Remove one with \`kody chain remove <name>\` or executionChainSet, then add the new one.`,
				details: { max: ecpMaxChainContexts },
			}),
		)
	}
	const seen = new Set<string>()
	const normalized: Array<ChainEntry> = []
	const stored = new Set(
		current.entries.flatMap((entry) =>
			entry.kind === 'context' ? [entry.id] : [],
		),
	)
	const resolved: Array<{
		entry: ChainEntry
		row: ExecutionContextRow | null
	}> = []
	for (const entry of input.entries) {
		const key = entry.kind === 'cloud' ? 'cloud' : entry.id
		if (seen.has(key)) {
			return yield* Effect.fail(
				new ExecutionContextError({
					status: 422,
					code: 'context_not_usable',
					message: `${key} appears twice in the chain.`,
					details: { contextId: key, reason: 'duplicate' },
				}),
			)
		}
		seen.add(key)
		if (entry.kind === 'context') {
			resolved.push({
				entry,
				row: yield* resolveExecutionContextRef(db, caller.orgId, entry.id),
			})
		} else {
			resolved.push({ entry, row: null })
		}
	}
	const accessById = yield* loadContextsAccess(
		db,
		resolved.flatMap(({ row }) => (row ? [row] : [])),
		caller,
	)
	for (const { entry, row } of resolved) {
		if (entry.kind !== 'context') {
			normalized.push(entry)
			continue
		}
		const access = row ? (accessById.get(row.id) ?? null) : null
		// Already-stored entries may stay even if they became unusable (r4).
		if (!row || (!access?.usable && !stored.has(row.id))) {
			return yield* Effect.fail(
				new ExecutionContextError({
					status: 422,
					code: 'context_not_usable',
					message: `${entry.id} is not usable by you in this org (${access?.unusableReason ?? 'not_attached'}).`,
					details: {
						contextId: entry.id,
						reason: access?.unusableReason ?? 'not_attached',
					},
				}),
			)
		}
		normalized.push({ kind: 'context', id: row.id })
	}
	{
		const attempt4 = yield* Effect.exit(
			Effect.gen(function* () {
				yield* Effect.gen(function* () {
					const argument5 = {
						orgId: caller.orgId,
						userId: caller.userId,
						entries: normalized,
						expectedVersion: version,
						updatedBy: chainUpdatedBy(caller),
						now: new Date(yield* Clock.currentTimeMillis).toISOString(),
					}
					return yield* writeChain(db, argument5)
				})
			}),
		)
		if (Exit.isFailure(attempt4)) {
			const error = Cause.squash(attempt4.cause)

			if (error instanceof ChainConflictError) {
				const latest = yield* chainView(caller)
				const { version: _v, ...latestBody } = latest
				return yield* Effect.fail(
					new ExecutionContextError({
						status: 409,
						code: 'chain_changed',
						message:
							'Your chain changed while you were editing. Re-read it and apply the change again.',
						details: { current: latestBody },
					}),
				)
			}
			return yield* Effect.fail(error)
		}
	}
	return yield* chainResponse(caller)
})

const removeFromChain = Effect.fn('service.removeFromChain')(function* (
	caller: ExecutionContextCaller,
	ecid: string,
) {
	const chain = yield* chainView(caller)
	if (
		!chain.entries.some(
			(entry) => entry.kind === 'context' && entry.id === ecid,
		)
	) {
		return false
	}
	yield* Effect.gen(function* () {
		const argument6 = {
			orgId: caller.orgId,
			userId: caller.userId,
			entries: chain.entries
				.filter((entry) => !(entry.kind === 'context' && entry.id === ecid))
				.map((entry) =>
					entry.kind === 'cloud'
						? entry
						: { kind: 'context' as const, id: entry.id },
				),
			expectedVersion: chain.version,
			updatedBy: chainUpdatedBy(caller),
			now: new Date(yield* Clock.currentTimeMillis).toISOString(),
		}
		return yield* writeChain(caller.env.APP_DB, argument6)
	})
	return true
})

// ---------- opt-in ----------

export const optIn = Effect.fn('service.optIn')(function* (
	caller: ExecutionContextCaller,
	ref: string,
) {
	const { row, access } = yield* loadVisibleContext(caller, ref)
	if (row.revoked_at) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 409,
				code: 'context_revoked',
				message: `${row.name} was revoked.`,
			}),
		)
	}
	if (!access.attached || !access.granted) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 403,
				code: 'not_granted',
				message:
					'This context is not shared with you, so you cannot opt into it.',
			}),
		)
	}
	if (!access.isOperator) {
		yield* Effect.gen(function* () {
			const argument7 = {
				contextId: row.id,
				userId: caller.userId,
				orgId: caller.orgId,
				now: new Date(yield* Clock.currentTimeMillis).toISOString(),
			}
			return yield* setOptIn(caller.env.APP_DB, argument7)
		})
		yield* recordContextAudit(caller, row.id, 'opt_in')
	}
	yield* refreshContextNotices(caller.env.APP_DB, row, caller.orgId, {
		userIds: [caller.userId],
	})
	const [handles, unutilized] = yield* Effect.all(
		[
			handlesFor(caller.env.APP_DB, [row.operator_user_id]),
			unutilizedSummary(caller),
		],
		{ concurrency: 'unbounded' },
	)
	return {
		optedIn: true,
		usable: true,
		notice: optInTrustNotice({
			name: row.name,
			operatorHandle: handles.get(row.operator_user_id) ?? null,
			localNetwork: parseGrant(row).egress.mode === 'public-and-lan',
		}),
		unutilized,
	}
})

export const optOut = Effect.fn('service.optOut')(function* (
	caller: ExecutionContextCaller,
	ref: string,
) {
	const { row } = yield* loadVisibleContext(caller, ref)
	yield* removeOptIn(caller.env.APP_DB, {
		contextId: row.id,
		userId: caller.userId,
		orgId: caller.orgId,
	})
	const chainChanged = yield* removeFromChain(caller, row.id)
	yield* endLeasesFor(caller.env, [row.id], {
		userIds: [caller.userId],
		orgId: caller.orgId,
		reason: 'access_lost',
	})
	yield* recordContextAudit(caller, row.id, 'opt_out')
	const response = yield* chainResponse(caller)
	return { optedIn: false, chainChanged, ...response }
})

// ---------- management ----------

export const updateContext = Effect.fn('service.updateContext')(function* (
	caller: ExecutionContextCaller,
	ref: string,
	input: { name?: string; grant?: Partial<EcpGrant>; teamId?: string | null },
) {
	const { row, access } = yield* loadVisibleContext(caller, ref)
	if (!canWriteContext(access)) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 403,
				code: 'not_granted',
				message: 'Changing this context needs Contribute or Manage on it.',
			}),
		)
	}
	if (row.revoked_at) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 409,
				code: 'context_revoked',
				message: `${row.name} was revoked.`,
			}),
		)
	}
	if (input.grant?.commands?.enabled === true) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 403,
				code: 'commands_opt_in_local',
				message: `Host commands can only be turned on from the machine itself: run \`kody context commands on --context ${row.name}\` there, or use the Kody desktop app. Turning them off works from anywhere.`,
			}),
		)
	}
	const db = caller.env.APP_DB
	if (input.teamId !== undefined) {
		if (!canManageContext(access) && !isOrgOwner(caller)) {
			return yield* Effect.fail(
				new ExecutionContextError({
					status: 403,
					code: 'not_granted',
					message: 'Setting the team a context is for needs Manage on it.',
				}),
			)
		}
		yield* d1('service.updateContext.run', () =>
			db
				.prepare(`UPDATE execution_contexts SET team_id = ? WHERE id = ?`)
				.bind(input.teamId, row.id)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		yield* recordContextAudit(caller, row.id, 'grant_changed', {
			teamId: input.teamId,
		})
		const fresh = yield* getExecutionContext(db, row.id)
		if (fresh) yield* refreshContextNotices(db, fresh, caller.orgId)
		if (!input.name && !input.grant)
			return yield* getContextDetail(caller, row.id)
	}
	const commandsWereOn = parseGrant(row).commands?.enabled === true
	const grant = input.grant
		? mergeGrant(parseGrant(row), input.grant)
		: parseGrant(row)
	const name = input.name?.trim() ?? row.name
	const grantVersion = input.grant ? row.grant_version + 1 : row.grant_version
	{
		const attempt8 = yield* Effect.exit(
			Effect.gen(function* () {
				yield* d1('service.updateContext.run', () =>
					db
						.prepare(
							`UPDATE execution_contexts SET name = ?, grant_json = ?, grant_version = ? WHERE id = ?`,
						)
						.bind(name, JSON.stringify(grant), grantVersion, row.id)
						.run(),
				).pipe(Effect.mapError(outboundCause))
			}),
		)
		if (Exit.isFailure(attempt8)) {
			const error = Cause.squash(attempt8.cause)

			if (!String(error).includes('UNIQUE')) return yield* Effect.fail(error)
			return yield* Effect.fail(
				new ExecutionContextError({
					status: 409,
					code: 'invalid_request',
					message: `Another context in this org is already named ${name}. Pick another name.`,
				}),
			)
		}
	}
	if (input.grant) {
		if (grant.egress.mode === 'public-and-lan')
			yield* ensureNetworkCapability(db, row)
		yield* durableObject('service.updateContext.updateGrant', () =>
			sessionStub(caller.env, row.id).updateGrant({
				snapshot: {
					ecid: row.id,
					name,
					orgId: row.org_id,
					operatorUserId: row.operator_user_id,
					publicKeyJwk: parsePublicKey(row),
					grant,
					grantVersion,
				},
			}),
		).pipe(Effect.mapError(outboundCause))
		if (input.grant.commands) {
			yield* refreshOpenShellNotice(db, {
				...row,
				grant_json: JSON.stringify(grant),
			})
		}
	}
	yield* recordContextAudit(
		caller,
		row.id,
		input.grant?.commands && commandsWereOn
			? 'commands_disabled'
			: input.grant
				? 'grant_changed'
				: 'renamed',
		{
			...(input.name ? { name } : {}),
			...(input.grant ? { grantVersion } : {}),
		},
	)
	return yield* getContextDetail(caller, row.id)
})

/** Grant edits only narrow or reshape; the daemon intersects with local policy. */
export function mergeGrant(
	current: EcpGrant,
	patch: Partial<EcpGrant>,
): EcpGrant {
	return {
		...current,
		...patch,
		limits: { ...current.limits, ...patch.limits },
		payload: { ...current.payload, ...patch.payload },
		commands: patch.commands
			? {
					enabled: patch.commands.enabled,
					enabledAt: patch.commands.enabled
						? (patch.commands.enabledAt ?? current.commands?.enabledAt ?? null)
						: null,
				}
			: (current.commands ?? { enabled: false }),
	}
}

export const revokeContext = Effect.fn('service.revokeContext')(function* (
	caller: ExecutionContextCaller,
	ref: string,
) {
	const { row, access } = yield* loadVisibleContext(caller, ref)
	if (!canManageContext(access)) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 403,
				code: 'not_granted',
				message: 'Revoking this context needs Manage on it.',
			}),
		)
	}
	if (row.org_id !== caller.orgId && !access.isOperator) {
		// An attached org's manager detaches instead of revoking the machine.
		return yield* detachContext(caller, row.id, caller.orgId)
	}
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	yield* d1('service.revokeContext.run', () =>
		caller.env.APP_DB.prepare(
			`UPDATE execution_contexts SET revoked_at = ?, revoked_reason = ? WHERE id = ? AND revoked_at IS NULL`,
		)
			.bind(now, 'revoked_by_user', row.id)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	yield* recordContextAudit(caller, row.id, 'revoked')
	yield* durableObject('service.revokeContext.revoke', () =>
		sessionStub(caller.env, row.id).revoke({ reason: 'revoked_by_user' }),
	).pipe(Effect.mapError(outboundCause))
	return { revoked: true, id: row.id, revokedAt: now }
})

/**
 * A revoked context by id, or by name when exactly one revoked context in the
 * org has it (revoking releases the name, so name lookups skip revoked rows).
 */
const resolveDeletableContext = Effect.fn('service.resolveDeletableContext')(
	function* (caller: ExecutionContextCaller, ref: string) {
		const live = yield* resolveExecutionContextRef(
			caller.env.APP_DB,
			caller.orgId,
			ref,
		)
		if (live) return live
		const trimmed = ref.trim()
		const revoked = (yield* listOrgExecutionContexts(
			caller.env.APP_DB,
			caller.orgId,
		)).filter((row) => row.name === trimmed && row.revoked_at)
		if (revoked.length > 1) {
			return yield* Effect.fail(
				new ExecutionContextError({
					status: 409,
					code: 'invalid_request',
					message: `More than one revoked context is named ${trimmed}. Delete it by id (ec_...) instead.`,
				}),
			)
		}
		return revoked[0] ?? notFound()
	},
)

/** Drops a deleted context from every chain that still lists it. */
const removeFromChains = Effect.fn('service.removeFromChains')(function* (
	caller: ExecutionContextCaller,
	contextId: string,
) {
	const db = caller.env.APP_DB
	const holders = yield* d1('service.removeFromChains.all', () =>
		db
			.prepare(
				`SELECT DISTINCT org_id, user_id FROM execution_context_chain_entries WHERE context_id = ?`,
			)
			.bind(contextId)
			.all<{ org_id: string; user_id: string }>(),
	).pipe(Effect.mapError(outboundCause))
	for (const holder of holders.results) {
		const chainKey = { orgId: holder.org_id, userId: holder.user_id }
		for (let attempt = 0; ; attempt += 1) {
			const chain = yield* getChain(db, chainKey)
			const kept = chain.entries.filter(
				(entry) => entry.kind !== 'context' || entry.id !== contextId,
			)
			{
				const attempt9 = yield* Effect.exit(
					Effect.gen(function* () {
						yield* Effect.gen(function* () {
							const argument10 = {
								...chainKey,
								entries: kept.length > 0 ? kept : [{ kind: 'cloud' as const }],
								expectedVersion: chain.version,
								updatedBy: chainUpdatedBy(caller),
								now: new Date(yield* Clock.currentTimeMillis).toISOString(),
							}
							return yield* writeChain(db, argument10)
						})
						return { kind: 'break' as const }
					}),
				)
				if (Exit.isFailure(attempt9)) {
					const error = Cause.squash(attempt9.cause)

					if (!(error instanceof ChainConflictError) || attempt >= 2)
						return yield* Effect.fail(error)
				} else {
					if (attempt9.value?.kind === 'break') {
						break
					}
				}
			}
		}
	}
})

/**
 * Permanently deletes a revoked context: its row, shares, opt-ins, org
 * attachments and chain entries. Run records keep their own copy of the
 * context id and name, so run history still reads after the delete.
 */
export const deleteContext = Effect.fn('service.deleteContext')(function* (
	caller: ExecutionContextCaller,
	ref: string,
) {
	const row = yield* resolveDeletableContext(caller, ref)
	const db = caller.env.APP_DB
	const access = yield* loadContextAccess(db, row, caller)
	if (!canManageContext(access)) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 403,
				code: 'not_granted',
				message: 'Deleting this context needs Manage on it.',
			}),
		)
	}
	if (row.org_id !== caller.orgId) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 403,
				code: 'not_granted',
				message: `${row.name} belongs to another org. Delete it from the org that owns it, or detach it from this one.`,
			}),
		)
	}
	if (!row.revoked_at) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 409,
				code: 'context_not_revoked',
				message: `${row.name} is not revoked. Revoke it first (executionContextRevoke or \`kody context revoke <name>\`), then delete it.`,
			}),
		)
	}
	const attachedOrgs = yield* d1('service.deleteContext.all', () =>
		db
			.prepare(
				`SELECT org_id FROM execution_context_org_attachments WHERE context_id = ?`,
			)
			.bind(row.id)
			.all<{ org_id: string }>(),
	).pipe(Effect.mapError(outboundCause))
	const grantOrgs = yield* d1('service.deleteContext.all', () =>
		db
			.prepare(
				`SELECT DISTINCT org_id FROM grants WHERE resource_type = 'execution_context' AND resource_id = ? AND deleted_at IS NULL`,
			)
			.bind(row.id)
			.all<{ org_id: string }>(),
	).pipe(Effect.mapError(outboundCause))
	const capabilityGrantOrgs = yield* listMachineCapabilityGrantOrgIds(
		db,
		row.id,
	)
	yield* removeFromChains(caller, row.id)
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const epochOrgs = new Set([
		...capabilityGrantOrgs,
		...(row.all_members === 1 ? [row.org_id] : []),
		...attachedOrgs.results.map((entry) => entry.org_id),
		...grantOrgs.results.map((entry) => entry.org_id),
	])
	yield* d1('service.deleteContext.batch', () =>
		db.batch([
			db
				.prepare(
					`UPDATE grants SET deleted_at = ?, updated_at = ? WHERE resource_type = 'execution_context' AND resource_id = ? AND deleted_at IS NULL`,
				)
				.bind(now, now, row.id),
			db
				.prepare(
					`UPDATE grants SET deleted_at = ?, updated_at = ?
				 WHERE resource_type = 'machine_capability'
				   AND deleted_at IS NULL
				   AND resource_id IN (
					SELECT id FROM machine_capabilities WHERE context_id = ?
				   )`,
				)
				.bind(now, now, row.id),
			...[...epochOrgs].map((orgId) => bumpAccessEpochStatement(db, orgId)),
			db
				.prepare(`DELETE FROM machine_capabilities WHERE context_id = ?`)
				.bind(row.id),
			db
				.prepare(`DELETE FROM execution_context_opt_ins WHERE context_id = ?`)
				.bind(row.id),
			db
				.prepare(
					`DELETE FROM execution_context_org_attachments WHERE context_id = ?`,
				)
				.bind(row.id),
			db
				.prepare(
					`DELETE FROM execution_context_chain_entries WHERE context_id = ?`,
				)
				.bind(row.id),
			db
				.prepare(
					`DELETE FROM execution_contexts WHERE id = ? AND revoked_at IS NOT NULL`,
				)
				.bind(row.id),
		]),
	).pipe(Effect.mapError(outboundCause))
	yield* recordContextAudit(caller, row.id, 'deleted')
	return { deleted: true, id: row.id, name: row.name }
})

// ---------- sharing ----------

type ShareRow = {
	id: string
	subject_type: 'user' | 'team'
	subject_id: string
	preset: 'use' | 'contribute' | 'manage' | null
	username: string | null
	team_slug: string | null
	team_name: string | null
	is_member: number
	command: number
}

export const loadSharing = Effect.fn('service.loadSharing')(function* (
	caller: ExecutionContextCaller,
	row: ExecutionContextRow,
) {
	const db = caller.env.APP_DB
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const grants = yield* d1('service.loadSharing.all', () =>
		db
			.prepare(
				`SELECT g.id, g.subject_type, g.subject_id, g.preset, u.username,
				EXISTS (
				  SELECT 1 FROM grant_permissions gp
				  WHERE gp.grant_id = g.id AND gp.permission = '${executionContextCommandPermission}'
				) AS command,
				t.slug AS team_slug, t.name AS team_name,
				CASE WHEN m.user_id IS NULL THEN 0 ELSE 1 END AS is_member
			 FROM grants g
			 LEFT JOIN users u ON g.subject_type = 'user' AND u.stable_user_id = g.subject_id
			 LEFT JOIN teams t ON g.subject_type = 'team' AND t.id = g.subject_id
				AND t.org_id = g.org_id AND t.deleted_at IS NULL
			 LEFT JOIN org_memberships m ON g.subject_type = 'user' AND m.user_id = g.subject_id
				AND m.org_id = g.org_id AND m.deleted_at IS NULL
			 WHERE g.resource_type = 'execution_context' AND g.resource_id = ?
			   AND g.org_id = ? AND g.deleted_at IS NULL
			   AND (g.expires_at IS NULL OR g.expires_at > ?)
			   AND g.subject_type IN ('user', 'team')
			   AND (g.subject_type != 'team' OR t.id IS NOT NULL)
			 ORDER BY g.created_at`,
			)
			.bind(row.id, caller.orgId, now)
			.all<ShareRow>(),
	).pipe(Effect.mapError(outboundCause))
	const attachments = yield* d1('service.loadSharing.all', () =>
		db
			.prepare(
				`SELECT a.org_id, a.all_members, o.slug FROM execution_context_org_attachments a
			 LEFT JOIN orgs o ON o.id = a.org_id AND o.deleted_at IS NULL WHERE a.context_id = ?`,
			)
			.bind(row.id)
			.all<{ org_id: string; all_members: number; slug: string | null }>(),
	).pipe(Effect.mapError(outboundCause))
	const allMembers =
		row.org_id === caller.orgId
			? row.all_members === 1
			: attachments.results.some(
					(a) => a.org_id === caller.orgId && a.all_members === 1,
				)
	const grantViews: Array<ExecutionContextShareGrant> = []
	for (const grant of grants.results) {
		// Authorization treats a null preset as use; keep those grants visible.
		const preset = grant.preset ?? 'use'
		if (preset !== 'use' && preset !== 'contribute' && preset !== 'manage') {
			continue
		}
		const commands = Number(grant.command) === 1
		if (grant.subject_type === 'team') {
			if (!grant.team_slug) continue
			grantViews.push({
				grantId: grant.id,
				subject: {
					kind: 'team',
					slug: grant.team_slug,
					...(grant.team_name ? { name: grant.team_name } : {}),
				},
				preset,
				...(commands ? { commands: true } : {}),
			})
			continue
		}
		if (!grant.username) continue
		grantViews.push({
			grantId: grant.id,
			subject: {
				kind: 'user',
				handle: grant.username,
				...(grant.is_member === 0 ? { outside: true } : {}),
			},
			preset,
			...(commands ? { commands: true } : {}),
		})
	}
	const level = allMembers
		? 'org'
		: grantViews.some((g) => g.subject.kind === 'team')
			? 'team'
			: grantViews.length > 0
				? 'people'
				: 'only_me'
	const handles = yield* handlesFor(db, [row.operator_user_id])
	const operatorHandle = handles.get(row.operator_user_id) ?? 'unknown'
	const orgSlug = caller.request.org?.slug ?? caller.orgId
	const members = yield* legacy('service.loadSharing.listOrgMembers', () =>
		listOrgMembers(db, caller.orgId),
	)
	const teamIds = grants.results.flatMap((grant) =>
		grant.subject_type === 'team' && grant.team_slug ? [grant.subject_id] : [],
	)
	const teamCovered = new Set<string>()
	for (const teamId of teamIds) {
		for (const member of yield* legacy(
			'service.loadSharing.listTeamMembers',
			() => listTeamMembers(db, caller.orgId, teamId),
		)) {
			if (member.username) teamCovered.add(member.username)
		}
	}
	const accessRoster = buildAccessRoster({
		orgSlug,
		operatorHandle,
		sharing: { grants: grantViews, allMembers },
		members: members.flatMap((member) =>
			member.username ? [{ handle: member.username }] : [],
		),
		teamCoveredHandles: [...teamCovered],
	})
	return {
		level,
		allMembers,
		grants: grantViews,
		attachedOrgs: attachments.results.map((a) => ({
			id: a.org_id,
			slug: a.slug,
			allMembers: a.all_members === 1,
		})),
		accessRoster,
		notice: sharingTrustNotice({
			operatorHandle: handles.get(row.operator_user_id) ?? null,
			localNetwork: parseGrant(row).egress.mode === 'public-and-lan',
		}),
	}
})

const requireSharingReader = Effect.fn('service.requireSharingReader')(
	function* (caller: ExecutionContextCaller, ref: string) {
		const loaded = yield* loadVisibleContext(caller, ref)
		if (!canManageContext(loaded.access) && !isOrgOwner(caller)) {
			return yield* Effect.fail(
				new ExecutionContextError({
					status: 403,
					code: 'not_granted',
					message:
						'Only the operator, people with Manage, and org owners see sharing.',
				}),
			)
		}
		return loaded
	},
)

export const getSharing = Effect.fn('service.getSharing')(function* (
	caller: ExecutionContextCaller,
	ref: string,
) {
	const { row, access } = yield* requireSharingReader(caller, ref)
	return {
		id: row.id,
		canAddShares: canManageContext(access),
		sharing: yield* loadSharing(caller, row),
	}
})

export const setSharing = Effect.fn('service.setSharing')(function* (
	caller: ExecutionContextCaller,
	ref: string,
	input: {
		add?: Array<{
			subject: { type: 'user' | 'team'; id: string }
			preset: 'use' | 'contribute' | 'manage'
			/** Refused: host commands are for the operator only. */
			commands?: boolean
		}>
		allMembers?: boolean
	},
) {
	const { row, access } = yield* loadVisibleContext(caller, ref)
	// Decision 13b: only the operator or a Manage holder adds; owners revoke only.
	if (!canManageContext(access)) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 403,
				code: 'not_granted',
				message:
					'Only the operator or someone with Manage on this context can share it.',
			}),
		)
	}
	if ((input.add ?? []).some((share) => share.commands === true)) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 400,
				code: 'commands_operator_only',
				message:
					"Host commands run only for this context's operator, so a share cannot include them. Share without `commands`.",
			}),
		)
	}
	const selfShare = selfShareError(
		row.operator_user_id,
		(input.add ?? []).map((share) => share.subject),
	)
	if (selfShare) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 400,
				code: 'invalid_request',
				message: selfShare,
			}),
		)
	}
	const db = caller.env.APP_DB
	const audit = orgAuditWriterFromCaller(caller.env, caller.callerContext)
	for (const share of input.add ?? []) {
		yield* legacy('service.setSharing.upsertGrant', () =>
			upsertGrant({
				db,
				orgId: caller.orgId,
				resourceType: 'execution_context',
				resourceId: row.id,
				subject: share.subject,
				preset: share.preset,
				permissions: null,
				createdByUserId: caller.userId,
				audit,
			}),
		)
		yield* recordContextAudit(caller, row.id, 'share_added', {
			subject: share.subject,
			preset: share.preset,
		})
	}
	if (input.allMembers !== undefined) {
		const value = input.allMembers ? 1 : 0
		// Compiled access derives Use from all_members, so a change recompiles.
		yield* d1('service.setSharing.batch', () =>
			db.batch([
				row.org_id === caller.orgId
					? db
							.prepare(
								`UPDATE execution_contexts SET all_members = ? WHERE id = ? AND all_members != ?`,
							)
							.bind(value, row.id, value)
					: db
							.prepare(
								`UPDATE execution_context_org_attachments SET all_members = ? WHERE context_id = ? AND org_id = ? AND all_members != ?`,
							)
							.bind(value, row.id, caller.orgId, value),
				bumpAccessEpochStatement(db, caller.orgId, {
					onlyIfPreviousChanged: true,
				}),
			]),
		).pipe(Effect.mapError(outboundCause))
		yield* recordContextAudit(
			caller,
			row.id,
			input.allMembers ? 'all_members_on' : 'all_members_off',
		)
		if (!input.allMembers)
			yield* endLeasesWithoutAccess(caller.env, row, caller.orgId)
	}
	const fresh = (yield* getExecutionContext(db, row.id)) ?? row
	yield* refreshContextNotices(db, fresh, caller.orgId)
	return {
		id: row.id,
		canAddShares: true,
		sharing: yield* loadSharing(caller, fresh),
	}
})

export const removeShare = Effect.fn('service.removeShare')(function* (
	caller: ExecutionContextCaller,
	ref: string,
	grantId: string,
) {
	const { row } = yield* requireSharingReader(caller, ref)
	const db = caller.env.APP_DB
	const grant = yield* d1('service.removeShare.first', () =>
		db
			.prepare(
				`SELECT id FROM grants WHERE id = ? AND org_id = ? AND resource_type = 'execution_context' AND resource_id = ? AND deleted_at IS NULL`,
			)
			.bind(grantId, caller.orgId, row.id)
			.first(),
	).pipe(Effect.mapError(outboundCause))
	if (!grant) notFound()
	yield* legacy('service.removeShare.softDeleteGrant', () =>
		softDeleteGrant({
			db,
			orgId: caller.orgId,
			grantId,
			audit: orgAuditWriterFromCaller(caller.env, caller.callerContext),
		}),
	)
	yield* recordContextAudit(caller, row.id, 'share_removed', { grantId })
	yield* endLeasesWithoutAccess(caller.env, row, caller.orgId)
	return { id: row.id, sharing: yield* loadSharing(caller, row) }
})

export const attachContext = Effect.fn('service.attachContext')(function* (
	caller: ExecutionContextCaller,
	ref: string,
	targetOrgId: string,
) {
	const { row, access } = yield* loadVisibleContext(caller, ref)
	if (!access.isOperator) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 403,
				code: 'not_granted',
				message: 'Only the operator can attach a context to another org.',
			}),
		)
	}
	const membership = yield* d1('service.attachContext.first', () =>
		caller.env.APP_DB.prepare(
			`SELECT role FROM org_memberships WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
		)
			.bind(targetOrgId, caller.userId)
			.first(),
	).pipe(Effect.mapError(outboundCause))
	if (!membership) notFound()
	yield* d1('service.attachContext.run', () =>
		caller.env.APP_DB.prepare(
			`INSERT INTO execution_context_org_attachments (context_id, org_id, attached_by_user_id, all_members, created_at)
			 VALUES (?, ?, ?, 0, ?) ON CONFLICT DO NOTHING`,
		)
			.bind(
				row.id,
				targetOrgId,
				caller.userId,
				new Date(
					Clock.Clock.defaultValue().currentTimeMillisUnsafe(),
				).toISOString(),
			)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	yield* recordContextAudit(caller, row.id, 'attached', { orgId: targetOrgId })
	return { id: row.id, sharing: yield* loadSharing(caller, row) }
})

export const detachContext = Effect.fn('service.detachContext')(function* (
	caller: ExecutionContextCaller,
	ref: string,
	targetOrgId: string,
) {
	const { row, access } = yield* loadVisibleContext(caller, ref)
	const managerInTarget =
		targetOrgId === caller.orgId && canManageContext(access)
	if (!access.isOperator && !managerInTarget) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 403,
				code: 'not_granted',
				message: 'Only the operator or a manager in that org can detach it.',
			}),
		)
	}
	const db = caller.env.APP_DB
	yield* Effect.gen(function* () {
		const argument11 = [
			db
				.prepare(
					`DELETE FROM execution_context_org_attachments WHERE context_id = ? AND org_id = ?`,
				)
				.bind(row.id, targetOrgId),
			db
				.prepare(
					`UPDATE grants SET deleted_at = ?, updated_at = ? WHERE resource_type = 'execution_context' AND resource_id = ? AND org_id = ? AND deleted_at IS NULL`,
				)
				.bind(
					new Date(yield* Clock.currentTimeMillis).toISOString(),
					new Date(yield* Clock.currentTimeMillis).toISOString(),
					row.id,
					targetOrgId,
				),
			// Unconditional: an all_members attachment grants Use with no grant row.
			bumpAccessEpochStatement(db, targetOrgId),
			db
				.prepare(
					`DELETE FROM execution_context_opt_ins WHERE context_id = ? AND org_id = ?`,
				)
				.bind(row.id, targetOrgId),
		]
		return yield* d1('service.detachContext.batch', () =>
			db.batch(argument11),
		).pipe(Effect.mapError(outboundCause))
	})
	yield* endLeasesFor(caller.env, [row.id], {
		orgId: targetOrgId,
		reason: 'access_lost',
	})
	yield* recordContextAudit(caller, row.id, 'detached', { orgId: targetOrgId })
	return { id: row.id, detached: true, orgId: targetOrgId }
})

// ---------- history ----------

export const listRuns = Effect.fn('service.listRuns')(function* (
	caller: ExecutionContextCaller,
	ref: string,
	input: {
		cursor?: number
		limit?: number
		requester?: string
		outcome?: string
		since?: number
	},
) {
	const { row, access } = yield* loadVisibleContext(caller, ref)
	if (!access.granted && !access.isOperator && !isOrgOwner(caller)) notFound()
	const manager = canManageContext(access) || isOrgOwner(caller)
	const page = yield* durableObject('service.listRuns.listHistory', () =>
		sessionStub(caller.env, row.id).listHistory({
			orgId: caller.orgId,
			...(manager ? {} : { viewerUserId: caller.userId }),
			...(manager && input.requester ? { requester: input.requester } : {}),
			...(input.outcome ? { outcome: input.outcome } : {}),
			...(input.since ? { since: input.since } : {}),
			...(input.cursor ? { cursor: input.cursor } : {}),
			...(input.limit ? { limit: input.limit } : {}),
		}),
	).pipe(Effect.mapError(outboundCause))
	return {
		id: row.id,
		scope: manager ? ('all' as const) : ('own' as const),
		runs: page.rows.map((run) => ({
			...run,
			ranOn:
				run.fallback.ranOn === row.id
					? {
							kind: 'context' as const,
							id: row.id,
							name: row.name,
							yours: row.operator_user_id === caller.userId,
						}
					: run.fallback.ranOn === 'cloud'
						? kodyCloudTarget
						: null,
		})),
		nextCursor: page.nextCursor,
	}
})

/**
 * Cancels one run on a context (`cancelReason: user_cancelled`). Managers
 * cancel anyone's run in this org; everyone else only their own. A run that
 * already ended is reported, not an error, so retries are safe.
 */
export const cancelContextRun = Effect.fn('service.cancelContextRun')(
	function* (caller: ExecutionContextCaller, ref: string, runId: string) {
		const { row, access } = yield* loadVisibleContext(caller, ref)
		if (!access.granted && !access.isOperator && !isOrgOwner(caller)) notFound()
		const manager = canManageContext(access) || isOrgOwner(caller)
		const result = yield* durableObject(
			'service.cancelContextRun.cancelRunFor',
			() =>
				sessionStub(caller.env, row.id).cancelRunFor({
					runId,
					orgId: caller.orgId,
					...(manager ? {} : { requesterUserId: caller.userId }),
				}),
		).pipe(Effect.mapError(outboundCause))
		if (result.status === 'not_found') {
			return yield* Effect.fail(
				new ExecutionContextError({
					status: 404,
					code: 'not_found',
					message: manager
						? `No run ${runId} is in this context's history or queue.`
						: `None of your runs on this context has id ${runId}. You can cancel only your own runs unless you manage the context.`,
				}),
			)
		}
		if (result.status === 'starting') {
			return yield* Effect.fail(
				new ExecutionContextError({
					status: 409,
					code: 'invalid_request',
					message:
						'The run is still being handed to the machine. Try again in a few seconds.',
				}),
			)
		}
		if (result.status === 'finished') {
			const state = result.state || 'finished'
			return {
				cancelled: false,
				id: row.id,
				runId,
				state,
				message: `The run already ended (${state}).`,
			}
		}
		const queued = result.queued === true
		yield* recordContextAudit(caller, row.id, 'run_cancelled', {
			runId,
			requesterUserId: result.requesterUserId ?? null,
			queued,
		})
		return {
			cancelled: true,
			id: row.id,
			runId,
			state: 'cancelled' as const,
			cancelReason: 'user_cancelled' as const,
			queued,
		}
	},
)

const historyErrorNames: Partial<Record<string, string>> = {
	failed: 'ExecutionContextRunFailed',
	lost: 'ExecutionContextLost',
	cancelled: 'ExecutionContextRunCancelled',
}

/**
 * A run record built from an execution context's own history row, for
 * `runGet` after the general run record was pruned (it is capped per
 * account; context history keeps 30 days). Metadata only: no logs or result.
 */
export function contextRunRecordFromHistory(input: {
	ecid: string | null
	name: string | null
	row: RunHistoryRow
}): RunRecord {
	const { row } = input
	const status =
		row.outcome === 'succeeded'
			? 'success'
			: row.outcome === null
				? 'running'
				: 'error'
	return {
		id: row.runId,
		surface: 'execute',
		status,
		name: null,
		packageId: null,
		kodyId: null,
		sourceId: null,
		publishedCommit: null,
		storageId: null,
		jobId: null,
		workflowId: null,
		invocationId: null,
		sessionId: null,
		idempotencyKey: null,
		parentRunId: null,
		startedAt: row.startedAt ?? row.dispatchedAt,
		finishedAt: row.endedAt,
		durationMs: row.durationMs,
		errorName:
			status === 'error'
				? (historyErrorNames[row.outcome ?? ''] ?? 'ExecutionContextRunFailed')
				: null,
		errorMessage: status === 'error' ? row.errorSummary : null,
		errorTriage: null,
		triageNote: null,
		triagedAt: null,
		triagedBy: null,
		startedBy: null,
		metadata: {
			executionContext: {
				id: input.ecid,
				name: input.name,
				outcome: row.outcome,
				failureReason: row.failureReason,
				cancelReason: row.cancelReason,
				position: row.fallback.position,
			},
			recordSource: 'execution_context_history',
		},
		logCount: 0,
	}
}

/**
 * Finds a person's run that started on one of the org's execution contexts.
 * Never throws: runGet only reaches this after a miss.
 */
export const findStartedContextRun = Effect.fn('service.findStartedContextRun')(
	function* (
		env: Env,
		input: { orgId: string; userId: string; runId: string },
	): Effect.fn.Return<RunRecord | null, unknown> {
		{
			const attempt12 = yield* Effect.exit(
				Effect.gen(function* () {
					const rows = yield* listOrgExecutionContexts(env.APP_DB, input.orgId)
					if (rows.length === 0) return null
					const found = yield* Effect.forEach(
						rows,
						(row) =>
							Effect.catchCause(
								durableObject(
									'service.findStartedContextRun.getStartedRun',
									() =>
										sessionStub(env, row.id).getStartedRun({
											runId: input.runId,
											requesterUserId: input.userId,
											orgId: input.orgId,
										}),
								).pipe(Effect.mapError(outboundCause)),
								() => Effect.succeed(null),
							),
						{ concurrency: 'unbounded' },
					)
					const hit = found.find((entry) => entry !== null)
					return hit ? contextRunRecordFromHistory(hit) : null
				}),
			)
			if (Exit.isFailure(attempt12)) {
				const error = Cause.squash(attempt12.cause)

				console.warn('execution-context-run-lookup-failed', error)
				return null
			}
			return attempt12.value
		}
	},
)

export const listAudit = Effect.fn('service.listAudit')(function* (
	caller: ExecutionContextCaller,
	ref: string,
	input: { cursor?: number; limit?: number },
) {
	const { row, access } = yield* loadVisibleContext(caller, ref)
	if (!canManageContext(access) && !isOrgOwner(caller)) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 403,
				code: 'not_granted',
				message: 'The audit log is for the operator, managers, and org owners.',
			}),
		)
	}
	const page = yield* durableObject('service.listAudit', () =>
		sessionStub(caller.env, row.id).listAudit({
			orgId: caller.orgId,
			...(input.cursor ? { cursor: input.cursor } : {}),
			...(input.limit ? { limit: input.limit } : {}),
		}),
	).pipe(Effect.mapError(outboundCause))
	return {
		id: row.id,
		events: page.rows.map(({ detailJson, ...event }) => ({
			...event,
			detail: detailJson
				? (JSON.parse(detailJson) as Record<string, unknown>)
				: null,
		})),
		nextCursor: page.nextCursor,
	}
})

// ---------- access loss ----------

/** Ends leases on the given contexts, in batches (protocol 6.7). */
export const endLeasesFor = Effect.fn('service.endLeasesFor')(function* (
	env: Env,
	contextIds: ReadonlyArray<string>,
	input: { userIds?: Array<string>; orgId?: string; reason: EcpCancelReason },
) {
	const batchSize = 25
	for (let index = 0; index < contextIds.length; index += batchSize) {
		yield* Effect.forEach(
			contextIds.slice(index, index + batchSize),
			(ecid) =>
				Effect.gen(function* () {
					for (let attempt = 0; attempt < 2; attempt += 1) {
						{
							const attempt13 = yield* Effect.exit(
								Effect.gen(function* () {
									yield* durableObject('service.endLeasesFor.endLeases', () =>
										sessionStub(env, ecid).endLeases({
											...(input.userIds ? { userIds: input.userIds } : {}),
											...(input.orgId ? { orgId: input.orgId } : {}),
											reason: input.reason,
										}),
									).pipe(Effect.mapError(outboundCause))
									return { kind: 'return' as const, value: undefined }
								}),
							)
							if (Exit.isFailure(attempt13)) {
								// Retry once; the per-hop check is the backstop.
							} else {
								if (attempt13.value?.kind === 'return') {
									return attempt13.value.value
								}
							}
						}
					}
				}),
			{ concurrency: 'unbounded' },
		)
	}
})

/** After a share narrows, end in-flight leases of requesters who lost access. */
export const endLeasesWithoutAccess = Effect.fn(
	'service.endLeasesWithoutAccess',
)(function* (env: Env, row: ExecutionContextRow, orgId: string) {
	const attempt14 = yield* Effect.exit(
		durableObject('service.endLeasesWithoutAccess.activeLeases', () =>
			sessionStub(env, row.id).activeLeases(),
		).pipe(Effect.mapError(outboundCause)),
	)
	if (Exit.isFailure(attempt14)) {
		return
	}
	const leases = attempt14.value
	const lost: Array<string> = []
	for (const lease of leases) {
		if (lease.orgId !== orgId) continue
		const access = yield* loadContextAccess(env.APP_DB, row, {
			userId: lease.requester.userId,
			orgId,
		})
		if (!access.usable) lost.push(lease.requester.userId)
	}
	if (lost.length > 0)
		yield* endLeasesFor(env, [row.id], {
			userIds: lost,
			orgId,
			reason: 'access_lost',
		})
})

/** Contexts a person may hold leases on in an org (for membership hooks). */
export const contextIdsVisibleInOrg = Effect.fn(
	'service.contextIdsVisibleInOrg',
)(function* (db: D1Database, orgId: string) {
	const rows = yield* listOrgExecutionContexts(db, orgId)
	return rows.filter((row) => !row.revoked_at).map((row) => row.id)
})

/**
 * Membership hook: someone left an org or a team, so end their in-flight
 * leases on that org's contexts. Best effort; the per-hop access check is
 * the backstop.
 */
export const endMemberExecutionContextLeases = Effect.fn(
	'service.endMemberExecutionContextLeases',
)(function* (env: Env, input: { orgId: string; userId: string }) {
	{
		const attempt15 = yield* Effect.exit(
			Effect.gen(function* () {
				const ids = yield* contextIdsVisibleInOrg(env.APP_DB, input.orgId)
				if (ids.length === 0)
					return { kind: 'return' as const, value: undefined }
				yield* endLeasesFor(env, ids, {
					userIds: [input.userId],
					orgId: input.orgId,
					reason: 'access_lost',
				})
			}),
		)
		if (Exit.isFailure(attempt15)) {
			const error = Cause.squash(attempt15.cause)

			console.error('execution-context-member-lease-end-failed', error)
		} else {
			if (attempt15.value?.kind === 'return') {
				return attempt15.value.value
			}
		}
	}
})

/**
 * Notices on the context page (ADR 0096): the viewer's own excess, and for
 * people who can act on it, every grantee's excess and the misconfigurations.
 */
const noticesView = Effect.fn('service.noticesView')(function* (
	caller: ExecutionContextCaller,
	row: ExecutionContextRow,
	canAct: boolean,
) {
	const notices = yield* listContextNotices(caller.env.APP_DB, {
		contextId: row.id,
		orgId: caller.orgId,
	})
	const mine = notices.find(
		(notice) =>
			notice.kind === 'elevation' && notice.subjectUserId === caller.userId,
	)
	const misconfigured = notices.find(
		(notice) => notice.kind === 'misconfigured',
	)
	const openShell = notices.find(
		(notice) =>
			notice.kind === 'open_shell' &&
			notice.subjectUserId === caller.userId &&
			!notice.dismissed,
	)
	const reviewIds = notices
		.filter((notice) => notice.kind === 'elevation' && notice.subjectUserId)
		.map((notice) => notice.subjectUserId!)
	const handles = canAct
		? yield* handlesFor(caller.env.APP_DB, reviewIds)
		: null
	return {
		...(mine
			? {
					elevation: {
						fingerprint: mine.fingerprint,
						dismissed: mine.dismissed,
						entries: (mine.detail as ElevationDetail).entries.slice(0, 50),
					},
				}
			: {}),
		...(openShell ? { openShell: { fingerprint: openShell.fingerprint } } : {}),
		...(canAct && misconfigured
			? {
					misconfigurations: (misconfigured.detail as MisconfigDetail).codes,
				}
			: {}),
		...(handles
			? {
					accessReview: notices
						.filter(
							(notice) => notice.kind === 'elevation' && notice.subjectUserId,
						)
						.map((notice) => ({
							handle: handles.get(notice.subjectUserId!) ?? null,
							entries: (notice.detail as ElevationDetail).entries.slice(0, 50),
						})),
				}
			: {}),
	}
})

// ---------- daemon management ----------

const pauseReasonMax = 200
const daemonLogLinesMax = 500

/** Org owners are Kody's org admins: they may pause (never resume) any attached context. */
function isOrgAdmin(caller: ExecutionContextCaller) {
	return isOrgOwner(caller)
}

const liveContext = Effect.fn('service.liveContext')(function* (
	caller: ExecutionContextCaller,
	ref: string,
) {
	const loaded = yield* loadVisibleContext(caller, ref)
	if (loaded.row.revoked_at) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 409,
				code: 'context_revoked',
				message: `${loaded.row.name} was revoked.`,
			}),
		)
	}
	return loaded
})

function requireManage(
	caller: ExecutionContextCaller,
	access: ContextAccess,
	what: string,
	options: { orgAdmin?: boolean } = {},
) {
	if (
		access.isOperator ||
		canManageContext(access) ||
		(options.orgAdmin && isOrgAdmin(caller))
	)
		return
	throw new ExecutionContextError({
		status: 403,
		code: 'not_granted',
		message: `${what} needs Manage on this context${options.orgAdmin ? ' (or org owner/admin)' : ''}.`,
	})
}

export const pauseView = Effect.fn('service.pauseView')(function* (
	db: D1Database,
	row: ExecutionContextRow,
): Effect.fn.Return<ExecutionContextPause | null, unknown> {
	if (!row.paused_at) return null
	const by = row.paused_by_user_id
		? ((yield* handlesFor(db, [row.paused_by_user_id])).get(
				row.paused_by_user_id,
			) ?? null)
		: null
	return { at: row.paused_at, by, reason: row.pause_reason ?? null }
})

/**
 * Server-side pause (remote "stop"): routing skips the context, queued runs
 * fail, host commands are refused; the daemon stays connected. Org
 * owners/admins may pause as a kill switch but not resume.
 */
export const pauseContext = Effect.fn('service.pauseContext')(function* (
	caller: ExecutionContextCaller,
	ref: string,
	input: { reason?: string | null; cancelRuns?: boolean } = {},
) {
	const { row, access } = yield* liveContext(caller, ref)
	requireManage(caller, access, 'Pausing', { orgAdmin: true })
	const reason = input.reason?.trim().slice(0, pauseReasonMax) || null
	const db = caller.env.APP_DB
	const at =
		row.paused_at ?? new Date(yield* Clock.currentTimeMillis).toISOString()
	if (!row.paused_at) {
		yield* d1('service.pauseContext.run', () =>
			db
				.prepare(
					`UPDATE execution_contexts SET paused_at = ?, paused_by_user_id = ?, pause_reason = ? WHERE id = ?`,
				)
				.bind(at, caller.userId, reason, row.id)
				.run(),
		).pipe(Effect.mapError(outboundCause))
	}
	const fresh = (yield* getExecutionContext(db, row.id)) ?? row
	const paused = yield* pauseView(db, fresh)
	yield* durableObject('service.pauseContext.setPaused', () =>
		sessionStub(caller.env, row.id).setPaused({ paused, name: row.name }),
	).pipe(Effect.mapError(outboundCause))
	let cancelled = 0
	if (input.cancelRuns) {
		const stub = sessionStub(caller.env, row.id)
		for (const lease of yield* durableObject(
			'service.pauseContext.activeLeases',
			() => stub.activeLeases(),
		).pipe(Effect.mapError(outboundCause))) {
			const result = yield* durableObject('service.pauseContext.cancel', () =>
				stub.cancel({
					runId: lease.runId,
					reason: 'user_cancelled',
				}),
			).pipe(Effect.mapError(outboundCause))
			if (result.cancelled) cancelled += 1
		}
	}
	if (!row.paused_at) {
		yield* recordContextAudit(caller, row.id, 'paused', {
			...(reason ? { reason } : {}),
			...(input.cancelRuns ? { cancelledRuns: cancelled } : {}),
		})
	}
	return {
		id: row.id,
		name: row.name,
		paused,
		alreadyPaused: Boolean(row.paused_at),
		...(input.cancelRuns ? { cancelledRuns: cancelled } : {}),
		note: `Kody routes no runs to ${row.name} until it is resumed: chains skip it, queued runs fail, and host commands are refused. Runs already in flight ${input.cancelRuns ? 'were cancelled' : 'finish'}. Resume with \`kody daemon resume --context ${row.name}\` or executionContextResume.`,
	}
})

export const resumeContext = Effect.fn('service.resumeContext')(function* (
	caller: ExecutionContextCaller,
	ref: string,
) {
	const { row, access } = yield* liveContext(caller, ref)
	requireManage(caller, access, 'Resuming')
	const db = caller.env.APP_DB
	if (row.paused_at) {
		yield* d1('service.resumeContext.run', () =>
			db
				.prepare(
					`UPDATE execution_contexts SET paused_at = NULL, paused_by_user_id = NULL, pause_reason = NULL WHERE id = ?`,
				)
				.bind(row.id)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		yield* recordContextAudit(caller, row.id, 'resumed')
	}
	yield* durableObject('service.resumeContext.setPaused', () =>
		sessionStub(caller.env, row.id).setPaused({
			paused: null,
			name: row.name,
		}),
	).pipe(Effect.mapError(outboundCause))
	return {
		id: row.id,
		name: row.name,
		paused: null,
		wasPaused: Boolean(row.paused_at),
	}
})

const controlErrorText: Record<string, (name: string) => string> = {
	context_offline: (name) =>
		`${name} is offline, so it cannot take this right now. Start it on the machine with \`kody daemon start\` (or \`kody daemon install\`), then try again. Pause and resume work while it is offline.`,
	daemon_outdated: (name) =>
		`The daemon on ${name} predates remote management. Run \`kody update\` on the machine once (or turn on auto-update), then try again.`,
	daemon_timeout: (name) =>
		`${name} did not answer in time. Check it with \`kody daemon status\` and \`kody daemon logs\` on the machine.`,
	not_service_managed: (name) =>
		`${name} runs \`kody daemon\` in a terminal, not as a background service, so nothing would start it again after a restart or update. Restart it there, or run \`kody daemon install\` on the machine.`,
	daemon_busy: (name) =>
		`${name} is already draining for a restart or update. Try again once it reconnects.`,
	context_revoked: (name) => `${name} was revoked.`,
}

const daemonControl = Effect.fn('service.daemonControl')(function* (
	caller: ExecutionContextCaller,
	row: ExecutionContextRow,
	op: string,
	args: Record<string, unknown> = {},
	timeoutMs?: number,
) {
	const result = yield* durableObject('service.daemonControl.control', () =>
		sessionStub(caller.env, row.id).control({
			op,
			args,
			...(timeoutMs ? { timeoutMs } : {}),
		}),
	).pipe(Effect.mapError(outboundCause))
	if ('data' in result) return result.data as Record<string, unknown>
	const failed = result as { code: string; message?: string }
	const code = failed.code as keyof typeof controlErrorText
	return yield* Effect.fail(
		new ExecutionContextError({
			status:
				code === 'context_offline' || code === 'daemon_timeout' ? 503 : 409,
			code: (controlErrorText[code]
				? code
				: 'daemon_control_failed') as ExecutionContextErrorCode,
			message:
				controlErrorText[code]?.(row.name) ??
				`${row.name} could not do that: ${failed.message ?? failed.code}.`,
		}),
	)
})

/** Live daemon snapshot: state, version, manager, problems, pause. */
export const daemonStatus = Effect.fn('service.daemonStatus')(function* (
	caller: ExecutionContextCaller,
	ref: string,
) {
	const { row, access } = yield* loadVisibleContext(caller, ref)
	const db = caller.env.APP_DB
	const live = yield* liveStatus(caller.env, row)
	const paused = yield* pauseView(db, row)
	const detailed =
		access.isOperator || canManageContext(access) || isOrgAdmin(caller)
	let daemon: Record<string, unknown> | null = null
	if (detailed && live.status === 'online') {
		daemon = yield* Effect.catchCause(
			daemonControl(caller, row, 'status'),
			() => Effect.succeed(null),
		)
	}
	return {
		id: row.id,
		name: row.name,
		state: row.revoked_at
			? 'revoked'
			: paused
				? 'paused'
				: live.status === 'online'
					? 'online'
					: 'offline',
		online: live.status === 'online',
		acceptingRuns: live.acceptingRuns,
		lastSeenAt: live.lastSeenAt ?? row.last_seen_at,
		paused,
		client: { name: row.client_name, version: row.client_version },
		...(detailed ? { daemon } : {}),
	}
})

export const daemonRestart = Effect.fn('service.daemonRestart')(function* (
	caller: ExecutionContextCaller,
	ref: string,
) {
	const { row, access } = yield* liveContext(caller, ref)
	requireManage(caller, access, 'Restarting the daemon')
	const data = yield* daemonControl(caller, row, 'restart')
	yield* recordContextAudit(caller, row.id, 'daemon_restarted')
	return { id: row.id, name: row.name, ...data }
})

export const daemonUpdate = Effect.fn('service.daemonUpdate')(function* (
	caller: ExecutionContextCaller,
	ref: string,
) {
	const { row, access } = yield* liveContext(caller, ref)
	requireManage(caller, access, 'Updating the daemon')
	const data = yield* daemonControl(caller, row, 'update', {}, 45_000)
	yield* recordContextAudit(
		caller,
		row.id,
		'daemon_update_checked',
		typeof data.version === 'string' ? { version: data.version } : {},
	)
	return { id: row.id, name: row.name, ...data }
})

/** Remote config: concurrency cap (a grant limit, works offline) and auto-update (live). */
export const daemonConfig = Effect.fn('service.daemonConfig')(function* (
	caller: ExecutionContextCaller,
	ref: string,
	input: { maxConcurrent?: number; autoUpdate?: 'on' | 'off' },
) {
	const { row, access } = yield* liveContext(caller, ref)
	requireManage(caller, access, 'Changing daemon config')
	if (input.maxConcurrent !== undefined) {
		yield* updateContext(caller, row.id, {
			grant: {
				limits: {
					...parseGrant(row).limits,
					maxConcurrent: input.maxConcurrent,
				},
			},
		})
	}
	let autoUpdate: unknown = undefined
	if (input.autoUpdate) {
		const data = yield* daemonControl(caller, row, 'auto-update', {
			enabled: input.autoUpdate === 'on',
		})
		autoUpdate = data.autoUpdate ?? input.autoUpdate
		yield* recordContextAudit(caller, row.id, 'daemon_config_changed', {
			autoUpdate: input.autoUpdate,
		})
	}
	const fresh = (yield* getExecutionContext(caller.env.APP_DB, row.id)) ?? row
	return {
		id: row.id,
		name: row.name,
		maxConcurrent: parseGrant(fresh).limits.maxConcurrent,
		...(autoUpdate !== undefined ? { autoUpdate } : {}),
	}
})

/** Recent daemon log lines: operator only, at most 500. */
export const daemonLogs = Effect.fn('service.daemonLogs')(function* (
	caller: ExecutionContextCaller,
	ref: string,
	input: { lines?: number } = {},
) {
	const { row, access } = yield* liveContext(caller, ref)
	if (!access.isOperator) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 403,
				code: 'not_granted',
				message: `Only ${row.name}'s operator can read its daemon log (it can include host paths and command output).`,
			}),
		)
	}
	const lines = Math.max(
		1,
		Math.min(daemonLogLinesMax, Math.floor(input.lines ?? 100)),
	)
	const data = yield* daemonControl(caller, row, 'logs', { lines })
	const raw: Array<unknown> = Array.isArray(data.lines) ? data.lines : []
	const logLines = raw
		.filter((line): line is string => typeof line === 'string')
		.slice(-lines)
		.map((line) => line.slice(0, 2000))
	yield* recordContextAudit(caller, row.id, 'daemon_logs_read', {
		lines: logLines.length,
	})
	return { id: row.id, name: row.name, lines: logLines }
})
