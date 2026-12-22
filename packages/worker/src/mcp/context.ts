import { parseSafe } from 'remix/data-schema'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	mcpCallerContextSchema,
	type McpCallerContext,
	type McpCallerContextWire,
	type McpExecutionOrigin,
	type McpOrgBinding,
	type McpRepoContext,
	type McpStorageContext,
	type McpUserContext,
} from '@kody-internal/shared/chat.ts'
import {
	deriveRequestContext,
	getBackgroundTeamOrgBinding,
	type RequestOrgBinding,
	type RequestSource,
} from '#worker/request-context/request-context.ts'
import { isFilePresenceClient } from '#universal/file-presence-client.ts'

/**
 * Legacy agent props persist in Durable Object storage, so they stay wire-shaped.
 * Permanent: stored data or clients from before this change still exist.
 */
export type McpServerProps = McpCallerContextWire

type McpCallerContextWireInput = {
	baseUrl: string
	executionOrigin?: McpExecutionOrigin
	user?: McpUserContext | null
	storageContext?: McpStorageContext | null
	repoContext?: McpRepoContext | null
	profileId?: string | null
	profileChain?: ReadonlyArray<string> | null
	oauthClientId?: string | null
	orgAccessMode?: McpCallerContextWire['orgAccessMode']
	orgRouting?: McpCallerContextWire['orgRouting']
	clientKind?: string
	/**
	 * DB-backed org membership when available. Persisted on the wire so
	 * background re-derivation keeps the org. Omitted uses the trusted
	 * background team binding or derives the personal org from the user.
	 */
	orgBinding?:
		| RequestOrgBinding
		| McpOrgBinding
		| {
				org: { id: string; slug: string | null }
				role: RequestOrgBinding['role']
		  }
		| null
	/** Resource change event chain depth for a package run (see chat.ts). */
	resourceEventDepth?: number | null
}

function normalizeWireOrgBinding(
	binding: McpCallerContextWireInput['orgBinding'],
): McpOrgBinding | null {
	if (!binding) return null
	return {
		org: {
			id: ownerIdFromStored(binding.org.id as string),
			slug: binding.org.slug,
		},
		role: binding.role,
	}
}

/** The persisted form only (job `caller_context_json`); no request context. */
export function createMcpCallerContextWire(
	input: McpCallerContextWireInput,
): McpCallerContextWire {
	return {
		baseUrl: input.baseUrl,
		executionOrigin: input.executionOrigin,
		user: input.user ?? null,
		storageContext: input.storageContext ?? null,
		repoContext: input.repoContext ?? null,
		...(input.profileId?.trim() ? { profileId: input.profileId.trim() } : {}),
		...(input.profileId?.trim() && input.profileChain?.length
			? { profileChain: [...input.profileChain] }
			: {}),
		...(input.oauthClientId?.trim()
			? { oauthClientId: input.oauthClientId.trim() }
			: {}),
		...(input.orgAccessMode ? { orgAccessMode: input.orgAccessMode } : {}),
		...(input.orgRouting ? { orgRouting: input.orgRouting } : {}),
		...(isFilePresenceClient(input.clientKind)
			? { clientKind: input.clientKind }
			: {}),
		orgBinding: normalizeWireOrgBinding(
			input.orgBinding ??
				(input.orgRouting ? null : getBackgroundTeamOrgBinding(input.user)),
		),
		...(input.resourceEventDepth && input.resourceEventDepth > 0
			? { resourceEventDepth: input.resourceEventDepth }
			: {}),
	}
}

export function createMcpCallerContext(
	input: McpCallerContextWireInput & {
		/** How this request reached Kody; decides actor, attribution, credential. */
		source: RequestSource
		/** API-token scopes; null/omitted does not narrow the actor. */
		scopes?: ReadonlyArray<OrgPermission> | null
		/** The profile's home org when it is not the bound org (a shared-app visit). */
		profileOrgId?: Parameters<typeof deriveRequestContext>[0]['profileOrgId']
		/** Execution-context runs: the requester operates the context. */
		contextRunByOperator?: boolean
	},
): McpCallerContext {
	const wire = createMcpCallerContextWire(input)
	return {
		...wire,
		request:
			wire.user && (!wire.orgRouting || wire.orgBinding)
				? {
						...deriveRequestContext({
							user: wire.user,
							source: input.source,
							profileId: wire.profileId ?? null,
							profileChain: wire.profileChain ?? null,
							oauthClientId: wire.oauthClientId ?? null,
							orgBinding: wire.orgBinding ?? undefined,
							scopes: input.scopes ?? null,
							profileOrgId: input.profileOrgId ?? null,
							contextRunByOperator: input.contextRunByOperator === true,
						}),
						...(wire.clientKind ? { clientKind: wire.clientKind } : {}),
					}
				: null,
	}
}

/** Validate a serialized caller context without deriving a request context. */
export function parseMcpCallerContextWire(
	value: unknown,
): McpCallerContextWire {
	const result = parseSafe(mcpCallerContextSchema, value)
	if (!result.success) {
		const message = result.issues.map((issue) => issue.message).join(', ')
		throw new Error(`Invalid MCP caller context: ${message}`)
	}
	const { user, orgBinding, ...rest } = result.value
	return createMcpCallerContextWire({
		...rest,
		orgBinding: normalizeWireOrgBinding(orgBinding),
		user: user
			? (() => {
					const { personalOrgId: wirePersonalOrgId, ...userRest } = user
					return {
						...userRest,
						userId: personIdFromStored(user.userId),
						...(wirePersonalOrgId
							? {
									personalOrgId: ownerIdFromStored(wirePersonalOrgId as string),
								}
							: {}),
					}
				})()
			: null,
	})
}

/** Validate a serialized caller context and derive its request context. */
export function parseMcpCallerContext(
	value: unknown,
	source: RequestSource,
): McpCallerContext {
	const wire = parseMcpCallerContextWire(value)
	return createMcpCallerContext({
		...wire,
		orgBinding: wire.orgBinding ?? undefined,
		source,
	})
}

/** The serializable form of a caller context, without derived identities. */
export function toMcpCallerContextWire(
	context: McpCallerContext,
): McpCallerContextWire {
	const {
		request: _request,
		liveOAuthGrant: _liveOAuthGrant,
		...wire
	} = context
	return wire
}
