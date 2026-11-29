import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	callCapabilityAsWebsite,
	websiteCapabilityContext,
} from '#app/website-capability.ts'
import { isMcpCallerError } from '#mcp/caller-error.ts'
import { resolvePersonId } from '#mcp/capabilities/access/shared.ts'
import { getStaticRegistry } from '#mcp/capabilities/registry.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { isFeatureEnabled } from '#worker/feature-flags/service.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import {
	getOrgBySlug,
	listOrgsForPerson,
	loadOrgBindingForSlug,
	type OrgBinding,
} from '#worker/orgs/repo.ts'
import { listTeams } from '#worker/orgs/org-teams-list.ts'
import { isProfilesEnabledFor } from '#worker/profiles/flag.ts'
import { listGrantableProfiles } from '#worker/profiles/package-grants.ts'
import type { AutomationExecutionSettingView } from '#universal/automation-execution.ts'
import { executionContextsFlagKey } from '#universal/feature-flags/registry.ts'
import {
	type ExecutionChain,
	type ExecutionChainEntry,
	type ExecutionChainEntryInput,
	type ExecutionContextAuditPage,
	type ExecutionContextListItem,
	type ExecutionContextMachineAccess,
	type ExecutionContextMachineAccessEntry,
	type ExecutionContextShellUse,
	type ExecutionContextRun,
	type ExecutionContextRunPage,
	type ExecutionContextShareGrant,
	type ExecutionContextSharing,
	type ExecutionContextsPageData,
	type ExecutionContextUnutilized,
	chainEntryInputs,
	executionContextListMaxLimit,
	isUnusableReason,
	normalizeChain,
	visibleContexts,
} from '#universal/execution-contexts.ts'

type AppUser = NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>

/**
 * The capabilities the website calls. If any name is missing from the
 * registry, the page renders its feature-off view.
 */
export const executionContextCapabilityNames = {
	list: 'executionContextList',
	get: 'executionContextGet',
	optIn: 'executionContextOptIn',
	optOut: 'executionContextOptOut',
	update: 'executionContextUpdate',
	delete: 'executionContextDelete',
	chainGet: 'executionChainGet',
	chainSet: 'executionChainSet',
	runList: 'executionContextRunList',
	runCancel: 'executionContextRunCancel',
	auditList: 'executionContextAuditList',
	shareList: 'executionContextShareList',
	shareSet: 'executionContextShareSet',
	shareRemove: 'executionContextShareRemove',
	machineAccessList: 'executionContextMachineAccessList',
	shellSuggestions: 'executionContextShellSuggestions',
	machineAccessGrant: 'executionContextMachineAccessGrant',
	machineAccessRevoke: 'executionContextMachineAccessRevoke',
	attach: 'executionContextAttach',
	sharePreview: 'executionContextSharePreview',
	noticeDismiss: 'executionContextNoticeDismiss',
	automationGet: 'automationExecutionGet',
	automationSet: 'automationExecutionSet',
	pause: 'executionContextPause',
	resume: 'executionContextResume',
	daemonStatus: 'executionContextDaemonStatus',
	daemonRestart: 'executionContextDaemonRestart',
	daemonUpdate: 'executionContextDaemonUpdate',
	daemonConfig: 'executionContextDaemonConfig',
	daemonLogs: 'executionContextDaemonLogs',
} as const

type CapabilityName =
	(typeof executionContextCapabilityNames)[keyof typeof executionContextCapabilityNames]

export type ExecutionContextsScope = {
	ctx: CapabilityContext
	org: OrgBinding['org']
	personal: boolean
	binding: OrgBinding
}

/** A structured failure from a capability or route: `{ error, ...fields }`. */
export type ExecutionContextFailure = {
	ok: false
	error: string
	message: string
	status?: number
	current?: ExecutionChain
	contextId?: string
	reason?: string
	max?: number
}

export class ExecutionContextsUnavailableError extends Error {
	constructor() {
		super('Execution contexts are not available.')
		this.name = 'ExecutionContextsUnavailableError'
	}
}

export const loadExecutionContextsScope = Effect.fn(
	'execution-contexts.loadExecutionContextsScope',
)(function* (input: {
	env: Env
	request: Request
	user: AppUser
	orgSlug: string
}): Effect.fn.Return<ExecutionContextsScope | null, unknown> {
	const binding = yield* legacy(
		'execution-contexts.loadExecutionContextsScope.loadOrgBindingForSlug',
		() =>
			loadOrgBindingForSlug(
				input.env.APP_DB,
				input.user.mcpUser.userId,
				input.orgSlug,
			),
	)
	if (!binding) return null
	return {
		ctx: websiteCapabilityContext({ ...input, orgBinding: binding }),
		org: binding.org,
		personal: yield* legacy(
			'execution-contexts.loadExecutionContextsScope.isPersonalOrg',
			() => isPersonalOrg(input.env.APP_DB, binding.org.id),
		),
		binding,
	}
})

