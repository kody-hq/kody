import type { z } from 'zod'
import type { AuthorizationError } from '#worker/authorization/authorize.ts'
import {
	normalizeCredentialCallMap,
	type CredentialCallMap,
	type CredentialCallMapInput,
} from '#worker/credentials/credential-call-map.ts'
import type { ApiInvocationContext, ApiPrincipal } from './context.ts'
import { ApiError, invalidRequest } from './errors.ts'

/** Use the lease's picks for context runs and normalize request picks otherwise. */
export function capabilityProxyCallMap(
	ctx: Pick<ApiInvocationContext, 'principal'>,
	credentials: CredentialCallMapInput | null | undefined,
): CredentialCallMap | null {
	if (ctx.principal.kind !== 'execution-context-run') {
		return normalizeCredentialCallMap(credentials)
	}
	if (credentials !== undefined && credentials !== null) {
		throw invalidRequest(
			'Execution context runs cannot send `credentials`: Kody applies the credential picks the run was started with.',
		)
	}
	return ctx.principal.callMap ?? null
}

export type NativeApiOperationDefinition = {
	summary: string
	description: string
	inputSchema: z.ZodType
	outputSchema: z.ZodType
	readOnly: boolean
	/**
	 * Run even when the caller lacks the route's org permission
	 * (`missing_permission`). The handler gets that denial as `routeDenied`
	 * and must narrow the call to what the caller may still reach, or throw it.
	 */
	narrowsOnRouteDenial?: true
	handler: (
		params: unknown,
		ctx: ApiInvocationContext,
		options?: { routeDenied?: AuthorizationError },
	) => Promise<unknown>
	/** `api_call` entity id; defaults to the operationId. */
	usageEntityId?: (params: unknown) => string
}

export type LocalExecuteHttpPrincipal = Extract<
	ApiPrincipal,
	{ kind: 'token' } | { kind: 'mcp-oauth' } | { kind: 'execution-context-run' }
>

export function parseNativeInput<T extends z.ZodType>(
	schema: T,
	params: unknown,
) {
	const parsed = schema.safeParse(params ?? {})
	if (!parsed.success) {
		throw invalidRequest('Invalid parameters.', {
			issues: parsed.error.issues.map((issue) => ({
				path: issue.path.join('.'),
				message: issue.message,
			})),
		})
	}
	return parsed.data as z.infer<T>
}

export function requireTokenPrincipal(ctx: ApiInvocationContext) {
	if (ctx.principal.kind !== 'token') {
		throw invalidRequest(
			'This operation acts on the calling API token, so it is only available over HTTP with Authorization: Bearer kody_at_….',
		)
	}
	return ctx.principal.token
}

/**
 * CapabilityProxy and package-graph accept scoped API tokens, CLI MCP OAuth,
 * and execution-context run lease tokens. The MCP `api` tool uses a separate
 * principal.
 */
export function requireLocalExecuteHttpPrincipal(
	ctx: ApiInvocationContext,
): LocalExecuteHttpPrincipal {
	if (
		ctx.principal.kind === 'token' ||
		ctx.principal.kind === 'mcp-oauth' ||
		ctx.principal.kind === 'execution-context-run'
	) {
		return ctx.principal
	}
	throw invalidRequest(
		'Local execute HTTP routes require Authorization: Bearer with a kody_at_ API token or a kody login OAuth access token.',
	)
}

/**
 * A context run may only call the Kody runtime paths its context's grant
 * allows (`grant.runtime`). Other principals are not narrowed here.
 */
export function assertContextRunRuntimePathAllowed(
	ctx: ApiInvocationContext,
	path: ReadonlyArray<string>,
) {
	if (ctx.principal.kind !== 'execution-context-run') return
	const { runtime } = ctx.principal
	if (runtime.mode === 'all') return
	// Host commands have their own grant (execution_context:command, ADR 0093).
	if (path[0] === 'kody' && path[1] === 'command') return
	const joined = path.join('.')
	if (runtime.paths.includes(joined)) return
	throw new ApiError({
		status: 403,
		code: 'insufficient_scope',
		message: `This execution context's grant does not allow ${joined}. Its operator can allow it in the context's local policy (runtime allowlist).`,
		details: { reason: 'context_runtime', path: joined },
	})
}

/**
 * Runtime paths with special handling on a context run: the operator's own
 * runs start workflows as in Kody cloud; anyone else's cannot.
 */
export function assertContextRunSpecialPathAllowed(
	ctx: ApiInvocationContext,
	path: ReadonlyArray<string>,
) {
	if (ctx.principal.kind !== 'execution-context-run') return
	const [root] = path
	if (root === 'workflows' && !ctx.principal.byOperator) {
		throw new ApiError({
			status: 403,
			code: 'insufficient_scope',
			message:
				"Only this execution context's operator can start workflows from runs on it. Start the workflow from Kody cloud, or from a context you operate.",
			details: { reason: 'context_denied', path: path.join('.') },
		})
	}
}
