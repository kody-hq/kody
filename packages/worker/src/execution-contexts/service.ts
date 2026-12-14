import {
	countHopRecordingFailure,
	deleteContextHopRecordings,
	hopRecordingWindowMs,
} from './hop-recording.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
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
	checkOrgWide,
	checkPermission,
	computeEffectivePermissions,
	orgResource,
} from '#worker/authorization/authorize.ts'
import {
	ecpDefaultGrant,
	ecpMaxChainContexts,
	type EcpCancelReason,
	type EcpGrant,
} from '@kody-internal/shared/execution-context-protocol/index.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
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
	listLiveOrgExecutionContexts,
	listOrgExecutionContexts,
	listOrgExecutionContextsPage,
	type ExecutionContextListPosition,
	type StoredChain,
	loadChainContexts,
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
import { grantTimeoutIsExplicit, kodyCloudTarget } from './routing.ts'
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
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

/** Shared logic behind the execution-context MCP capabilities and routes. */

export type ExecutionContextCaller = {
	env: Env
	callerContext: McpCallerContext
	request: RequestContext
	userId: string
	orgId: string
}

export async function requireExecutionContextsCaller(input: {
	env: Env
	callerContext: McpCallerContext
}): Promise<ExecutionContextCaller> {
	const request = input.callerContext.request
	if (!request?.actor) {
		throw new ExecutionContextError({
			status: 401,
			code: 'insufficient_scope',
			message: 'Execution contexts need a signed-in person.',
		})
	}
	if (
		!(await isExecutionContextsEnabledFor(
			input.env.APP_DB,
			request.actor.userId,
			request.org.id,
		))
	) {
		throw new ExecutionContextError({
			status: 403,
			code: 'feature_disabled',
			message: experimentOffMessage('execution-contexts'),
		})
	}
	return {
		env: input.env,
		callerContext: input.callerContext,
		request,
		userId: request.actor.userId,
		orgId: request.org.id,
	}
}

function notFound(): never {
	throw new ExecutionContextError({
		status: 404,
		code: 'not_found',
		message:
			'That execution context was not found in this org. It may have been revoked and removed, or it belongs to another org.',
	})
}

export async function loadVisibleContext(
	caller: ExecutionContextCaller,
	ref: string,
) {
	const row = await resolveExecutionContextRef(
		caller.env.APP_DB,
		caller.orgId,
		ref,
	)
	if (!row) notFound()
	const access = await loadContextAccess(caller.env.APP_DB, row, caller)
	return { row, access }
}

async function handlesFor(db: D1Database, ids: ReadonlyArray<string>) {
	const map = new Map<string, string | null>()
	const unique = [...new Set(ids)]
	if (unique.length === 0) return map
	const rows = await db
		.prepare(
			`SELECT stable_user_id, username FROM users WHERE stable_user_id IN (${unique.map(() => '?').join(', ')}) AND deleted_at IS NULL`,
		)
		.bind(...unique)
		.all<{ stable_user_id: string; username: string | null }>()
	for (const row of rows.results) map.set(row.stable_user_id, row.username)
	return map
}

async function orgSlugsFor(db: D1Database, ids: ReadonlyArray<string>) {
	const map = new Map<string, string | null>()
	const unique = [...new Set(ids)]
	if (unique.length === 0) return map
	const rows = await db
		.prepare(
			`SELECT id, slug FROM orgs WHERE id IN (${unique.map(() => '?').join(', ')}) AND deleted_at IS NULL`,
		)
		.bind(...unique)
		.all<{ id: string; slug: string | null }>()
	for (const row of rows.results) map.set(row.id, row.slug)
	return map
}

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
		timeoutMsExplicit: grantTimeoutIsExplicit(grant),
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

export async function liveStatus(env: Env, row: ExecutionContextRow) {
	if (row.revoked_at)
		return {
			status: 'revoked' as const,
			acceptingRuns: false,
			lastSeenAt: null,
		}
	try {
		const status = await withDeadline(
			{
				label: 'session.get_status',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() => sessionStub(env, row.id).getStatus(),
		)
		return {
			status: status.revoked
				? ('revoked' as const)
				: status.online
					? ('online' as const)
					: ('offline' as const),
			acceptingRuns: status.acceptingRuns,
			lastSeenAt: status.lastSeenAt ?? null,
		}
	} catch (error) {
		reportHandledError('read-execution-context-live-status', error)
		return {
			status: 'offline' as const,
			acceptingRuns: false,
			lastSeenAt: null,
		}
	}
}

async function formatContexts(
	caller: ExecutionContextCaller,
	rows: ReadonlyArray<ExecutionContextRow>,
	options: {
		includeSharing?: boolean
		accessById?: ReadonlyMap<string, ContextAccess>
	} = {},
) {
	const db = caller.env.APP_DB
	const orgAccessFor = await orgContextAccessResolver(caller)
	const [handles, slugs, counts, chain, latestCli] = await Promise.all([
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
			: Promise.resolve(null),
	])
	const inChain = new Set(
		chain.entries.flatMap((entry) =>
			entry.kind === 'context' ? [entry.id] : [],
		),
	)
	const accessById =
		options.accessById ?? (await loadContextsAccess(db, rows, caller))
	return await Promise.all(
		rows.map(async (row) => {
			const access = accessById.get(row.id)!
			const grant = parseGrant(row)
			const live = await liveStatus(caller.env, row)
			const capabilities = parseCapabilities(row)
			const manage = canManageContext(access)
			const org = orgAccessFor(row.id)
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
				paused: await pauseView(db, row),
				hopRecording: hopRecordingView(row),
				canPause:
					!row.revoked_at && (access.isOperator || manage || org.writes),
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
					? await noticesView(caller, row, manage || org.managesAccess)
					: {}),
				...(options.includeSharing && (manage || org.managesAccess)
					? { sharing: await loadSharing(caller, row) }
					: {}),
			}
		}),
	)
}

/**
 * What the caller holds on contexts in their org from their role and org
 * grants, narrowed by their credential and connection profile (ADR 0062).
 * With no `contextId` the answer is org-wide; with one it is for that context,
 * so a profile scoped to a single context still reaches it. Access to one
 * context from its own shares is {@link ContextAccess}.
 */
export async function orgContextAccessResolver(caller: {
	env: Env
	request: RequestContext
}) {
	const access = await computeEffectivePermissions({
		env: caller.env,
		request: caller.request,
	})
	return (contextId?: string) => {
		// A share on the context is ContextAccess's to answer, so only what the
		// role holds org-wide counts here; the resource lets a profile or
		// credential scoped to this one context keep it.
		const holds = (permission: OrgPermission) =>
			contextId
				? (access.isOwner || access.permissions.has(permission)) &&
					checkPermission(
						access,
						permission,
						orgResource(caller.request, 'execution_context', contextId),
					).allowed
				: checkOrgWide(access, permission).allowed
		return {
			/** See a context that is not shared with them. */
			reads: holds('execution_context:read'),
			/** Change its settings, pause it, read daemon detail. */
			writes: holds('execution_context:write'),
			/** See and change sharing, read the audit log, act on others' runs. */
			managesAccess: holds('execution_context:manage_access'),
		}
	}
}