export const executionContextsCapabilitiesAvailable = Effect.fn(
	'execution-contexts.executionContextsCapabilitiesAvailable',
)(function* () {
	const registry = yield* legacy(
		'execution-contexts.executionContextsCapabilitiesAvailable.getStaticRegistry',
		() => getStaticRegistry(),
	)
	return Object.values(executionContextCapabilityNames).every(
		(name) => name in registry.capabilityMap,
	)
})

const callCapability = Effect.fn('execution-contexts.callCapability')(
	function* (
		scope: ExecutionContextsScope,
		name: CapabilityName,
		args: Record<string, unknown>,
	): Effect.fn.Return<Record<string, unknown>, unknown> {
		const registry = yield* legacy(
			'execution-contexts.callCapability.getStaticRegistry',
			() => getStaticRegistry(),
		)
		const capability = registry.capabilityMap[name]
		if (!capability)
			return yield* Effect.fail(new ExecutionContextsUnavailableError())
		const result = yield* legacy(
			'execution-contexts.callCapability.callCapabilityAsWebsite',
			() => callCapabilityAsWebsite(scope.ctx, capability, args),
		)
		return result && typeof result === 'object'
			? (result as Record<string, unknown>)
			: {}
	},
)

function record(value: unknown): Record<string, unknown> | null {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null
}

/**
 * Normalize a thrown capability error into `{ error, ...fields }`. The API
 * contract carries codes as `error` (`chain_changed`) with extra fields
 * (`current`, `contextId`, `reason`, `max`); authorization denials carry
 * `code` (`credential_scope`, `not_granted`).
 */
export function readExecutionContextFailure(
	error: unknown,
): ExecutionContextFailure | null {
	if (error instanceof ExecutionContextsUnavailableError) {
		return { ok: false, error: 'feature_disabled', message: error.message }
	}
	const value = record(error)
	if (!value) return null
	const details = record(value.details) ?? record(value.body) ?? {}
	const nested = record(details.error)
	const code =
		(typeof value.error === 'string' && value.error) ||
		(typeof details.error === 'string' && details.error) ||
		(nested && typeof nested.code === 'string' && nested.code) ||
		(typeof value.code === 'string' && value.code) ||
		(typeof details.code === 'string' && details.code) ||
		null
	if (!code) return null
	const rawMessage =
		error instanceof Error
			? error.message
			: typeof value.message === 'string'
				? value.message
				: code
	const message = rawMessage.endsWith(` (${code})`)
		? rawMessage.slice(0, -(code.length + 3))
		: rawMessage
	const fields = { ...details, ...nested, ...value }
	const string = (key: string) =>
		typeof fields[key] === 'string' ? (fields[key] as string) : undefined
	const contextId = string('contextId')
	const reason = string('reason')
	return {
		ok: false,
		error: code,
		message,
		...(typeof value.status === 'number' ? { status: value.status } : {}),
		...(fields.current ? { current: parseChain(fields.current) } : {}),
		...(contextId ? { contextId } : {}),
		...(reason ? { reason } : {}),
		...(typeof fields.max === 'number' ? { max: fields.max } : {}),
	}
}

/** Like `readExecutionContextFailure`, plus plain caller errors such as an unknown username. */
export function readCapabilityFailure(
	error: unknown,
): ExecutionContextFailure | null {
	const failure = readExecutionContextFailure(error)
	if (failure) return failure
	if (isMcpCallerError(error) && error instanceof Error) {
		return { ok: false, error: 'invalid_input', message: error.message }
	}
	return null
}

export function parseChain(value: unknown): ExecutionChain {
	const chain = record(value) ?? {}
	const entries = Array.isArray(chain.entries)
		? chain.entries
		: [{ kind: 'cloud' }]
	const updatedBy = record(chain.updatedBy)
	return {
		entries: normalizeChain(
			entries.flatMap((entry): Array<ExecutionChainEntry> => {
				const item = record(entry)
				if (!item) return []
				if (item.kind === 'cloud') return [{ kind: 'cloud' }]
				if (item.kind !== 'context' || typeof item.id !== 'string') return []
				return [
					{
						kind: 'context',
						id: item.id,
						usable: item.usable !== false,
						...(isUnusableReason(item.unusableReason)
							? { unusableReason: item.unusableReason }
							: {}),
					},
				]
			}),
		),
		strict:
			typeof chain.strict === 'boolean'
				? chain.strict
				: !entries.some((entry) => record(entry)?.kind === 'cloud'),
		updatedAt: typeof chain.updatedAt === 'string' ? chain.updatedAt : null,
		updatedBy:
			updatedBy && typeof updatedBy.label === 'string'
				? {
						kind: updatedBy.kind === 'agent' ? 'agent' : 'user',
						label: updatedBy.label,
					}
				: null,
	}
}

function parseUnutilized(value: unknown): ExecutionContextUnutilized | null {
	const unutilized = record(value)
	if (
		!unutilized ||
		typeof unutilized.count !== 'number' ||
		unutilized.count <= 0
	)
		return null
	return unutilized as ExecutionContextUnutilized
}

function text(value: unknown, fallback: string) {
	return typeof value === 'string' && value.length > 0 ? value : fallback
}

