import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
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
import { canonicalIntegrationName } from '#mcp/capabilities/integrations/integration-shared.ts'
import {
	findOauthAppReusedByConfig,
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
export const requireWebsiteIntegrationPermission = Effect.fn(
	'website-integration-access.requireWebsiteIntegrationPermission',
)(function* (input: {
	env: Env
	user: WebsiteUser
	permission: IntegrationPermission
	/** Verb phrase for the denial, e.g. "save OAuth apps". */
	action: string
	/** Check one connection (grants count); omit for org-wide app config. */
	connectionName?: string
}) {
	const request = input.user.request
	const outcome1 = yield* Effect.gen(function* () {
		const outcome2 = yield* Effect.gen(function* () {
			yield* legacy(
				'website-integration-access.requireWebsiteIntegrationPermission.authorizeOrgWide',
				() => authorizeOrgWide({ env: input.env, request }, input.permission),
			)
			return { value: undefined }
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					if (input.connectionName == null) return yield* Effect.fail(error)
					if (!(error instanceof AuthorizationError))
						return yield* Effect.fail(error)
				}),
			),
		)
		if (outcome2) return { value: outcome2.value }
		const orgId = ownerIdFromCaller({ request, user: input.user.mcpUser })
		const credentialId = yield* legacy(
			'website-integration-access.requireWebsiteIntegrationPermission.findIntegrationCredentialId',
			() =>
				findIntegrationCredentialId({
					env: input.env,
					userId: orgId,
					name: input.connectionName!,
				}),
		)
		yield* legacy(
			'website-integration-access.requireWebsiteIntegrationPermission.authorize',
			() =>
				authorize(
					{ env: input.env, request },
					input.permission,
					credentialId
						? credentialResource(orgId, {
								id: credentialId,
								name: input.connectionName!,
							})
						: missingCredentialResource(orgId, input.connectionName!),
				),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				if (!(error instanceof AuthorizationError))
					return yield* Effect.fail(error)
				const org = request?.org.slug
					? `the ${request.org.slug} organization`
					: 'this organization'
				return yield* Effect.fail(
					new PermissionDeniedError(
						`You can't ${input.action} in ${org}. That needs ${input.permission}; ask an org Owner to grant it, or pick an organization where you have it.`,
						{ permission: input.permission, cause: error },
					),
				)
			}),
		),
	)
	if (outcome1) return outcome1.value
})

/**
 * Connecting through an org's existing OAuth app stays open to members when it
 * adds a new connection. Replacing an existing connection's tokens, or creating
 * or rewriting the app row or its client secret, needs `integration:write`.
 */
export const requireWebsiteOauthAppConnectAccess = Effect.fn(
	'website-integration-access.requireWebsiteOauthAppConnectAccess',
)(function* (input: {
	env: Env
	user: WebsiteUser
	config: OauthAppConfigInput
	clientSecret?: string | null
}) {
	if (!input.clientSecret?.trim()) {
		const reused = yield* legacy(
			'website-integration-access.requireWebsiteOauthAppConnectAccess.findOauthAppReusedByConfig',
			() =>
				findOauthAppReusedByConfig({
					env: input.env,
					userId: ownerIdFromCaller({
						request: input.user.request,
						user: input.user.mcpUser,
					}),
					config: input.config,
				}),
		)
		if (reused) {
			const connectionName = canonicalIntegrationName(input.config.name)
			const existing = yield* legacy(
				'website-integration-access.requireWebsiteOauthAppConnectAccess.findIntegrationCredentialId',
				() =>
					findIntegrationCredentialId({
						env: input.env,
						userId: ownerIdFromCaller({
							request: input.user.request,
							user: input.user.mcpUser,
						}),
						name: connectionName,
					}),
			)
			if (!existing) {
				yield* requireWebsiteCreatePermission({
					env: input.env,
					user: input.user,
					permission: 'integration:create',
					action: 'add connections',
				})
				return
			}
			yield* requireWebsiteIntegrationPermission({
				env: input.env,
				user: input.user,
				permission: 'integration:write',
				action: 'replace this connection',
				connectionName,
			})
			return
		}
	}
	yield* requireWebsiteIntegrationPermission({
		env: input.env,
		user: input.user,
		permission: 'integration:write',
		action: 'add or change OAuth apps',
	})
})

/**
 * Website twin of the MCP create checks: a new team credential needs
 * `secret:create` or `integration:create`, which Members hold unless an Owner
 * turned "Members can create credentials" off. Personal-org owners always pass.
 */
export const requireWebsiteCreatePermission = Effect.fn(
	'website-integration-access.requireWebsiteCreatePermission',
)(function* (input: {
	env: Env
	user: WebsiteUser
	permission: MemberCreationPermission
	/** Verb phrase for the denial, e.g. "add secrets". */
	action: string
}) {
	yield* requireWebsitePermission({
		...input,
		check: () =>
			authorize(
				{ env: input.env, request: input.user.request },
				input.permission,
			),
	})
})

/** Runs `check` and turns an authorization denial into a website 403. */
export const requireWebsitePermission = Effect.fn(
	'website-integration-access.requireWebsitePermission',
)(function* (input: {
	user: WebsiteUser
	permission: OrgPermission
	/** Verb phrase for the denial, e.g. "add secrets". */
	action: string
	check: () => Promise<unknown>
}) {
	const request = input.user.request
	yield* Effect.gen(function* () {
		yield* legacy(
			'website-integration-access.requireWebsitePermission.check',
			() => input.check(),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				if (!(error instanceof AuthorizationError))
					return yield* Effect.fail(error)
				const org = request?.org.slug
					? `the ${request.org.slug} organization`
					: 'this organization'
				return yield* Effect.fail(
					new PermissionDeniedError(
						`You can't ${input.action} in ${org}. ${error.message}`,
						{ permission: input.permission, cause: error },
					),
				)
			}),
		),
	)
})