export async function orgContextAccess(
	caller: { env: Env; request: RequestContext },
	contextId?: string,
) {
	return (await orgContextAccessResolver(caller))(contextId)
}

type OrgContextAccess = Awaited<ReturnType<typeof orgContextAccess>>

function encodeListCursor(row: Pick<ExecutionContextRow, 'name' | 'id'>) {
	return utf8ToBase64Url(JSON.stringify([row.name, row.id]))
}

function decodeListCursor(cursor: string): ExecutionContextListPosition {
	try {
		const value: unknown = JSON.parse(
			new TextDecoder().decode(base64UrlToBytes(cursor)),
		)
		if (
			Array.isArray(value) &&
			value.length === 2 &&
			typeof value[0] === 'string' &&
			typeof value[1] === 'string'
		) {
			return { name: value[0], id: value[1] }
		}
	} catch {
		// Invalid cursor encoding and invalid JSON share the same refusal.
	}
	throw new ExecutionContextError({
		status: 400,
		code: 'invalid_request',
		message:
			'cursor is not valid. Pass nextCursor from a previous executionContextList response.',
	})
}

function canSeeContext(access: ContextAccess, org: OrgContextAccess) {
	return (
		org.reads ||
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
async function unutilizedSummary(
	caller: ExecutionContextCaller,
	chain?: StoredChain,
): Promise<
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
	| undefined
> {
	const db = caller.env.APP_DB
	const [rows, stored] = await Promise.all([
		listLiveOrgExecutionContexts(db, caller.orgId),
		chain ?? getChain(db, caller),
	])
	const inChain = new Set(
		stored.entries.flatMap((entry) =>
			entry.kind === 'context' ? [entry.id] : [],
		),
	)
	const candidates = rows.filter((row) => !inChain.has(row.id))
	const accessById = await loadContextsAccess(db, candidates, caller)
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
	const handles = await handlesFor(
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
}

/**
 * One page of contexts visible to the caller, ordered by name then id. Pass
 * `nextCursor` back as `cursor` for the next page; it is null on the last.
 */
export async function listContexts(
	caller: ExecutionContextCaller,
	input: { cursor?: string | null; limit?: number } = {},
) {
	const db = caller.env.APP_DB
	const limit = Math.min(
		executionContextListMaxLimit,
		Math.max(1, Math.floor(input.limit ?? executionContextListDefaultLimit)),
	)
	let after = input.cursor ? decodeListCursor(input.cursor) : null
	const orgAccessFor = await orgContextAccessResolver(caller)
	const visible: Array<ExecutionContextRow> = []
	const accessById = new Map<string, ContextAccess>()
	while (visible.length <= limit) {
		const batch = await listOrgExecutionContextsPage(db, {
			orgId: caller.orgId,
			after,
			limit: limit + 1,
		})
		const access = await loadContextsAccess(db, batch, caller)
		for (const row of batch) {
			const rowAccess = access.get(row.id)!
			if (!canSeeContext(rowAccess, orgAccessFor(row.id))) continue
			visible.push(row)
			accessById.set(row.id, rowAccess)
		}
		if (batch.length <= limit) break
		after = batch.at(-1)!
	}
	const page = visible.slice(0, limit)
	const [contexts, unutilized] = await Promise.all([
		formatContexts(caller, page, { accessById }),
		unutilizedSummary(caller),
	])
	return {
		contexts,
		unutilized,
		nextCursor: visible.length > limit ? encodeListCursor(page.at(-1)!) : null,
	}
}

export async function getContextDetail(
	caller: ExecutionContextCaller,
	ref: string,
) {
	const { row, access } = await loadVisibleContext(caller, ref)
	if (
		!access.isOperator &&
		!access.granted &&
		!(await orgContextAccess(caller, row.id)).reads
	) {
		notFound()
	}
	const [[view], unutilized] = await Promise.all([
		formatContexts(caller, [row], { includeSharing: true }),
		unutilizedSummary(caller),
	])
	return { context: view!, unutilized }
}

export async function recordContextAudit(
	caller: ExecutionContextCaller,
	ecid: string,
	event: string,
	detail?: Record<string, unknown>,
) {
	try {
		await withDeadline(
			{
				label: 'session.record_audit',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
				sessionStub(caller.env, ecid).recordAudit({
					event,
					actor: {
						userId: caller.userId,
						handle: caller.request.actor?.username ?? null,
					},
					orgId: caller.orgId,
					...(detail ? { detail } : {}),
				}),
		)
	} catch (error) {
		reportHandledError('record-execution-context-audit', error)
		// Best effort: audit rows are informational and never block a change.
	}
}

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

async function chainView(caller: ExecutionContextCaller) {
	const db = caller.env.APP_DB
	const chain = await getChain(db, caller)
	const contextIds = chain.entries.flatMap((entry) =>
		entry.kind === 'context' ? [entry.id] : [],
	)
	const { rowsById, accessById } = await loadChainContexts(
		db,
		contextIds,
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
}

export async function chainResponse(caller: ExecutionContextCaller) {
	const [chain, unutilized] = await Promise.all([
		chainView(caller),
		unutilizedSummary(caller),
	])
	const { version: _version, ...rest } = chain
	return { chain: rest, unutilized }
}

export async function setChain(
	caller: ExecutionContextCaller,
	input: {
		entries: ReadonlyArray<ChainEntry>
		ifMatch: string | null | undefined
	},
) {
	const db = caller.env.APP_DB
	const current = await chainView(caller)
	const { version, ...currentBody } = current
	if ((input.ifMatch ?? null) !== (current.updatedAt ?? null)) {
		throw new ExecutionContextError({
			status: 409,
			code: 'chain_changed',
			message:
				'Your chain changed since you read it. Re-read it and apply the change again.',
			details: { current: currentBody },
		})
	}
	const orderError = chainCloudOrderError(input.entries)
	if (orderError) {
		throw new ExecutionContextError({
			status: 400,
			code: 'invalid_request',
			message: orderError.message,
			details: { cloudIndex: orderError.cloudIndex },
		})
	}
	if (chainIsTooLong(input.entries)) {
		throw new ExecutionContextError({
			status: 422,
			code: 'chain_too_long',
			message: `A chain holds at most ${ecpMaxChainContexts} contexts plus Kody cloud. Remove one with \`kody chain remove <name>\` or executionChainSet, then add the new one.`,
			details: { max: ecpMaxChainContexts },
		})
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
			throw new ExecutionContextError({
				status: 422,
				code: 'context_not_usable',
				message: `${key} appears twice in the chain.`,
				details: { contextId: key, reason: 'duplicate' },
			})
		}
		seen.add(key)
		if (entry.kind === 'context') {
			resolved.push({
				entry,
				row: await resolveExecutionContextRef(db, caller.orgId, entry.id),
			})
		} else {
			resolved.push({ entry, row: null })
		}
	}
	const accessById = await loadContextsAccess(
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
			throw new ExecutionContextError({
				status: 422,
				code: 'context_not_usable',
				message: `${entry.id} is not usable by you in this org (${access?.unusableReason ?? 'not_attached'}).`,
				details: {
					contextId: entry.id,
					reason: access?.unusableReason ?? 'not_attached',
				},
			})
		}
		normalized.push({ kind: 'context', id: row.id })
	}
	try {
		await writeChain(db, {
			orgId: caller.orgId,
			userId: caller.userId,
			entries: normalized,
			expectedVersion: version,
			updatedBy: chainUpdatedBy(caller),
			now: new Date().toISOString(),
		})
	} catch (error) {
		if (error instanceof ChainConflictError) {
			const latest = await chainView(caller)
			const { version: _v, ...latestBody } = latest
			throw new ExecutionContextError({
				status: 409,
				code: 'chain_changed',
				message:
					'Your chain changed while you were editing. Re-read it and apply the change again.',
				details: { current: latestBody },
			})
		}
		throw error
	}
	return await chainResponse(caller)
}

async function removeFromChain(caller: ExecutionContextCaller, ecid: string) {
	const chain = await chainView(caller)
	if (
		!chain.entries.some(
			(entry) => entry.kind === 'context' && entry.id === ecid,
		)
	) {
		return false
	}
	await writeChain(caller.env.APP_DB, {
		orgId: caller.orgId,
		userId: caller.userId,
		entries: chain.entries
			.filter((entry) => !(entry.kind === 'context' && entry.id === ecid))
			.map((entry) =>
				entry.kind === 'cloud' ? entry : { kind: 'context', id: entry.id },
			),
		expectedVersion: chain.version,
		updatedBy: chainUpdatedBy(caller),
		now: new Date().toISOString(),
	})
	return true
}

// ---------- opt-in ----------

export async function optIn(caller: ExecutionContextCaller, ref: string) {
	const { row, access } = await loadVisibleContext(caller, ref)
	if (row.revoked_at) {
		throw new ExecutionContextError({
			status: 409,
			code: 'context_revoked',
			message: `${row.name} was revoked.`,
		})
	}
	if (!access.attached || !access.granted) {
		throw new ExecutionContextError({
			status: 403,
			code: 'not_granted',
			message:
				'This context is not shared with you, so you cannot opt into it.',
		})
	}
	if (!access.isOperator) {
		await setOptIn(caller.env.APP_DB, {
			contextId: row.id,
			userId: caller.userId,
			orgId: caller.orgId,
			now: new Date().toISOString(),
		})
		await recordContextAudit(caller, row.id, 'opt_in')
	}
	await refreshContextNotices(caller.env.APP_DB, row, caller.orgId, {
		userIds: [caller.userId],
		notify: caller.env,
	})
	const [handles, unutilized] = await Promise.all([
		handlesFor(caller.env.APP_DB, [row.operator_user_id]),
		unutilizedSummary(caller),
	])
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
}

export async function optOut(caller: ExecutionContextCaller, ref: string) {
	const { row } = await loadVisibleContext(caller, ref)
	await removeOptIn(caller.env.APP_DB, {
		contextId: row.id,
		userId: caller.userId,
		orgId: caller.orgId,
	})
	const chainChanged = await removeFromChain(caller, row.id)
	await endLeasesFor(caller.env, [row.id], {
		userIds: [caller.userId],
		orgId: caller.orgId,
		reason: 'access_lost',
	})
	await recordContextAudit(caller, row.id, 'opt_out')
	const response = await chainResponse(caller)
	return { optedIn: false, chainChanged, ...response }
}

// ---------- management ----------

/** A null timeout clears the override; an omitted timeout leaves it unchanged. */
export type ExecutionContextGrantPatch = Omit<Partial<EcpGrant>, 'limits'> & {
	limits?: Partial<Omit<EcpGrant['limits'], 'timeoutMs'>> & {
		timeoutMs?: number | null
	}
}

export async function updateContext(
	caller: ExecutionContextCaller,
	ref: string,
	input: {
		name?: string
		grant?: ExecutionContextGrantPatch
		teamId?: string | null
	},
) {
	const { row, access } = await loadVisibleContext(caller, ref)
	if (!canWriteContext(access)) {
		throw new ExecutionContextError({
			status: 403,
			code: 'not_granted',
			message: 'Changing this context needs Contribute or Manage on it.',
		})
	}
	if (row.revoked_at) {
		throw new ExecutionContextError({
			status: 409,
			code: 'context_revoked',
			message: `${row.name} was revoked.`,
		})
	}
	if (input.grant?.commands?.enabled === true) {
		throw new ExecutionContextError({
			status: 403,
			code: 'commands_opt_in_local',
			message: `Host commands can only be turned on from the machine itself: run \`kody context commands on --context ${row.name}\` there, or use the Kody desktop app. Turning them off works from anywhere.`,
		})
	}
	const maxConcurrent = input.grant?.limits?.maxConcurrent
	if (
		maxConcurrent !== undefined &&
		maxConcurrent !== parseGrant(row).limits.maxConcurrent &&
		!canManageContext(access) &&
		!(await orgContextAccess(caller, row.id)).writes
	) {
		throw new ExecutionContextError({
			status: 403,
			code: 'not_granted',
			message: `Changing how many runs ${row.name} takes at once needs Manage on it.`,
		})
	}
	const db = caller.env.APP_DB
	if (input.teamId !== undefined) {
		if (
			!canManageContext(access) &&
			!(await orgContextAccess(caller, row.id)).writes
		) {
			throw new ExecutionContextError({
				status: 403,
				code: 'not_granted',
				message: 'Setting the team a context is for needs Manage on it.',
			})
		}
		await db
			.prepare(`UPDATE execution_contexts SET team_id = ? WHERE id = ?`)
			.bind(input.teamId, row.id)
			.run()
		await recordContextAudit(caller, row.id, 'grant_changed', {
			teamId: input.teamId,
		})
		const fresh = await getExecutionContext(db, row.id)
		if (fresh)
			await refreshContextNotices(db, fresh, caller.orgId, {
				notify: caller.env,
			})
		if (!input.name && !input.grant)
			return await getContextDetail(caller, row.id)
	}
	const commandsWereOn = parseGrant(row).commands?.enabled === true
	const grant = input.grant
		? mergeGrant(parseGrant(row), input.grant)
		: parseGrant(row)
	const name = input.name?.trim() ?? row.name
	const grantVersion = input.grant ? row.grant_version + 1 : row.grant_version
	try {
		await db
			.prepare(
				`UPDATE execution_contexts SET name = ?, grant_json = ?, grant_version = ? WHERE id = ?`,
			)
			.bind(name, JSON.stringify(grant), grantVersion, row.id)
			.run()
	} catch (error) {
		if (!String(error).includes('UNIQUE')) throw error
		throw new ExecutionContextError({
			status: 409,
			code: 'invalid_request',
			message: `Another context in this org is already named ${name}. Pick another name.`,
		})
	}
	if (input.grant) {
		if (grant.egress.mode === 'public-and-lan')
			await ensureNetworkCapability(db, row)
		await withDeadline(
			{
				label: 'session.update_grant',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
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
		)
		if (input.grant.commands) {
			await refreshOpenShellNotice(
				db,
				{ ...row, grant_json: JSON.stringify(grant) },
				caller.env,
			)
		}
	}
	await recordContextAudit(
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
	return await getContextDetail(caller, row.id)
}

/** Merge the stored grant patch; the daemon applies its local policy separately. */
export function mergeGrant(
	current: EcpGrant,
	patch: ExecutionContextGrantPatch,
): EcpGrant {
	const clearingTimeout = patch.limits?.timeoutMs === null
	const timeoutMsExplicit = clearingTimeout
		? false
		: patch.limits?.timeoutMs !== undefined
			? true
			: current.limits.timeoutMsExplicit
	const {
		timeoutMsExplicit: _ignored,
		timeoutMs: currentTimeoutMs,
		...currentOtherLimits
	} = current.limits
	const {
		timeoutMsExplicit: _patchIgnored,
		timeoutMs: patchTimeoutMs,
		...patchOtherLimits
	} = patch.limits ?? {}
	const timeoutMs = clearingTimeout
		? ecpDefaultGrant.limits.timeoutMs
		: (patchTimeoutMs ?? currentTimeoutMs)
	return {
		...current,
		...patch,
		limits: {
			...currentOtherLimits,
			...patchOtherLimits,
			timeoutMs,
			...(timeoutMsExplicit ? { timeoutMsExplicit: true } : {}),
		},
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

export type ExecutionChainSummary = {
	hasContexts: boolean
	names: Array<string>
	summary: string
	cloudPinNotice: string | null
}

/**
 * Describe a user's stored execution chain in an org for display.
 * Omit missing or revoked contexts; include a cloud-pin notice when at
 * least one context name remains.
 */
export async function describeUserExecutionChain(
	db: D1Database,
	input: { orgId: string; userId: string },
): Promise<ExecutionChainSummary> {
	const chain = await getChain(db, input)
	const contextIds = chain.entries
		.filter(
			(entry): entry is { kind: 'context'; id: string } =>
				entry.kind === 'context',
		)
		.map((entry) => entry.id)
	const namesById = new Map<string, string>()
	for (const id of contextIds) {
		const row = await getExecutionContext(db, id)
		if (row && !row.revoked_at) namesById.set(id, row.name)
	}
	const contextNames = contextIds
		.map((id) => namesById.get(id))
		.filter((name): name is string => Boolean(name))
	const hasCloud =
		chain.entries.some((entry) => entry.kind === 'cloud') || !chain.strict
	const names = hasCloud ? [...contextNames, 'Kody cloud'] : [...contextNames]
	const summary =
		names.length <= 1
			? names.join('')
			: `${names.slice(0, -1).join(', ')}, then ${names.at(-1)}`
	const cloudPinNotice =
		contextNames.length > 0
			? `Omit context to run on your chain (${summary}).`
			: null
	return {
		hasContexts: contextNames.length > 0,
		names,
		summary,
		cloudPinNotice,
	}
}

export async function revokeContext(
	caller: ExecutionContextCaller,
	ref: string,
) {
	const { row, access } = await loadVisibleContext(caller, ref)
	if (!canManageContext(access)) {
		throw new ExecutionContextError({
			status: 403,
			code: 'not_granted',
			message: 'Revoking this context needs Manage on it.',
		})
	}
	if (row.org_id !== caller.orgId && !access.isOperator) {
		// An attached org's manager detaches instead of revoking the machine.
		return await detachContext(caller, row.id, caller.orgId)
	}
	const now = new Date().toISOString()
	await caller.env.APP_DB.prepare(
		`UPDATE execution_contexts SET revoked_at = ?, revoked_reason = ? WHERE id = ? AND revoked_at IS NULL`,
	)
		.bind(now, 'revoked_by_user', row.id)
		.run()
	await recordContextAudit(caller, row.id, 'revoked')
	await withDeadline(
		{ label: 'session.revoke', timeoutMs: outboundTimeoutMs.durableObject },
		() => sessionStub(caller.env, row.id).revoke({ reason: 'revoked_by_user' }),
	)
	return { revoked: true, id: row.id, revokedAt: now }
}

/**
 * A revoked context by id, or by name when exactly one revoked context in the
 * org has it (revoking releases the name, so name lookups skip revoked rows).
 */
async function resolveDeletableContext(
	caller: ExecutionContextCaller,
	ref: string,
) {
	const live = await resolveExecutionContextRef(
		caller.env.APP_DB,
		caller.orgId,
		ref,
	)
	if (live) return live
	const trimmed = ref.trim()
	const revoked = (
		await listOrgExecutionContexts(caller.env.APP_DB, caller.orgId)
	).filter((row) => row.name === trimmed && row.revoked_at)
	if (revoked.length > 1) {
		throw new ExecutionContextError({
			status: 409,
			code: 'invalid_request',
			message: `More than one revoked context is named ${trimmed}. Delete it by id (ec_...) instead.`,
		})
	}
	return revoked[0] ?? notFound()
}

/** Drops a deleted context from every chain that still lists it. */
async function removeFromChains(
	caller: ExecutionContextCaller,
	contextId: string,
) {
	const db = caller.env.APP_DB
	const holders = await db
		.prepare(
			`SELECT DISTINCT org_id, user_id FROM execution_context_chain_entries WHERE context_id = ?`,
		)
		.bind(contextId)
		.all<{ org_id: string; user_id: string }>()
	for (const holder of holders.results) {
		const chainKey = { orgId: holder.org_id, userId: holder.user_id }
		for (let attempt = 0; ; attempt += 1) {
			const chain = await getChain(db, chainKey)
			const kept = chain.entries.filter(
				(entry) => entry.kind !== 'context' || entry.id !== contextId,
			)
			try {
				await writeChain(db, {
					...chainKey,
					entries: kept.length > 0 ? kept : [{ kind: 'cloud' }],
					expectedVersion: chain.version,
					updatedBy: chainUpdatedBy(caller),
					now: new Date().toISOString(),
				})
				break
			} catch (error) {
				if (!(error instanceof ChainConflictError) || attempt >= 2) throw error
			}
		}
	}
}

/**
 * Permanently deletes a revoked context: its row, shares, opt-ins, org
 * attachments and chain entries. Run records keep their own copy of the
 * context id and name, so run history still reads after the delete.
 */
export async function deleteContext(
	caller: ExecutionContextCaller,
	ref: string,
) {
	const row = await resolveDeletableContext(caller, ref)
	const db = caller.env.APP_DB
	const access = await loadContextAccess(db, row, caller)
	if (!canManageContext(access)) {
		throw new ExecutionContextError({
			status: 403,
			code: 'not_granted',
			message: 'Deleting this context needs Manage on it.',
		})
	}
	if (row.org_id !== caller.orgId) {
		throw new ExecutionContextError({
			status: 403,
			code: 'not_granted',
			message: `${row.name} belongs to another org. Delete it from the org that owns it, or detach it from this one.`,
		})
	}
	if (!row.revoked_at) {
		throw new ExecutionContextError({
			status: 409,
			code: 'context_not_revoked',
			message: `${row.name} is not revoked. Revoke it first (executionContextRevoke or \`kody context revoke <name>\`), then delete it.`,
		})
	}
	const attachedOrgs = await db
		.prepare(
			`SELECT org_id FROM execution_context_org_attachments WHERE context_id = ?`,
		)
		.bind(row.id)
		.all<{ org_id: string }>()
	const grantOrgs = await db
		.prepare(
			`SELECT DISTINCT org_id FROM grants WHERE resource_type = 'execution_context' AND resource_id = ? AND deleted_at IS NULL`,
		)
		.bind(row.id)
		.all<{ org_id: string }>()
	const capabilityGrantOrgs = await listMachineCapabilityGrantOrgIds(db, row.id)
	await removeFromChains(caller, row.id)
	const now = new Date().toISOString()
	const epochOrgs = new Set([
		...capabilityGrantOrgs,
		...(row.all_members === 1 ? [row.org_id] : []),
		...attachedOrgs.results.map((entry) => entry.org_id),
		...grantOrgs.results.map((entry) => entry.org_id),
	])
	await db.batch([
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
	])
	await recordContextAudit(caller, row.id, 'deleted')
	await deleteContextHopRecordings(caller.env.REPO_SESSION_BLOBS, row.id).catch(
		() => countHopRecordingFailure('context_delete'),
	)
	return { deleted: true, id: row.id, name: row.name }
}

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

async function loadSharing(
	caller: ExecutionContextCaller,
	row: ExecutionContextRow,
) {
	const db = caller.env.APP_DB
	const now = new Date().toISOString()
	const grants = await db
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
		.all<ShareRow>()
	const attachments = await db
		.prepare(
			`SELECT a.org_id, a.all_members, o.slug FROM execution_context_org_attachments a
			 LEFT JOIN orgs o ON o.id = a.org_id AND o.deleted_at IS NULL WHERE a.context_id = ?`,
		)
		.bind(row.id)
		.all<{ org_id: string; all_members: number; slug: string | null }>()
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
	const handles = await handlesFor(db, [row.operator_user_id])
	const operatorHandle = handles.get(row.operator_user_id) ?? 'unknown'
	const orgSlug = caller.request.org?.slug ?? caller.orgId
	const members = await listOrgMembers(db, caller.orgId)
	const teamIds = grants.results.flatMap((grant) =>
		grant.subject_type === 'team' && grant.team_slug ? [grant.subject_id] : [],
	)
	const teamCovered = new Set<string>()
	for (const teamId of teamIds) {
		for (const member of await listTeamMembers(db, caller.orgId, teamId)) {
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
}

async function requireSharingReader(
	caller: ExecutionContextCaller,
	ref: string,
) {
	const loaded = await loadVisibleContext(caller, ref)
	if (
		!canManageContext(loaded.access) &&
		!(await orgContextAccess(caller, loaded.row.id)).managesAccess
	) {
		throw new ExecutionContextError({
			status: 403,
			code: 'not_granted',
			message:
				'Only the operator, people with Manage, and org owners see sharing.',
		})
	}
	return loaded
}

export async function getSharing(caller: ExecutionContextCaller, ref: string) {
	const { row, access } = await requireSharingReader(caller, ref)
	return {
		id: row.id,
		canAddShares: canManageContext(access),
		sharing: await loadSharing(caller, row),
	}
}

export async function setSharing(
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
	const { row, access } = await loadVisibleContext(caller, ref)
	// Decision 13b: only the operator or a Manage holder adds; owners revoke only.
	if (!canManageContext(access)) {
		throw new ExecutionContextError({
			status: 403,
			code: 'not_granted',
			message:
				'Only the operator or someone with Manage on this context can share it.',
		})
	}
	if ((input.add ?? []).some((share) => share.commands === true)) {
		throw new ExecutionContextError({
			status: 400,
			code: 'commands_operator_only',
			message:
				"Host commands run only for this context's operator, so a share cannot include them. Share without `commands`.",
		})
	}
	const selfShare = selfShareError(
		row.operator_user_id,
		(input.add ?? []).map((share) => share.subject),
	)
	if (selfShare) {
		throw new ExecutionContextError({
			status: 400,
			code: 'invalid_request',
			message: selfShare,
		})
	}
	const db = caller.env.APP_DB
	const audit = orgAuditWriterFromCaller(caller.env, caller.callerContext)
	for (const share of input.add ?? []) {
		await upsertGrant({
			db,
			orgId: caller.orgId,
			resourceType: 'execution_context',
			resourceId: row.id,
			subject: share.subject,
			preset: share.preset,
			permissions: null,
			createdByUserId: caller.userId,
			audit,
		})
		await recordContextAudit(caller, row.id, 'share_added', {
			subject: share.subject,
			preset: share.preset,
		})
	}
	if (input.allMembers !== undefined) {
		const value = input.allMembers ? 1 : 0
		// Compiled access derives Use from all_members, so a change recompiles.
		await db.batch([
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
		])
		await recordContextAudit(
			caller,
			row.id,
			input.allMembers ? 'all_members_on' : 'all_members_off',
		)
		if (!input.allMembers)
			await endLeasesWithoutAccess(caller.env, row, caller.orgId)
	}
	const fresh = (await getExecutionContext(db, row.id)) ?? row
	await refreshContextNotices(db, fresh, caller.orgId, { notify: caller.env })
	return {
		id: row.id,
		canAddShares: true,
		sharing: await loadSharing(caller, fresh),
	}
}

export async function removeShare(
	caller: ExecutionContextCaller,
	ref: string,
	grantId: string,
) {
	const { row } = await requireSharingReader(caller, ref)
	const db = caller.env.APP_DB
	const grant = await db
		.prepare(
			`SELECT id FROM grants WHERE id = ? AND org_id = ? AND resource_type = 'execution_context' AND resource_id = ? AND deleted_at IS NULL`,
		)
		.bind(grantId, caller.orgId, row.id)
		.first()
	if (!grant) notFound()
	await softDeleteGrant({
		db,
		orgId: caller.orgId,
		grantId,
		audit: orgAuditWriterFromCaller(caller.env, caller.callerContext),
	})
	await recordContextAudit(caller, row.id, 'share_removed', { grantId })
	await endLeasesWithoutAccess(caller.env, row, caller.orgId)
	return { id: row.id, sharing: await loadSharing(caller, row) }
}

export async function attachContext(
	caller: ExecutionContextCaller,
	ref: string,
	targetOrgId: string,
) {
	const { row, access } = await loadVisibleContext(caller, ref)
	if (!access.isOperator) {
		throw new ExecutionContextError({
			status: 403,
			code: 'not_granted',
			message: 'Only the operator can attach a context to another org.',
		})
	}
	const membership = await caller.env.APP_DB.prepare(
		`SELECT role FROM org_memberships WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
	)
		.bind(targetOrgId, caller.userId)
		.first()
	if (!membership) notFound()
	await caller.env.APP_DB.prepare(
		`INSERT INTO execution_context_org_attachments (context_id, org_id, attached_by_user_id, all_members, created_at)
			 VALUES (?, ?, ?, 0, ?) ON CONFLICT DO NOTHING`,
	)
		.bind(row.id, targetOrgId, caller.userId, new Date().toISOString())
		.run()
	await recordContextAudit(caller, row.id, 'attached', { orgId: targetOrgId })
	return { id: row.id, sharing: await loadSharing(caller, row) }
}

export async function detachContext(
	caller: ExecutionContextCaller,
	ref: string,
	targetOrgId: string,
) {
	const { row, access } = await loadVisibleContext(caller, ref)
	const managerInTarget =
		targetOrgId === caller.orgId && canManageContext(access)
	if (!access.isOperator && !managerInTarget) {
		throw new ExecutionContextError({
			status: 403,
			code: 'not_granted',
			message: 'Only the operator or a manager in that org can detach it.',
		})
	}
	const db = caller.env.APP_DB
	await db.batch([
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
				new Date().toISOString(),
				new Date().toISOString(),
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
	])
	await endLeasesFor(caller.env, [row.id], {
		orgId: targetOrgId,
		reason: 'access_lost',
	})
	await recordContextAudit(caller, row.id, 'detached', { orgId: targetOrgId })
	return { id: row.id, detached: true, orgId: targetOrgId }
}

// ---------- history ----------

export async function listRuns(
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
	const { row, access } = await loadVisibleContext(caller, ref)
	const org = await orgContextAccess(caller, row.id)
	if (!access.granted && !access.isOperator && !org.reads && !org.managesAccess)
		notFound()
	const manager = canManageContext(access) || org.managesAccess
	const page = await withDeadline(
		{
			label: 'session.list_history',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			sessionStub(caller.env, row.id).listHistory({
				orgId: caller.orgId,
				...(manager ? {} : { viewerUserId: caller.userId }),
				...(manager && input.requester ? { requester: input.requester } : {}),
				...(input.outcome ? { outcome: input.outcome } : {}),
				...(input.since ? { since: input.since } : {}),
				...(input.cursor ? { cursor: input.cursor } : {}),
				...(input.limit ? { limit: input.limit } : {}),
			}),
	)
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
}

/**
 * Cancels one run on a context (`cancelReason: user_cancelled`). Managers
 * cancel anyone's run in this org; everyone else only their own. A run that
 * already ended is reported, not an error, so retries are safe.
 */
export async function cancelContextRun(
	caller: ExecutionContextCaller,
	ref: string,
	runId: string,
) {
	const { row, access } = await loadVisibleContext(caller, ref)
	const org = await orgContextAccess(caller, row.id)
	if (!access.granted && !access.isOperator && !org.reads && !org.managesAccess)
		notFound()
	const manager = canManageContext(access) || org.managesAccess
	const result = await withDeadline(
		{
			label: 'session.cancel_run_for',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			sessionStub(caller.env, row.id).cancelRunFor({
				runId,
				orgId: caller.orgId,
				...(manager ? {} : { requesterUserId: caller.userId }),
			}),
	)
	if (result.status === 'not_found') {
		throw new ExecutionContextError({
			status: 404,
			code: 'not_found',
			message: manager
				? `No run ${runId} is in this context's history or queue.`
				: `None of your runs on this context has id ${runId}. You can cancel only your own runs unless you manage the context.`,
		})
	}
	if (result.status === 'starting') {
		throw new ExecutionContextError({
			status: 409,
			code: 'invalid_request',
			message:
				'The run is still being handed to the machine. Try again in a few seconds.',
		})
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
	await recordContextAudit(caller, row.id, 'run_cancelled', {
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
}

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
export async function findStartedContextRun(
	env: Env,
	input: { orgId: string; userId: string; runId: string },
): Promise<RunRecord | null> {
	try {
		const rows = await listOrgExecutionContexts(env.APP_DB, input.orgId)
		if (rows.length === 0) return null
		const found = await Promise.all(
			rows.map((row) =>
				withDeadline(
					{
						label: 'session.get_started_run',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() =>
						sessionStub(env, row.id).getStartedRun({
							runId: input.runId,
							requesterUserId: input.userId,
							orgId: input.orgId,
						}),
				).catch((error: unknown) => {
					reportHandledError('find-execution-context-started-run', error)
					return null
				}),
			),
		)
		const hit = found.find((entry) => entry !== null)
		return hit ? contextRunRecordFromHistory(hit) : null
	} catch (error) {
		console.warn('execution-context-run-lookup-failed', error)
		return null
	}
}

export async function listAudit(
	caller: ExecutionContextCaller,
	ref: string,
	input: { cursor?: number; limit?: number },
) {
	const { row, access } = await loadVisibleContext(caller, ref)
	if (
		!canManageContext(access) &&
		!(await orgContextAccess(caller, row.id)).managesAccess
	) {
		throw new ExecutionContextError({
			status: 403,
			code: 'not_granted',
			message: 'The audit log is for the operator, managers, and org owners.',
		})
	}
	const page = await withDeadline(
		{ label: 'session.list_audit', timeoutMs: outboundTimeoutMs.durableObject },
		() =>
			sessionStub(caller.env, row.id).listAudit({
				orgId: caller.orgId,
				...(input.cursor ? { cursor: input.cursor } : {}),
				...(input.limit ? { limit: input.limit } : {}),
			}),
	)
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
}

// ---------- access loss ----------

/** Ends leases on the given contexts, in batches (protocol 6.7). */
async function endLeasesFor(
	env: Env,
	contextIds: ReadonlyArray<string>,
	input: { userIds?: Array<string>; orgId?: string; reason: EcpCancelReason },
) {
	const batchSize = 25
	for (let index = 0; index < contextIds.length; index += batchSize) {
		await Promise.all(
			contextIds.slice(index, index + batchSize).map(async (ecid) => {
				for (let attempt = 0; attempt < 2; attempt += 1) {
					try {
						await withDeadline(
							{
								label: 'session.end_leases',
								timeoutMs: outboundTimeoutMs.durableObject,
							},
							() =>
								sessionStub(env, ecid).endLeases({
									...(input.userIds ? { userIds: input.userIds } : {}),
									...(input.orgId ? { orgId: input.orgId } : {}),
									reason: input.reason,
								}),
						)
						return
					} catch (error) {
						reportHandledError('end-execution-context-leases-attempt', error)
						// Retry once; the per-hop check is the backstop.
					}
				}
			}),
		)
	}
}

/** After a share narrows, end in-flight leases of requesters who lost access. */
async function endLeasesWithoutAccess(
	env: Env,
	row: ExecutionContextRow,
	orgId: string,
) {
	let leases: Awaited<
		ReturnType<ReturnType<typeof sessionStub>['activeLeases']>
	>
	try {
		leases = await withDeadline(
			{
				label: 'session.active_leases',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() => sessionStub(env, row.id).activeLeases(),
		)
	} catch (error) {
		reportHandledError('read-execution-context-active-leases', error)
		return
	}
	const lost: Array<string> = []
	for (const lease of leases) {
		if (lease.orgId !== orgId) continue
		const access = await loadContextAccess(env.APP_DB, row, {
			userId: lease.requester.userId,
			orgId,
		})
		if (!access.usable) lost.push(lease.requester.userId)
	}
	if (lost.length > 0)
		await endLeasesFor(env, [row.id], {
			userIds: lost,
			orgId,
			reason: 'access_lost',
		})
}

/** Contexts a person may hold leases on in an org (for membership hooks). */
async function contextIdsVisibleInOrg(db: D1Database, orgId: string) {
	const rows = await listOrgExecutionContexts(db, orgId)
	return rows.filter((row) => !row.revoked_at).map((row) => row.id)
}

/**
 * Membership hook: someone left an org or a team, so end their in-flight
 * leases on that org's contexts. Best effort; the per-hop access check is
 * the backstop.
 */
export async function endMemberExecutionContextLeases(
	env: Env,
	input: { orgId: string; userId: string },
) {
	try {
		const ids = await contextIdsVisibleInOrg(env.APP_DB, input.orgId)
		if (ids.length === 0) return
		await endLeasesFor(env, ids, {
			userIds: [input.userId],
			orgId: input.orgId,
			reason: 'access_lost',
		})
	} catch (error) {
		console.error('execution-context-member-lease-end-failed', error)
	}
}

/**
 * Notices on the context page (ADR 0096): the viewer's own excess, and for
 * people who can act on it, every grantee's excess and the misconfigurations.
 */
async function noticesView(
	caller: ExecutionContextCaller,
	row: ExecutionContextRow,
	canAct: boolean,
) {
	const notices = await listContextNotices(caller.env.APP_DB, {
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
	const handles = canAct ? await handlesFor(caller.env.APP_DB, reviewIds) : null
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
}

// ---------- daemon management ----------

const pauseReasonMax = 200
const daemonLogLinesMax = 500

/** Org owners are Kody's org admins: they may pause (never resume) any attached context. */

async function liveContext(caller: ExecutionContextCaller, ref: string) {
	const loaded = await loadVisibleContext(caller, ref)
	if (loaded.row.revoked_at) {
		throw new ExecutionContextError({
			status: 409,
			code: 'context_revoked',
			message: `${loaded.row.name} was revoked.`,
		})
	}
	return loaded
}

async function requireManage(
	caller: ExecutionContextCaller,
	access: ContextAccess,
	what: string,
	options: { orgAdminOf?: string } = {},
) {
	if (
		access.isOperator ||
		canManageContext(access) ||
		(options.orgAdminOf !== undefined &&
			(await orgContextAccess(caller, options.orgAdminOf)).writes)
	)
		return
	throw new ExecutionContextError({
		status: 403,
		code: 'not_granted',
		message: `${what} needs Manage on this context${options.orgAdminOf !== undefined ? ' (or org owner/admin)' : ''}.`,
	})
}

async function pauseView(
	db: D1Database,
	row: ExecutionContextRow,
): Promise<ExecutionContextPause | null> {
	if (!row.paused_at) return null
	const by = row.paused_by_user_id
		? ((await handlesFor(db, [row.paused_by_user_id])).get(
				row.paused_by_user_id,
			) ?? null)
		: null
	return { at: row.paused_at, by, reason: row.pause_reason ?? null }
}

/**
 * Server-side pause (remote "stop"): routing skips the context, queued runs
 * fail, host commands are refused; the daemon stays connected. Org
 * owners/admins may pause as a kill switch but not resume.
 */
export async function pauseContext(
	caller: ExecutionContextCaller,
	ref: string,
	input: { reason?: string | null; cancelRuns?: boolean } = {},
) {
	const { row, access } = await liveContext(caller, ref)
	await requireManage(caller, access, 'Pausing', { orgAdminOf: row.id })
	const reason = input.reason?.trim().slice(0, pauseReasonMax) || null
	const db = caller.env.APP_DB
	const at = row.paused_at ?? new Date().toISOString()
	if (!row.paused_at) {
		await db
			.prepare(
				`UPDATE execution_contexts SET paused_at = ?, paused_by_user_id = ?, pause_reason = ? WHERE id = ?`,
			)
			.bind(at, caller.userId, reason, row.id)
			.run()
	}
	const fresh = (await getExecutionContext(db, row.id)) ?? row
	const paused = await pauseView(db, fresh)
	await withDeadline(
		{ label: 'session.set_paused', timeoutMs: outboundTimeoutMs.durableObject },
		() => sessionStub(caller.env, row.id).setPaused({ paused, name: row.name }),
	)
	let cancelled = 0
	if (input.cancelRuns) {
		const stub = sessionStub(caller.env, row.id)
		for (const lease of await withDeadline(
			{
				label: 'stub.active_leases',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() => stub.activeLeases(),
		)) {
			const result = await withDeadline(
				{ label: 'stub.cancel', timeoutMs: outboundTimeoutMs.durableObject },
				() =>
					stub.cancel({
						runId: lease.runId,
						reason: 'user_cancelled',
					}),
			)
			if (result.cancelled) cancelled += 1
		}
	}
	if (!row.paused_at) {
		await recordContextAudit(caller, row.id, 'paused', {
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
}

export async function resumeContext(
	caller: ExecutionContextCaller,
	ref: string,
) {
	const { row, access } = await liveContext(caller, ref)
	await requireManage(caller, access, 'Resuming')
	const db = caller.env.APP_DB
	if (row.paused_at) {
		await db
			.prepare(
				`UPDATE execution_contexts SET paused_at = NULL, paused_by_user_id = NULL, pause_reason = NULL WHERE id = ?`,
			)
			.bind(row.id)
			.run()
		await recordContextAudit(caller, row.id, 'resumed')
	}
	await withDeadline(
		{ label: 'session.set_paused', timeoutMs: outboundTimeoutMs.durableObject },
		() =>
			sessionStub(caller.env, row.id).setPaused({
				paused: null,
				name: row.name,
			}),
	)
	return {
		id: row.id,
		name: row.name,
		paused: null,
		wasPaused: Boolean(row.paused_at),
	}
}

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

async function daemonControl(
	caller: ExecutionContextCaller,
	row: ExecutionContextRow,
	op: string,
	args: Record<string, unknown> = {},
	timeoutMs?: number,
) {
	const result = await withDeadline(
		{ label: 'session.control', timeoutMs: outboundTimeoutMs.durableObject },
		() =>
			sessionStub(caller.env, row.id).control({
				op,
				args,
				...(timeoutMs ? { timeoutMs } : {}),
			}),
	)
	if ('data' in result) return result.data as Record<string, unknown>
	const failed = result as { code: string; message?: string }
	const code = failed.code as keyof typeof controlErrorText
	throw new ExecutionContextError({
		status: code === 'context_offline' || code === 'daemon_timeout' ? 503 : 409,
		code: (controlErrorText[code]
			? code
			: 'daemon_control_failed') as ExecutionContextErrorCode,
		message:
			controlErrorText[code]?.(row.name) ??
			`${row.name} could not do that: ${failed.message ?? failed.code}.`,
	})
}

/** Live daemon snapshot: state, version, manager, problems, pause. */
export async function daemonStatus(
	caller: ExecutionContextCaller,
	ref: string,
) {
	const { row, access } = await loadVisibleContext(caller, ref)
	const db = caller.env.APP_DB
	const live = await liveStatus(caller.env, row)
	const paused = await pauseView(db, row)
	const detailed =
		access.isOperator ||
		canManageContext(access) ||
		(await orgContextAccess(caller, row.id)).writes
	let daemon: Record<string, unknown> | null = null
	if (detailed && live.status === 'online') {
		daemon = await daemonControl(caller, row, 'status').catch(
			(error: unknown) => {
				// A daemon that drops or times out between the live check and the control call is a known race.
				if (!(error instanceof ExecutionContextError)) throw error
				reportHandledError('daemon-status-control', error)
				return null
			},
		)
		// Like the daemon log, these name host paths and updater output.
		if (daemon && !access.isOperator) {
			const { problems: _problems, updates: _updates, ...shared } = daemon
			daemon = shared
		}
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
}

export async function daemonRestart(
	caller: ExecutionContextCaller,
	ref: string,
) {
	const { row, access } = await liveContext(caller, ref)
	await requireManage(caller, access, 'Restarting the daemon')
	const data = await daemonControl(caller, row, 'restart')
	await recordContextAudit(caller, row.id, 'daemon_restarted')
	return { id: row.id, name: row.name, ...data }
}

export async function daemonUpdate(
	caller: ExecutionContextCaller,
	ref: string,
) {
	const { row, access } = await liveContext(caller, ref)
	await requireManage(caller, access, 'Updating the daemon')
	const data = await daemonControl(caller, row, 'update', {}, 45_000)
	await recordContextAudit(
		caller,
		row.id,
		'daemon_update_checked',
		typeof data.version === 'string' ? { version: data.version } : {},
	)
	return { id: row.id, name: row.name, ...data }
}

function hopRecordingView(row: ExecutionContextRow, now = Date.now()) {
	const expiry = row.hop_recording_expires_at
	return !row.revoked_at && expiry != null && expiry > now
		? {
				enabled: true,
				expiresAt: new Date(expiry).toISOString(),
				remainingMs: expiry - now,
			}
		: { enabled: false, expiresAt: null, remainingMs: 0 }
}

/** Remote config: grant concurrency, operator hop recording, and live auto-update. */
export async function daemonConfig(
	caller: ExecutionContextCaller,
	ref: string,
	input: {
		maxConcurrent?: number
		autoUpdate?: 'on' | 'off'
		hopRecording?: 'on' | 'off'
	},
) {
	const { row, access } = await liveContext(caller, ref)
	await requireManage(caller, access, 'Changing daemon config')
	if (input.hopRecording !== undefined && !access.isOperator) {
		throw new ExecutionContextError({
			status: 403,
			code: 'not_granted',
			message: 'Only the context operator can change hop recording.',
		})
	}
	if (input.maxConcurrent !== undefined) {
		await updateContext(caller, row.id, {
			grant: {
				limits: { maxConcurrent: input.maxConcurrent },
			} as Partial<EcpGrant>,
		})
	}
	let autoUpdate: unknown = undefined
	if (input.autoUpdate) {
		const data = await daemonControl(caller, row, 'auto-update', {
			enabled: input.autoUpdate === 'on',
		})
		autoUpdate = data.autoUpdate ?? input.autoUpdate
		await recordContextAudit(caller, row.id, 'daemon_config_changed', {
			autoUpdate: input.autoUpdate,
		})
	}
	if (input.hopRecording !== undefined) {
		const now = Date.now()
		const expiry =
			input.hopRecording === 'on' ? now + hopRecordingWindowMs : null
		await caller.env.APP_DB.prepare(
			`UPDATE execution_contexts
			 SET hop_recording_expires_at = CASE
			   WHEN ? IS NOT NULL AND hop_recording_expires_at > ? THEN hop_recording_expires_at
			   ELSE ? END
			 WHERE id = ? AND operator_user_id = ? AND revoked_at IS NULL`,
		)
			.bind(expiry, now, expiry, row.id, row.operator_user_id)
			.run()
		await recordContextAudit(caller, row.id, 'daemon_config_changed', {
			hopRecording: input.hopRecording,
		})
	}
	const fresh = (await getExecutionContext(caller.env.APP_DB, row.id)) ?? row
	return {
		id: row.id,
		name: row.name,
		maxConcurrent: parseGrant(fresh).limits.maxConcurrent,
		hopRecording: hopRecordingView(fresh),
		...(autoUpdate !== undefined ? { autoUpdate } : {}),
	}
}

/** Recent daemon log lines: operator only, at most 500. */
export async function daemonLogs(
	caller: ExecutionContextCaller,
	ref: string,
	input: { lines?: number } = {},
) {
	const { row, access } = await liveContext(caller, ref)
	if (!access.isOperator) {
		throw new ExecutionContextError({
			status: 403,
			code: 'not_granted',
			message: `Only ${row.name}'s operator can read its daemon log (it can include host paths and command output).`,
		})
	}
	const lines = Math.max(
		1,
		Math.min(daemonLogLinesMax, Math.floor(input.lines ?? 100)),
	)
	const data = await daemonControl(caller, row, 'logs', { lines })
	const raw: Array<unknown> = Array.isArray(data.lines) ? data.lines : []
	const logLines = raw
		.filter((line): line is string => typeof line === 'string')
		.slice(-lines)
		.map((line) => line.slice(0, 2000))
	await recordContextAudit(caller, row.id, 'daemon_logs_read', {
		lines: logLines.length,
	})
	return { id: row.id, name: row.name, lines: logLines }
}