function cursorText(value: unknown) {
	if (typeof value === 'number' && Number.isFinite(value)) return String(value)
	return typeof value === 'string' && value.length > 0 ? value : null
}

/** Deleted handles and org slugs arrive as `null`; the page needs text. */
export function normalizeContext(
	value: unknown,
): ExecutionContextListItem | null {
	const item = record(value)
	if (!item || typeof item.id !== 'string') return null
	const ownerOrg = record(item.ownerOrg) ?? {}
	const operator = record(item.operator) ?? {}
	const registeredBy = record(item.registeredBy)
	const client = record(item.client)
	const sharing = record(item.sharing)
	const context = {
		...item,
		name: text(item.name, item.id),
		ownerOrg: { id: text(ownerOrg.id, ''), slug: text(ownerOrg.slug, '') },
		operator: { handle: text(operator.handle, 'deleted user') },
		...(registeredBy
			? { registeredBy: { handle: text(registeredBy.handle, 'deleted user') } }
			: {}),
		client:
			client && (client.name || client.version)
				? {
						name: text(client.name, 'unknown'),
						version: text(client.version, ''),
						latestVersion:
							typeof client.latestVersion === 'string'
								? client.latestVersion
								: null,
						outdated: client.outdated === true,
					}
				: null,
	} as ExecutionContextListItem
	if (sharing) context.sharing = readSharing(sharing)
	else delete context.sharing
	return context
}

function readContexts(result: Record<string, unknown>) {
	const list = result.contexts ?? result.items ?? result.executionContexts
	return Array.isArray(list)
		? list.flatMap((item) => normalizeContext(item) ?? [])
		: []
}

function readContext(result: Record<string, unknown>) {
	return normalizeContext(
		record(result.context) ?? (typeof result.id === 'string' ? result : null),
	)
}

export function normalizeRun(value: unknown): ExecutionContextRun | null {
	const row = record(value)
	if (!row || typeof row.runId !== 'string') return null
	const requester = record(row.requester) ?? {}
	const fallback = record(row.fallback)
	return {
		runId: row.runId,
		requester: {
			...(typeof requester.userId === 'string'
				? { userId: requester.userId }
				: {}),
			handle: text(requester.handle, 'deleted user'),
		},
		...(typeof row.runOrgId === 'string' ? { runOrgId: row.runOrgId } : {}),
		dispatchedAt: text(row.dispatchedAt, ''),
		startedAt: typeof row.startedAt === 'string' ? row.startedAt : null,
		endedAt: typeof row.endedAt === 'string' ? row.endedAt : null,
		durationMs: typeof row.durationMs === 'number' ? row.durationMs : null,
		outcome: (typeof row.outcome === 'string'
			? row.outcome
			: null) as ExecutionContextRun['outcome'],
		cancelReason:
			typeof row.cancelReason === 'string' ? row.cancelReason : null,
		failureReason:
			typeof row.failureReason === 'string' ? row.failureReason : null,
		errorSummary:
			typeof row.errorSummary === 'string' ? row.errorSummary : null,
		fallback: fallback
			? {
					position:
						typeof fallback.position === 'number' ? fallback.position : 0,
					...(typeof fallback.ranOn === 'string'
						? { ranOn: fallback.ranOn }
						: {}),
				}
			: null,
	}
}

/** Audit rows: `{ id, at, event, actor: { userId, handle } | null, detail }`. */
export function normalizeAuditEvent(
	value: unknown,
): ExecutionContextAuditPage['events'][number] | null {
	const row = record(value)
	if (!row) return null
	const action = text(row.event ?? row.action, '')
	if (!action) return null
	const actor = record(row.actor)
	const detail = row.detail
	return {
		id: String(row.id ?? `${action}:${String(row.at)}`),
		action,
		actor: actor
			? { label: text(actor.handle ?? actor.label, 'deleted user') }
			: null,
		at: text(row.at, ''),
		detail:
			typeof detail === 'string'
				? detail
				: record(detail)
					? JSON.stringify(detail)
					: null,
	}
}

