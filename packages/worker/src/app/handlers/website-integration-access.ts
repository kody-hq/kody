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
import { authorizeOauthApp } from '#worker/integrations/oauth-app-access.ts'
import { canonicalIntegrationName } from '#mcp/capabilities/integrations/integration-shared.ts'
import {
	findOauthAppReusedByConfig,
	getOauthApp,
	type OauthAppConfigInput,
} from '#worker/integrations/service.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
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
		const orgId = ownerIdFromCaller({ request, user: input.user.mcpUser })
		const credentialId = await findIntegrationCredentialId({
			env: input.env,
			userId: orgId,
			name: input.connectionName,
		})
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

export function requireWebsiteOauthAppPermission(input: {
	env: Env
	user: WebsiteUser
	permission: 'integration:write' | 'integration:delete'
	slug: string
	credentialId: string | null
	denialHint?: string
}) {
	return requireWebsitePermission({
		...input,
		action:
			input.permission === 'integration:write'
				? 'change this OAuth app'
				: 'delete this OAuth app',
		check: () =>
			authorizeOauthApp(
				{ env: input.env, request: input.user.request },
				input.permission,
				input.slug,
				input.credentialId,
			),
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
	clientSecret?: string | null
}) {
	const userId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const denialHint =
		'To use your own account, choose Connect your own account on the organization’s OAuth app. If there is no app yet, ask an Owner to set one up.'
	if (!input.clientSecret?.trim()) {
		const reused = await findOauthAppReusedByConfig({
			env: input.env,
			userId: ownerIdFromCaller({
				request: input.user.request,
				user: input.user.mcpUser,
			}),
			config: input.config,
		})
		if (reused) {
			const connectionName = canonicalIntegrationName(input.config.name)
			const existing = await findIntegrationCredentialId({
				env: input.env,
				userId: ownerIdFromCaller({
					request: input.user.request,
					user: input.user.mcpUser,
				}),
				name: connectionName,
			})
			if (!existing) {
				await requireWebsiteCreatePermission({
					env: input.env,
					user: input.user,
					permission: 'integration:create',
					action: 'add connections',
				})
				return
			}
			await requireWebsiteIntegrationPermission({
				env: input.env,
				user: input.user,
				permission: 'integration:write',
				action: 'replace this connection',
				connectionName,
				denialHint,
			})
			return
		}
	}
	const app =
		(await findOauthAppReusedByConfig({
			env: input.env,
			userId,
			config: input.config,
		})) ??
		(await getOauthApp({ env: input.env, userId, slug: input.config.name }))
	if (app) {
		await requireWebsiteOauthAppPermission({
			...input,
			permission: 'integration:write',
			slug: app.slug,
			credentialId: app.credentialId,
			denialHint,
		})
	} else {
		await requireWebsiteCreatePermission({
			env: input.env,
			user: input.user,
			permission: 'integration:create',
			action: 'add OAuth apps',
			denialHint,
		})
	}
	const connectionName = canonicalIntegrationName(input.config.name)
	if (
		await findIntegrationCredentialId({
			env: input.env,
			userId,
			name: connectionName,
		})
	) {
		await requireWebsiteIntegrationPermission({
			...input,
			permission: 'integration:write',
			action: 'replace this connection',
			connectionName,
			denialHint,
		})
	}
}

/**
 * Website twin of the MCP create checks: a new team credential needs
 * `secret:create` or `integration:create`, which Members hold unless an Owner
 * turned "Members can create credentials" off. Personal-org owners always pass.
 */
export async function requireWebsiteCreatePermission(input: {
	env: Env
	user: WebsiteUser
	permission: MemberCreationPermission
	denialHint?: string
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
export async function requireWebsitePermission(input: {
	user: WebsiteUser
	permission: OrgPermission
	/** Verb phrase for the denial, e.g. "add secrets". */
	action: string
	check: () => Promise<unknown>
	denialHint?: string
}) {
	const request = input.user.request
	try {
		await input.check()
	} catch (error) {
		if (!(error instanceof AuthorizationError)) throw error
		const org = request?.org.slug
			? `the ${request.org.slug} organization`
			: 'this organization'
		throw new PermissionDeniedError(
			`You can't ${input.action} in ${org}. ${error.message}${input.denialHint ? ` ${input.denialHint}` : ''}`,
			{ permission: input.permission, cause: error },
		)
	}
}
