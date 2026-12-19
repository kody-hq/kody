import { McpCallerError } from '#worker/errors/caller-error.ts'
import type { ApiInvocationContext } from '#worker/open-api/context.ts'
import { invalidRequest } from '#worker/open-api/errors.ts'
import { cliTokenScopes, mintCliToken } from './cli-token.ts'
import { resolveApiTokenLifetime, type ApiTokenSecretView } from './service.ts'

const cliLoginDeviceTokenName = 'kody-cli'

/** Scopes on a `kody login` device token: the shared CLI token scopes. */
export const cliLoginDeviceTokenScopes = cliTokenScopes

export async function mintCliLoginDeviceToken(input: {
	ctx: ApiInvocationContext
	lifetime?: string
	idleTtlSeconds?: number
	maxLifetimeSeconds?: number
	name?: string
}): Promise<ApiTokenSecretView & { login_org: { slug: string } | null }> {
	if (input.ctx.principal.kind !== 'mcp-oauth') {
		throw invalidRequest(
			'POST /v1/tokens/device accepts the official CLI login OAuth access token. Send that bearer once; store the returned kody_at_ token.',
		)
	}
	const { orgAccess, profileId } = input.ctx.principal
	if (!orgAccess || orgAccess.mode === 'selected') {
		throw invalidRequest(
			'This workspace connection cannot be exchanged for a CLI token.',
		)
	}
	const orgId = orgAccess.mode === 'single' ? orgAccess.orgId : undefined
	let lifetime: ReturnType<typeof resolveApiTokenLifetime>
	try {
		lifetime = resolveApiTokenLifetime({
			lifetime: input.lifetime,
			idleTtlSeconds: input.idleTtlSeconds,
			maxLifetimeSeconds: input.maxLifetimeSeconds,
		})
	} catch (error) {
		if (error instanceof McpCallerError) throw invalidRequest(error.message)
		throw error
	}
	try {
		const minted = await mintCliToken({
			db: input.ctx.env.APP_DB,
			auditDb: input.ctx.env.AUDIT_DB,
			userId: input.ctx.callerContext.user.userId,
			orgBinding: orgId ? 'org' : 'user',
			orgId,
			profileId,
			name: input.name?.trim() || cliLoginDeviceTokenName,
			idleTtlSeconds: lifetime.idleTtlSeconds,
			maxLifetimeSeconds: lifetime.maxLifetimeSeconds,
			createdVia: 'cli-login',
		})
		const slug = input.ctx.callerContext.request?.org.slug?.trim() ?? ''
		return {
			...minted,
			login_org: slug ? { slug } : null,
		}
	} catch (error) {
		if (error instanceof McpCallerError) throw invalidRequest(error.message)
		throw error
	}
}