export const loadExecutionContextsPageData = Effect.fn(
	'execution-contexts.loadExecutionContextsPageData',
)(function* (input: {
	env: Env
	request: Request
	user: AppUser
	orgSlug: string
	contextId: string | null
	cursor: string | null
}): Effect.fn.Return<ExecutionContextsPageData | { notFound: true }, unknown> {
	const { env, user } = input
	const pageOrg = yield* legacy(
		'execution-contexts.loadExecutionContextsPageData.getOrgBySlug',
		() => getOrgBySlug(env.APP_DB, input.orgSlug),
	)
	const enabled =
		(yield* legacy(
			'execution-contexts.loadExecutionContextsPageData.isFeatureEnabled',
			() =>
				isFeatureEnabled(
					env.APP_DB,
					executionContextsFlagKey,
					user.userId,
					pageOrg ? { orgId: pageOrg.id } : null,
				),
		)) && (yield* executionContextsCapabilitiesAvailable())
	if (!enabled) return { enabled: false as const, orgSlug: input.orgSlug }
	const scope = yield* loadExecutionContextsScope(input)
	if (!scope) return { notFound: true as const }
	return yield* Effect.gen(function* () {
		const [
			listResult,
			chainResult,
			selectedResult,
			teams,
			orgs,
			machineAccess,
		] = yield* Effect.all(
			[
				callCapability(
					scope,
					executionContextCapabilityNames.list,
					input.cursor ? { cursor: input.cursor } : {},
				),
				callCapability(scope, executionContextCapabilityNames.chainGet, {}),
				input.contextId
					? callCapability(scope, executionContextCapabilityNames.get, {
							id: input.contextId,
						}).pipe(
							Effect.catch(
								Effect.fnUntraced(function* (error: unknown) {
									const failure = readExecutionContextFailure(error)
									if (failure?.error === 'not_found' || failure?.status === 404)
										return null
									return yield* Effect.fail(error)
								}),
							),
						)
					: Effect.succeed(null),
				scope.personal || scope.binding.role == null
					? Effect.succeed([])
					: legacy(
							'execution-contexts.loadExecutionContextsPageData.listTeams',
							() => listTeams(env.APP_DB, scope.org.id),
						),
				legacy(
					'execution-contexts.loadExecutionContextsPageData.listOrgsForPerson',
					() => listOrgsForPerson(env.APP_DB, user.mcpUser.userId),
				),
				input.contextId
					? loadMachineAccess(scope, input.contextId)
					: Effect.succeed(null),
			],
			{ concurrency: 'unbounded' },
		)
		const orgSlug = scope.org.slug ?? input.orgSlug
		const contexts = visibleContexts(
			readContexts(listResult),
			yield* Clock.currentTimeMillis,
		)
		const selected = selectedResult ? readContext(selectedResult) : null
		if (selected && machineAccess) selected.machineAccess = machineAccess
		const chain = parseChain(record(chainResult.chain) ?? chainResult)
		const listed = new Set(contexts.map((context) => context.id))
		const missingEntries = normalizeChain(chain.entries).filter(
			(entry): entry is Extract<ExecutionChainEntry, { kind: 'context' }> =>
				entry.kind === 'context' && !listed.has(entry.id),
		)
		const chainContexts = (yield* Effect.forEach(
			missingEntries,
			(entry) =>
				entry.id === selected?.id
					? Effect.succeed(selected)
					: callCapability(scope, executionContextCapabilityNames.get, {
							id: entry.id,
						}).pipe(
							Effect.map(readContext),
							Effect.catch(() => Effect.succeed(null)),
						),
			{ concurrency: 'unbounded' },
		)).filter((context) => context !== null)
		if (selected?.openShell) {
			const use = yield* loadShellUse(scope, selected.id)
			if (use) selected.openShell.use = use
		}
		return {
			enabled: true as const,
			orgSlug,
			personalOrg: scope.personal,
			teams: teams.map((team) => ({
				slug: team.slug,
				name: team.name,
				orgSlug,
			})),
			attachableOrgs: orgs
				.filter(
					(org) =>
						org.id !== scope.org.id &&
						(org.role === 'owner' || org.role === 'admin'),
				)
				.map((org) => ({ slug: org.slug })),
			contexts: selected
				? contexts.map((context) =>
						context.id === selected.id ? { ...context, ...selected } : context,
					)
				: contexts,
			cursor: input.cursor,
			nextCursor:
				typeof listResult.nextCursor === 'string'
					? listResult.nextCursor
					: null,
			chain,
			chainContexts,
			unutilized:
				parseUnutilized(listResult.unutilized) ??
				parseUnutilized(chainResult.unutilized),
			selected,
			selectedMissing:
				input.contextId !== null &&
				!selected &&
				!contexts.some((context) => context.id === input.contextId),
		}
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				if (readExecutionContextFailure(error)?.error === 'feature_disabled') {
					return { enabled: false as const, orgSlug: input.orgSlug }
				}
				return yield* Effect.fail(error)
			}),
		),
	)
})

type ScopedInput = {
	env: Env
	request: Request
	user: AppUser
	orgSlug: string
}

const runScoped = Effect.fn('execution-contexts.runScoped')(function* <T>(
	input: ScopedInput,
	run: (scope: ExecutionContextsScope) => Effect.Effect<T, unknown>,
): Effect.fn.Return<T | ExecutionContextFailure, unknown> {
	const scope = yield* loadExecutionContextsScope(input)
	if (!scope)
		return {
			ok: false as const,
			error: 'not_found' as const,
			message: 'Organization not found.',
		}
	return yield* Effect.gen(function* () {
		return yield* run(scope)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				const failure = readCapabilityFailure(error)
				if (failure) return failure
				return yield* Effect.fail(error)
			}),
		),
	)
})

