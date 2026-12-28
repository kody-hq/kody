import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	AuthorizationError,
	authorize,
	authorizeOrgWide,
} from '#worker/authorization/authorize.ts'
import {
	credentialResource,
	missingCredentialResource,
} from '#worker/credentials/credential-ids.ts'
import { findIntegrationCredentialId } from '#worker/integrations/credentials.ts'
import { recheckPlatformConnectionAccess } from '#worker/integrations/platform-connection-access.ts'
import type { AuthorizedAppReuse } from '#worker/integrations/connection-sign-in.ts'
import {
	readIntegrationConnectTarget,
	type IntegrationConnectTarget,
} from '#worker/integrations/repo.ts'
import { canonicalIntegrationName } from '#mcp/capabilities/integrations/integration-shared.ts'
import {
	findOauthAppReusedByConfig,
	type OauthAppConfigInput,
} from '#worker/integrations/service.ts'
import { PermissionDeniedError } from '#universal/permission-denied.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import type { MemberCreationPermission } from '#worker/authorization/member-creation-permissions.ts'

type WebsiteUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

type IntegrationPermission = Extract<OrgPermission, `integration:${string}`>

/**
 * Website twin of the MCP integration capability checks: OAuth app and
 * connection config changes need the same `integration:*` permission. A
 * denial becomes a `PermissionDeniedError` whose message the connect page and
 * 403 route render as-is. Personal-org callers are Owners, so they pass.
 */
export async function requireWebsiteIntegrationPermission(input: {
	env: Env
	user: WebsiteUser
	permission: IntegrationPermission
	/** Verb phrase for the denial, e.g. "save OAuth apps". */
	action: string
	/** Check one connection (grants count); omit for org-wide app config. */
	connectionName?: string
	credentialId?: string
	denialHint?: string
}) {
	const request = input.user.request
	try {
		try {
			await authorizeOrgWide({ env: input.env, request }, input.permission)
			return
		} catch (error) {
			if (input.connectionName == null) throw error
			if (!(error instanceof AuthorizationError)) throw error
		}
		const orgId = request.org.id
		const credentialId =
			input.credentialId ??
			(await findIntegrationCredentialId({
				env: input.env,
				userId: orgId,
				name: input.connectionName,
			}))
		await authorize(
			{ env: input.env, request },
			input.permission,
			credentialId
				? credentialResource(orgId, {
						id: credentialId,
						name: input.connectionName,
					})
				: missingCredentialResource(orgId, input.connectionName),
		)
	} catch (error) {
		if (!(error instanceof AuthorizationError)) throw error
		const org = request?.org.slug
			? `the ${request.org.slug} organization`
			: 'this organization'
		throw new PermissionDeniedError(
			`You can't ${input.action} in ${org}. That needs ${input.permission}. ${input.denialHint ?? 'Ask an org Owner to grant it, or pick an organization where you have it.'}`,
			{ permission: input.permission, cause: error },
		)
	}
}

// Authorize exactly the credential that the sign-in transaction will check.
// A null target means creation only, even if the name is taken during consent.
export async function requireWebsiteConnectionAccess(input: {
	env: Env
	user: WebsiteUser
	name: string
	target?: IntegrationConnectTarget | null
	denialHint?: string
}) {
	const { env, user, denialHint } = input
	const connectionName = canonicalIntegrationName(input.name)
	const target =
		input.target === undefined
			? await readIntegrationConnectTarget({
					db: env.APP_DB,
					userId: user.request.org.id,
					name: connectionName,
				})
			: input.target
	if (!target) {
		await requireWebsiteCreatePermission({
			env,
			user,
			permission: 'integration:create',
			action: 'add connections',
		})
	} else {
		await requireWebsiteIntegrationPermission({
			env,
			user,
			permission: 'integration:write',
			action: 'replace this connection',
			connectionName,
			credentialId: target.credentialId,
			denialHint,
		})
	}
	return target
}

export function recheckWebsitePlatformAccess(input: {
	env: Env
	user: WebsiteUser
	name: string
	target: IntegrationConnectTarget | null
}) {
	return requireWebsitePermission({
		user: input.user,
		permission: input.target ? 'integration:write' : 'integration:create',
		action: input.target ? 'replace this connection' : 'add connections',
		check: () =>
			recheckPlatformConnectionAccess({
				env: input.env,
				request: input.user.request,
				name: canonicalIntegrationName(input.name),
				target: input.target,
			}),
	})
}

/**
 * Connecting through an org's existing OAuth app stays open to members when it
 * adds a new connection. Replacing an existing connection's tokens, or creating
 * or rewriting the app row or its client secret, needs `integration:write`.
 */
export async function requireWebsiteOauthAppConnectAccess(input: {
	env: Env
	user: WebsiteUser
	config: OauthAppConfigInput
	appSlug?: string | null
	writesClientSecret: boolean
}): Promise<AuthorizedAppReuse | undefined> {
	const denialHint =
		'To use your own account, choose Connect your own account on the organization’s OAuth app. If there is no app yet, ask an Owner to set one up.'
	if (!input.writesClientSecret) {
		const connectionName = canonicalIntegrationName(input.config.name)
		const target = await readIntegrationConnectTarget({
			db: input.env.APP_DB,
			userId: input.user.request.org.id,
			name: connectionName,
		})
		const reused = await findOauthAppReusedByConfig({
			env: input.env,
			userId: input.user.request.org.id,
			config: input.config,
			appSlug: input.appSlug,
			preferredSlug: target?.appSlug ?? undefined,
		})
		if (reused) {
			await requireWebsiteConnectionAccess({
				env: input.env,
				user: input.user,
				name: connectionName,
				target,
				denialHint,
			})
			return { app: reused, target }
		}
	}
	await requireWebsiteIntegrationPermission({
		env: input.env,
		user: input.user,
		permission: 'integration:write',
		action: 'add or change OAuth apps',
		denialHint,
	})
}

/**
 * Website twin of the MCP create checks: a new team credential needs
 * `secret:create` or `integration:create`, which Members hold unless an Owner
 * turned "Members can create credentials" off. Personal-org owners always pass.
 */
async function requireWebsiteCreatePermission(input: {
	env: Env
	user: WebsiteUser
	permission: MemberCreationPermission
	/** Verb phrase for the denial, e.g. "add secrets". */
	action: string
}) {
	await requireWebsitePermission({
		...input,
		check: () =>
			authorize(
				{ env: input.env, request: input.user.request },
				input.permission,
			),
	})
}

/** Runs `check` and turns an authorization denial into a website 403. */
export async function requireWebsitePermission<T>(input: {
	user: WebsiteUser
	permission: OrgPermission
	/** Verb phrase for the denial, e.g. "add secrets". */
	action: string
	check: () => Promise<T>
}) {
	const request = input.user.request
	try {
		return await input.check()
	} catch (error) {
		if (!(error instanceof AuthorizationError)) throw error
		const org = request?.org.slug
			? `the ${request.org.slug} organization`
			: 'this organization'
		throw new PermissionDeniedError(
			`You can't ${input.action} in ${org}. ${error.message}`,
			{ permission: input.permission, cause: error },
		)
	}
}
