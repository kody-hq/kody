import { z } from 'zod'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { isRecord } from '@kody-internal/shared/is-record.ts'
import { normalizeOrgSlug } from '#universal/org-binding/url.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { readEffectiveOrgAccess } from '#worker/orgs/oauth-org-access-lifecycle.ts'
import {
	callOrgErrorMessages,
	resolveCallOrg,
} from '#worker/orgs/resolve-call-org.ts'
import { ApiError } from '#worker/open-api/errors.ts'
import { collectBundlerResolvedSpecifiers } from '#worker/package-runtime/import-specifiers.ts'
import {
	packageSpecifierPrefix,
	parseKodyPackageSpecifier,
} from '#worker/package-runtime/package-import-resolution.ts'
import { createMcpCallerContext } from './context.ts'

export const mcpWorkspaceField = z
	.string()
	.trim()
	.min(1)
	.optional()
	.describe('Workspace slug, optionally prefixed with @.')

async function executeImportOrg(code: string) {
	const specifiers = await collectBundlerResolvedSpecifiers(code)
	if (!specifiers) return null
	const scopes = new Set<string>()
	for (const specifier of specifiers) {
		if (!specifier.startsWith(packageSpecifierPrefix)) continue
		try {
			const { packageName } = parseKodyPackageSpecifier(specifier)
			scopes.add(
				normalizeOrgSlug(packageName.slice(1, packageName.indexOf('/'))),
			)
		} catch {
			return null
		}
	}
	return scopes.size === 1 ? (scopes.values().next().value ?? null) : null
}

export async function resolveMcpCallWorkspace(
	env: Env,
	caller: McpCallerContext,
	explicitOrg: string | undefined,
	requiresWorkspace = true,
	executeCode?: string,
): Promise<McpCallerContext> {
	const routing = caller.orgRouting
	if (!routing) {
		if (
			explicitOrg &&
			normalizeOrgSlug(explicitOrg).replace(/^@/, '') !==
				caller.request?.org.slug
		)
			throw new ApiError({
				status: 400,
				code: 'org_mismatch',
				message: callOrgErrorMessages.org_mismatch,
			})
		return caller
	}
	if (!requiresWorkspace && !explicitOrg && !routing.pinnedSlug) return caller
	if (!caller.user)
		throw new ApiError({
			status: 401,
			code: 'unauthorized',
			message: 'Sign in to choose a workspace.',
		})
	const personId = caller.user.userId
	const result = await runOnD1Primary(async () => {
		const claim = await readEffectiveOrgAccess(env.APP_DB, personId, {
			orgAccess: routing,
			orgAccessVersion: routing.version,
		})
		if (!claim) return { code: 'org_not_in_connection' } as const
		return resolveCallOrg({
			db: env.APP_DB,
			personId,
			claim,
			pinnedSlug: routing.pinnedSlug,
			explicitOrg,
			resolveImportOrg: executeCode
				? () => executeImportOrg(executeCode)
				: undefined,
		})
	})
	if ('code' in result)
		throw new ApiError({
			status: 400,
			code: result.code,
			message: callOrgErrorMessages[result.code],
			...('orgs' in result ? { details: { orgs: result.orgs } } : {}),
		})
	return createMcpCallerContext({
		...caller,
		source: { kind: 'mcp-oauth' },
		orgBinding: result.binding,
	})
}

export function mcpCallWorkspaceOutput(caller: McpCallerContext) {
	const slug = caller.orgRouting && caller.request?.org.slug
	return slug ? { org: slug } : {}
}

export async function bindMcpSessionWorkspace(
	env: Env,
	caller: McpCallerContext,
): Promise<McpCallerContext> {
	if (!caller.orgRouting) return caller
	try {
		return await resolveMcpCallWorkspace(env, caller, undefined)
	} catch (error) {
		if (
			!(error instanceof ApiError) ||
			!Object.hasOwn(callOrgErrorMessages, error.code)
		)
			throw error
		return caller
	}
}

export async function mcpWorkspaceRejection(
	env: Env,
	caller: McpCallerContext,
	body: unknown,
	isAccountLevelOperation?: (operationId: string) => Promise<boolean>,
) {
	if (!caller.orgRouting || !isRecord(body) || body['id'] === undefined)
		return null
	const params = isRecord(body['params']) ? body['params'] : {}
	if (
		body['method'] === 'events/list' ||
		body['method'] === 'events/subscribe' ||
		body['method'] === 'events/unsubscribe'
	) {
		try {
			await resolveMcpCallWorkspace(
				env,
				caller,
				typeof params['org'] === 'string' ? params['org'] : undefined,
			)
		} catch (error) {
			if (!(error instanceof ApiError)) throw error
			return Response.json(
				{
					jsonrpc: '2.0',
					id: body['id'],
					error: {
						code: -32602,
						message: error.message,
						data: error.toBody().error,
					},
				},
				{ status: 400 },
			)
		}
		return null
	}
	if (body['method'] !== 'tools/call' || !isRecord(params['arguments']))
		return null
	const args = params['arguments']
	const tool = params['name']
	if (tool !== 'api' && tool !== 'execute' && tool !== 'search') return null
	try {
		const accountLevel =
			tool === 'api' &&
			typeof args['operationId'] === 'string' &&
			(await isAccountLevelOperation?.(args['operationId']))
		await resolveMcpCallWorkspace(
			env,
			caller,
			typeof args['org'] === 'string' ? args['org'] : undefined,
			!accountLevel,
			tool === 'execute' && typeof args['code'] === 'string'
				? args['code']
				: undefined,
		)
	} catch (error) {
		if (!(error instanceof ApiError)) throw error
		if (!Object.hasOwn(callOrgErrorMessages, error.code)) return null
		const bodyError = error.toBody().error
		const structuredContent =
			tool === 'execute'
				? {
						error: bodyError.message,
						errorCode: bodyError.code,
						errorDetails: bodyError.details,
					}
				: {
						...(tool === 'api' ? { operationId: args['operationId'] } : {}),
						error: bodyError,
					}
		return Response.json(
			{
				jsonrpc: '2.0',
				id: body['id'],
				result: {
					isError: true,
					content: [{ type: 'text', text: error.message }],
					structuredContent,
				},
			},
			{ status: 400 },
		)
	}
	return null
}