/** Attach the caller's context (seen from its owner org) to another org they belong to. */
export const attachExecutionContextForUser = Effect.fn(
	'execution-contexts.attachExecutionContextForUser',
)(function* (
	input: ScopedInput & { contextId: string; targetOrgSlug: string },
) {
	const target = yield* loadExecutionContextsScope({
		...input,
		orgSlug: input.targetOrgSlug,
	})
	if (!target || target.personal)
		return {
			ok: false as const,
			error: 'not_found' as const,
			message: 'Organization not found.',
		}
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			yield* callCapability(scope, executionContextCapabilityNames.attach, {
				id: input.contextId,
				org_id: target.org.id,
			})
			return { ok: true as const }
		}),
	)
})

export const optIntoExecutionContextForUser = Effect.fn(
	'execution-contexts.optIntoExecutionContextForUser',
)(function* (input: ScopedInput & { contextId: string }) {
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			const result = yield* callCapability(
				scope,
				executionContextCapabilityNames.optIn,
				{ id: input.contextId },
			)
			return {
				ok: true as const,
				optedIn: result.optedIn !== false,
				usable: result.usable !== false,
			}
		}),
	)
})

export const deleteExecutionContextForUser = Effect.fn(
	'execution-contexts.deleteExecutionContextForUser',
)(function* (input: ScopedInput & { contextId: string }) {
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			const result = yield* callCapability(
				scope,
				executionContextCapabilityNames.delete,
				{ id: input.contextId },
			)
			return { ok: true as const, deleted: result.deleted === true }
		}),
	)
})

export const optOutOfExecutionContextForUser = Effect.fn(
	'execution-contexts.optOutOfExecutionContextForUser',
)(function* (input: ScopedInput & { contextId: string }) {
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			const result = yield* callCapability(
				scope,
				executionContextCapabilityNames.optOut,
				{ id: input.contextId },
			)
			return {
				ok: true as const,
				optedIn: false as const,
				chainChanged: result.chainChanged === true,
				chain: result.chain ? parseChain(result.chain) : null,
			}
		}),
	)
})

/** Turning host commands on is machine-only (ADR 0093); off works here. */
export const turnOffExecutionContextCommandsForUser = Effect.fn(
	'execution-contexts.turnOffExecutionContextCommandsForUser',
)(function* (input: ScopedInput & { contextId: string }) {
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			yield* callCapability(scope, executionContextCapabilityNames.update, {
				id: input.contextId,
				grant: { commands: { enabled: false } },
			})
			return { ok: true as const }
		}),
	)
})

export type ExecutionContextDaemonAction =
	| 'pause'
	| 'resume'
	| 'restart'
	| 'update'
	| 'logs'

/** Daemon card actions: server-side pause/resume and live restart/update. */
export const runExecutionContextDaemonActionForUser = Effect.fn(
	'execution-contexts.runExecutionContextDaemonActionForUser',
)(function* (
	input: ScopedInput & {
		contextId: string
		action: ExecutionContextDaemonAction
		reason?: string
	},
) {
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			const name = {
				pause: executionContextCapabilityNames.pause,
				resume: executionContextCapabilityNames.resume,
				restart: executionContextCapabilityNames.daemonRestart,
				update: executionContextCapabilityNames.daemonUpdate,
				logs: executionContextCapabilityNames.daemonLogs,
			}[input.action]
			const result = yield* callCapability(scope, name, {
				id: input.contextId,
				...(input.action === 'pause' && input.reason
					? { reason: input.reason }
					: {}),
				...(input.action === 'logs' ? { lines: 200 } : {}),
			})
			return {
				ok: true as const,
				lines: Array.isArray(result.lines)
					? result.lines.filter(
							(line): line is string => typeof line === 'string',
						)
					: null,
				message:
					typeof result.message === 'string'
						? result.message
						: typeof result.note === 'string'
							? result.note
							: null,
			}
		}),
	)
})

export const dismissExecutionContextNoticeForUser = Effect.fn(
	'execution-contexts.dismissExecutionContextNoticeForUser',
)(function* (input: ScopedInput & { contextId: string; fingerprint: string }) {
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			yield* callCapability(
				scope,
				executionContextCapabilityNames.noticeDismiss,
				{
					id: input.contextId,
					fingerprint: input.fingerprint,
				},
			)
			return { ok: true as const }
		}),
	)
})

export const previewExecutionContextShareForUser = Effect.fn(
	'execution-contexts.previewExecutionContextShareForUser',
)(function* (
	input: ScopedInput & {
		contextId: string
		subject:
			| { kind: 'user'; username: string }
			| { kind: 'team'; slug: string }
			| { kind: 'org' }
	},
) {
	const { subject } = input
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			const result = yield* callCapability(
				scope,
				executionContextCapabilityNames.sharePreview,
				{
					id: input.contextId,
					...(subject.kind === 'user'
						? { username: subject.username.replace(/^@/, '') }
						: subject.kind === 'team'
							? { team_slug: subject.slug }
							: { all_members: true }),
				},
			)
			const people = Array.isArray(result.people) ? result.people : []
			return {
				ok: true as const,
				excessCount: people.reduce(
					(total: number, person: { excess?: Array<unknown> }) =>
						total + (Array.isArray(person.excess) ? person.excess.length : 0),
					typeof result.unchecked === 'number' ? result.unchecked : 0,
				),
				people: people.length,
			}
		}),
	)
})

export const setExecutionChainForUser = Effect.fn(
	'execution-contexts.setExecutionChainForUser',
)(function* (
	input: ScopedInput & {
		entries: Array<ExecutionChainEntryInput>
		strict: boolean
		ifMatch: string | null
	},
) {
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			const result = yield* callCapability(
				scope,
				executionContextCapabilityNames.chainSet,
				{
					entries: chainEntryInputs(normalizeChain(input.entries)),
					strict: input.strict,
					ifMatch: input.ifMatch,
				},
			)
			return {
				ok: true as const,
				chain: parseChain(record(result.chain) ?? result),
				unutilized: parseUnutilized(result.unutilized),
			}
		}),
	)
})

export const listExecutionContextRunsForUser = Effect.fn(
	'execution-contexts.listExecutionContextRunsForUser',
)(function* (
	input: ScopedInput & {
		contextId: string
		cursor?: string
		requester?: string
		outcome?: string
	},
) {
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			// Run history filters on user ids; people type the handle they see.
			const requester = input.requester
				? yield* legacy(
						'execution-contexts.listExecutionContextRunsForUser.resolvePersonId',
						() =>
							resolvePersonId(input.env.APP_DB, {
								username: input.requester!.trim().replace(/^@/, ''),
							}),
					)
				: undefined
			const result = yield* callCapability(
				scope,
				executionContextCapabilityNames.runList,
				{
					id: input.contextId,
					limit: 20,
					...(input.cursor ? { cursor: input.cursor } : {}),
					...(requester ? { requester } : {}),
					...(input.outcome ? { outcome: input.outcome } : {}),
				},
			)
			const page: ExecutionContextRunPage = {
				runs: Array.isArray(result.runs)
					? result.runs.flatMap((run) => normalizeRun(run) ?? [])
					: [],
				nextCursor: cursorText(result.nextCursor),
				scope: result.scope === 'all' ? 'all' : 'own',
			}
			return { ok: true as const, page }
		}),
	)
})

export const cancelExecutionContextRunForUser = Effect.fn(
	'execution-contexts.cancelExecutionContextRunForUser',
)(function* (input: ScopedInput & { contextId: string; runId: string }) {
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			const result = yield* callCapability(
				scope,
				executionContextCapabilityNames.runCancel,
				{ id: input.contextId, run_id: input.runId },
			)
			return {
				ok: true as const,
				cancelled: result.cancelled === true,
				state: typeof result.state === 'string' ? result.state : null,
			}
		}),
	)
})

export const listExecutionContextAuditForUser = Effect.fn(
	'execution-contexts.listExecutionContextAuditForUser',
)(function* (input: ScopedInput & { contextId: string; cursor?: string }) {
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			const result = yield* callCapability(
				scope,
				executionContextCapabilityNames.auditList,
				{
					id: input.contextId,
					limit: 20,
					...(input.cursor ? { cursor: input.cursor } : {}),
				},
			)
			const page: ExecutionContextAuditPage = {
				events: Array.isArray(result.events)
					? result.events.flatMap((event) => normalizeAuditEvent(event) ?? [])
					: [],
				nextCursor: cursorText(result.nextCursor),
			}
			return { ok: true as const, page }
		}),
	)
})

function normalizeShareGrant(
	value: unknown,
): ExecutionContextShareGrant | null {
	const grant = record(value)
	const subject = record(grant?.subject)
	if (!grant || !subject || typeof grant.grantId !== 'string') return null
	const preset =
		grant.preset === 'contribute' || grant.preset === 'manage'
			? grant.preset
			: 'use'
	return {
		grantId: grant.grantId,
		...(typeof grant.orgSlug === 'string' ? { orgSlug: grant.orgSlug } : {}),
		subject:
			subject.kind === 'team'
				? {
						kind: 'team',
						slug: text(subject.slug, 'deleted team'),
						...(typeof subject.name === 'string' ? { name: subject.name } : {}),
					}
				: {
						kind: 'user',
						handle: text(subject.handle, 'deleted user'),
						...(subject.outside === true ? { outside: true } : {}),
					},
		preset,
		...(grant.commands === true ? { commands: true } : {}),
	}
}

function readSharing(result: Record<string, unknown>): ExecutionContextSharing {
	const sharing = record(result.sharing) ?? result
	const roster = record(sharing.accessRoster)
	return {
		level:
			sharing.level === 'people' ||
			sharing.level === 'team' ||
			sharing.level === 'org'
				? sharing.level
				: 'only_me',
		grants: Array.isArray(sharing.grants)
			? sharing.grants.flatMap((grant) => normalizeShareGrant(grant) ?? [])
			: [],
		attachedOrgs: Array.isArray(sharing.attachedOrgs)
			? (sharing.attachedOrgs as ExecutionContextSharing['attachedOrgs'])
			: [],
		allMembers: sharing.allMembers === true,
		...(roster
			? {
					accessRoster: roster as ExecutionContextSharing['accessRoster'],
				}
			: {}),
	}
}

export const setExecutionContextShareForUser = Effect.fn(
	'execution-contexts.setExecutionContextShareForUser',
)(function* (
	input: ScopedInput & {
		contextId: string
		subject:
			| { kind: 'user'; username: string }
			| { kind: 'team'; slug: string }
			| { kind: 'org'; enabled?: boolean }
		preset: 'use' | 'contribute' | 'manage'
	},
) {
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			const result = yield* callCapability(
				scope,
				executionContextCapabilityNames.shareSet,
				{
					id: input.contextId,
					...(input.subject.kind === 'user'
						? { username: input.subject.username.replace(/^@/, '') }
						: input.subject.kind === 'team'
							? { team_slug: input.subject.slug }
							: { all_members: input.subject.enabled ?? true }),
					preset: input.preset,
				},
			)
			return {
				ok: true as const,
				sharing: readSharing(result),
				notice: typeof result.notice === 'string' ? result.notice : null,
			}
		}),
	)
})

export const removeExecutionContextShareForUser = Effect.fn(
	'execution-contexts.removeExecutionContextShareForUser',
)(function* (input: ScopedInput & { contextId: string; grantId: string }) {
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			const result = yield* callCapability(
				scope,
				executionContextCapabilityNames.shareRemove,
				{ id: input.contextId, grant_id: input.grantId },
			)
			return { ok: true as const, sharing: readSharing(result) }
		}),
	)
})

function normalizeMachineAccessEntry(
	value: unknown,
): ExecutionContextMachineAccessEntry | null {
	const entry = record(value)
	if (!entry || typeof entry.id !== 'string' || typeof entry.name !== 'string')
		return null
	if (
		entry.kind !== 'shell' &&
		entry.kind !== 'command' &&
		entry.kind !== 'lan' &&
		entry.kind !== 'fs'
	)
		return null
	return {
		id: entry.id,
		kind: entry.kind,
		name: entry.name,
		description:
			typeof entry.description === 'string' && entry.description
				? entry.description
				: null,
		shareable: entry.shareable === true,
		...(Array.isArray(entry.allowedPackages)
			? {
					allowedPackages: (
						entry.allowedPackages as Array<{ id: string; name: string }>
					).filter(
						(item) =>
							typeof item?.id === 'string' && typeof item.name === 'string',
					),
				}
			: {}),
		grants: Array.isArray(entry.grants)
			? (entry.grants as ExecutionContextMachineAccessEntry['grants']).filter(
					(grant) =>
						typeof grant?.grantId === 'string' && record(grant.subject),
				)
			: [],
	}
}

const readMachineAccess = Effect.fn('execution-contexts.readMachineAccess')(
	function* (
		scope: ExecutionContextsScope,
		result: Record<string, unknown>,
	): Effect.fn.Return<ExecutionContextMachineAccess, unknown> {
		const db = scope.ctx.env.APP_DB
		const viewerId = scope.ctx.callerContext.request?.actor?.userId ?? null
		const profiles =
			viewerId &&
			(yield* legacy(
				'execution-contexts.readMachineAccess.isProfilesEnabledFor',
				() => isProfilesEnabledFor(db, viewerId, scope.org.id),
			))
				? yield* legacy(
						'execution-contexts.readMachineAccess.listGrantableProfiles',
						() =>
							listGrantableProfiles({
								db,
								orgId: scope.org.id,
								actingUserId: viewerId,
							}),
					)
				: []
		return {
			canGrant: result.canGrant === true,
			capabilities: Array.isArray(result.capabilities)
				? result.capabilities.flatMap(
						(entry) => normalizeMachineAccessEntry(entry) ?? [],
					)
				: [],
			profiles: profiles.map((profile) => ({
				id: profile.id,
				name: profile.name,
			})),
		}
	},
)

/** Null when the machine is not shared with the viewer, or is gone. */
const loadMachineAccess = Effect.fn('execution-contexts.loadMachineAccess')(
	function* (
		scope: ExecutionContextsScope,
		contextId: string,
	): Effect.fn.Return<ExecutionContextMachineAccess | null, unknown> {
		return yield* Effect.gen(function* () {
			return yield* Effect.gen(function* () {
				const argument1 = yield* callCapability(
					scope,
					executionContextCapabilityNames.machineAccessList,
					{ id: contextId },
				)
				return yield* readMachineAccess(scope, argument1)
			})
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					const failure = readExecutionContextFailure(error)
					if (failure?.status === 403 || failure?.status === 404) return null
					return yield* Effect.fail(error)
				}),
			),
		)
	},
)

/** Null when it cannot be read; the notice still shows without it. */
const loadShellUse = Effect.fn('execution-contexts.loadShellUse')(function* (
	scope: ExecutionContextsScope,
	contextId: string,
): Effect.fn.Return<ExecutionContextShellUse | null, unknown> {
	return yield* Effect.gen(function* () {
		const result = yield* callCapability(
			scope,
			executionContextCapabilityNames.shellSuggestions,
			{ id: contextId },
		)
		const count = (value: unknown) => (typeof value === 'number' ? value : 0)
		const rows = (value: unknown): Array<Record<string, unknown>> =>
			Array.isArray(value)
				? value.flatMap((entry) => {
						const row = record(entry)
						return row ? [row] : []
					})
				: []
		return {
			commands: count(result.commands),
			more: result.more === true,
			adHocCommands: count(result.adHocCommands),
			packages: rows(result.packages).flatMap((entry) =>
				typeof entry.id === 'string'
					? {
							id: entry.id,
							name: typeof entry.name === 'string' ? entry.name : entry.id,
							commands: count(entry.commands),
						}
					: [],
			),
			programs: rows(result.programs).flatMap((entry) =>
				typeof entry.program === 'string'
					? {
							program: entry.program,
							commands: count(entry.commands),
							needShell: count(entry.needShell),
						}
					: [],
			),
			morePrograms: count(result.morePrograms),
		}
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				return null
			}),
		),
	)
})

export type MachineAccessGrantSubject =
	| { kind: 'user'; username: string }
	| { kind: 'team'; slug: string }
	| { kind: 'org' }
	| { kind: 'profile'; profileId: string }

export const grantExecutionContextMachineAccessForUser = Effect.fn(
	'execution-contexts.grantExecutionContextMachineAccessForUser',
)(function* (
	input: ScopedInput & {
		contextId: string
		capability: { kind: 'command' | 'lan'; name: string }
		subject: MachineAccessGrantSubject
	},
) {
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			const { subject } = input
			const result = yield* callCapability(
				scope,
				executionContextCapabilityNames.machineAccessGrant,
				{
					id: input.contextId,
					kind: input.capability.kind,
					name: input.capability.name,
					...(subject.kind === 'user'
						? { username: subject.username.replace(/^@/, '') }
						: subject.kind === 'team'
							? { team_slug: subject.slug }
							: subject.kind === 'profile'
								? { profile_id: subject.profileId }
								: { everyone: true }),
				},
			)
			return {
				ok: true as const,
				machineAccess: yield* readMachineAccess(scope, result),
			}
		}),
	)
})

export const revokeExecutionContextMachineAccessForUser = Effect.fn(
	'execution-contexts.revokeExecutionContextMachineAccessForUser',
)(function* (input: ScopedInput & { contextId: string; grantId: string }) {
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			const result = yield* callCapability(
				scope,
				executionContextCapabilityNames.machineAccessRevoke,
				{ id: input.contextId, grant_id: input.grantId },
			)
			return {
				ok: true as const,
				machineAccess: yield* readMachineAccess(scope, result),
			}
		}),
	)
})

export type AutomationExecutionTargetInput = {
	kind: 'job' | 'webhook' | 'subscription'
	jobId?: string | undefined
	packageId?: string | undefined
	name?: string | undefined
}

function automationTargetArgs(target: AutomationExecutionTargetInput) {
	return {
		kind: target.kind,
		...(target.jobId ? { jobId: target.jobId } : {}),
		...(target.packageId ? { packageId: target.packageId } : {}),
		...(target.name ? { name: target.name } : {}),
	}
}

export const getAutomationExecutionForUser = Effect.fn(
	'execution-contexts.getAutomationExecutionForUser',
)(function* (input: ScopedInput & { target: AutomationExecutionTargetInput }) {
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			return {
				ok: true as const,
				setting: (yield* callCapability(
					scope,
					executionContextCapabilityNames.automationGet,
					automationTargetArgs(input.target),
				)) as AutomationExecutionSettingView,
				contexts: yield* listContextChoices(scope),
			}
		}),
	)
})

/** Every visible context as a picker choice, following list pages. */
const listContextChoices = Effect.fn('execution-contexts.listContextChoices')(
	function* (scope: ExecutionContextsScope) {
		const choices: Array<{ id: string; name: string }> = []
		let cursor: string | null = null
		do {
			const result: Record<string, unknown> = yield* callCapability(
				scope,
				executionContextCapabilityNames.list,
				{ limit: executionContextListMaxLimit, ...(cursor ? { cursor } : {}) },
			)
			for (const context of Array.isArray(result.contexts)
				? result.contexts
				: []) {
				const row = record(context)
				if (row)
					choices.push({
						id: String(row.id ?? ''),
						name: String(row.name ?? row.id ?? ''),
					})
			}
			cursor = typeof result.nextCursor === 'string' ? result.nextCursor : null
		} while (cursor)
		return choices
	},
)

export const setAutomationExecutionForUser = Effect.fn(
	'execution-contexts.setAutomationExecutionForUser',
)(function* (
	input: ScopedInput & {
		target: AutomationExecutionTargetInput
		execution: Record<string, unknown> | null
	},
) {
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			return {
				ok: true as const,
				setting: (yield* callCapability(
					scope,
					executionContextCapabilityNames.automationSet,
					{ ...automationTargetArgs(input.target), execution: input.execution },
				)) as AutomationExecutionSettingView,
			}
		}),
	)
})
