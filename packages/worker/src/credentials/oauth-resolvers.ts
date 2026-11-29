import type { EffectCredentialResolver } from './resolve-credential.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
/**
 * Resolvers for OAuth integrations. Use, the package's usage mode, and the
 * integration's hosts are checked before the token is read, so a refused
 * host never triggers a token refresh.
 */
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { loadPersonalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import {
	createMissingIntegrationAccessTokenMessage,
	findIntegrationCredentialId,
	resolveIntegrationAccessToken,
} from '#worker/integrations/credentials.ts'
import { assertCanUseIntegration } from '#worker/integrations/package-access.ts'
import { getIntegrationFillPlacement } from '#worker/integrations/repo.ts'
import { getJoinedIntegration } from '#worker/integrations/service.ts'
import { refreshIntegrationTokens } from '#worker/integrations/token-refresh.ts'
import { assertIntegrationAllowsHost } from '#mcp/execute-modules/integration-host-allowlist.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	authorizeActorPersonalUse,
	authorizeActorUse,
	type CredentialTargetFor,
	type ResolverCall,
} from './credential-resolver.ts'
import { rememberFetchFillPlacement } from './fetch-fill-placement-cache.ts'
import {
	enforceFillPlacement,
	resolveEffectiveFillPlacement,
	type FillPlacementRefusalLinks,
	refusalLinkOrgSlug,
} from './fill-placement-enforcement.ts'
import { loadPinnedOrgId } from './personal-credentials.ts'

export type IntegrationNameLookup = {
	owner: 'org' | 'personal'
	ownerId: OwnerId
	credentialId: string | null
}

/**
 * Use check for a granted personal connection: the actor's token scope must
 * allow `integration:use`, and only the owner may use it through a live
 * grant to the run org (Owners and Automation included in the refusal).
 */
export const authorizePersonalIntegrationLookup = Effect.fn(
	'oauth-resolvers.authorizePersonalIntegrationLookup',
)(function* (input: {
	env: Env
	orgId: OwnerId
	actor: RequestContext | null | undefined
	credentialId: string | null
	name: string
}) {
	yield* legacy('authorizeActorPersonalUse', () =>
		authorizeActorPersonalUse({ ...input, permission: 'integration:use' }),
	)
})

const authorizeIntegrationUse = Effect.fn(
	'oauth-resolvers.authorizeIntegrationUse',
)(function* (
	call: ResolverCall<
		CredentialTargetFor<'integration-token' | 'integration-refresh'>
	>,
	lookup: IntegrationNameLookup,
) {
	const { input, credential } = call
	switch (lookup.owner) {
		case 'org':
			yield* legacy('authorizeActorUse', () =>
				authorizeActorUse(call, lookup.credentialId),
			)
			break
		case 'personal':
			call.subject.credentialId = lookup.credentialId
			yield* authorizePersonalIntegrationLookup({
				env: input.env,
				orgId: input.orgId,
				actor: input.actor,
				credentialId: lookup.credentialId,
				name: call.subject.name,
			})
			break
		default: {
			const exhaustive: never = lookup.owner
			return yield* Effect.fail(
				new Error(`Unhandled integration owner: ${String(exhaustive)}`),
			)
		}
	}
	yield* legacy('assertCanUseIntegration', () =>
		assertCanUseIntegration({
			env: input.env,
			baseUrl: input.baseUrl,
			// Package allowlists live on the credential's owning org (run org or
			// the actor's personal org for a granted personal connection).
			userId: lookup.ownerId,
			name: credential.name,
			packageId: input.packageStamp?.packageId ?? null,
			packageKodyId: credential.packageKodyId,
		}),
	)
})

/**
 * Tokens are read by name, so a connection replaced after the Use check
 * could hand over the replacement's token. Refuse when the name no longer
 * names the credential that was authorized.
 */
const assertIntegrationUnchanged = Effect.fn(
	'oauth-resolvers.assertIntegrationUnchanged',
)(function* (
	call: ResolverCall<
		CredentialTargetFor<'integration-token' | 'integration-refresh'>
	>,
	lookup: IntegrationNameLookup,
) {
	const current = yield* legacy('findIntegrationCredentialId', () =>
		findIntegrationCredentialId({
			env: call.input.env,
			userId: lookup.ownerId,
			name: call.credential.name,
		}),
	)
	if (current !== lookup.credentialId) {
		return yield* Effect.fail(
			new Error(
				createMissingIntegrationAccessTokenMessage(call.credential.name),
			),
		)
	}
})

/** Org integration by name, else the actor's granted personal one. */
function findIntegrationByName(
	call: ResolverCall<
		CredentialTargetFor<'integration-token' | 'integration-refresh'>
	>,
) {
	return findIntegrationLookupByName({
		env: call.input.env,
		orgId: call.input.orgId,
		actor: call.input.actor,
		name: call.credential.name,
	})
}

/**
 * The one name lookup for integration tokens: the run org's connection
 * first; when none, the actor's own personal-org connection of that name.
 * A personal hit is only a candidate; authorize it with
 * `authorizePersonalIntegrationLookup` before use.
 */
export const findIntegrationLookupByName = Effect.fn(
	'oauth-resolvers.findIntegrationLookupByName',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	orgId: OwnerId
	actor: RequestContext | null | undefined
	name: string
}): Effect.fn.Return<IntegrationNameLookup, unknown> {
	const orgCredentialId = yield* legacy('findIntegrationCredentialId', () =>
		findIntegrationCredentialId({
			env: input.env,
			userId: input.orgId,
			name: input.name,
		}),
	)
	// A personal connection pinned to another org's app is never an org
	// credential of its own (personal) org; the personal path decides.
	if (
		orgCredentialId &&
		!(yield* loadPinnedOrgId(input.env.APP_DB, input.orgId, orgCredentialId))
	) {
		return { owner: 'org', ownerId: input.orgId, credentialId: orgCredentialId }
	}
	const person = input.actor?.actor?.userId
	if (!person) {
		return { owner: 'org', ownerId: input.orgId, credentialId: null }
	}
	const personalOwner = yield* legacy('loadPersonalOrgIdForPerson', () =>
		loadPersonalOrgIdForPerson(input.env.APP_DB, person),
	)
	const personalId = yield* legacy('findIntegrationCredentialId', () =>
		findIntegrationCredentialId({
			env: input.env,
			userId: personalOwner,
			name: input.name,
		}),
	)
	if (personalId) {
		return {
			owner: 'personal',
			ownerId: personalOwner,
			credentialId: personalId,
		}
	}
	return { owner: 'org', ownerId: input.orgId, credentialId: null }
})

export const integrationTokenResolver: EffectCredentialResolver<'integration-token'> =
	{
		auditSubject: (credential) => ({
			use: credential.use,
			resourceType: 'integration',
			name: credential.name,
			credentialId: null,
			details: { host: credential.requestHost ?? null },
		}),
		resolve: Effect.fn('oauth-resolvers.resolve')(function* (
			call: ResolverCall<CredentialTargetFor<'integration-token'>>,
		) {
			const { input, credential } = call
			const lookup = yield* findIntegrationByName(call)
			return {
				authorize: Effect.fn('oauth-resolvers.authorize')(function* () {
					yield* authorizeIntegrationUse(call, lookup)
					if (credential.fillSites && credential.fillSites.length > 0) {
						const placement = yield* Effect.gen(function* () {
							const placementInput = {
								db: input.env.APP_DB,
								credentialId: lookup.credentialId,
								stored: yield* legacy('getIntegrationFillPlacement', () =>
									getIntegrationFillPlacement({
										db: input.env.APP_DB,
										userId: lookup.ownerId,
										name: credential.name,
									}),
								),
							}
							return yield* legacy('resolveEffectiveFillPlacement', () =>
								resolveEffectiveFillPlacement(placementInput),
							)
						})
						const refusalLinks: FillPlacementRefusalLinks | null =
							lookup.owner === 'org'
								? {
										baseUrl: input.baseUrl,
										orgSlug: refusalLinkOrgSlug({
											actor: call.input.actor,
											orgId: call.input.orgId,
										}),
									}
								: null
						rememberFetchFillPlacement({
							actor: call.input.actor,
							orgId: call.input.orgId,
							packageStamp: call.input.packageStamp,
							credential,
							placement,
							credentialId: lookup.credentialId,
							refusalLinks,
						})
						enforceFillPlacement({
							env: call.input.env,
							credentialName: credential.name,
							credentialId: lookup.credentialId,
							slot: credential.name,
							placement,
							sites: credential.fillSites,
							surface: 'placeholder',
							links: refusalLinks,
						})
					}
					if (!credential.requestHost) return
					const joined = yield* legacy('getJoinedIntegration', () =>
						getJoinedIntegration({
							env: input.env,
							userId: lookup.ownerId,
							name: credential.name,
						}),
					)
					if (!joined) {
						return yield* Effect.fail(
							new Error(
								createMissingIntegrationAccessTokenMessage(credential.name),
							),
						)
					}
					assertIntegrationAllowsHost(
						credential.name,
						{
							requiredHosts: joined.connection.requiredHosts,
							apiBaseUrl: joined.app.apiBaseUrl,
						},
						credential.requestHost,
					)
				}),
				apply: Effect.fn('oauth-resolvers.apply')(function* () {
					const resolved = yield* legacy('resolveIntegrationAccessToken', () =>
						resolveIntegrationAccessToken({
							env: input.env,
							userId: lookup.ownerId,
							name: credential.name,
						}),
					)
					yield* assertIntegrationUnchanged(call, lookup)
					return resolved?.accessToken ?? null
				}),
			}
		}),
		isFound: (token) => token !== null,
	}

export const integrationRefreshResolver: EffectCredentialResolver<'integration-refresh'> =
	{
		auditSubject: (credential) => ({
			use: credential.use,
			resourceType: 'integration',
			name: credential.name,
			credentialId: null,
		}),
		resolve: Effect.fn('oauth-resolvers.resolve')(function* (
			call: ResolverCall<CredentialTargetFor<'integration-refresh'>>,
		) {
			const { input, credential } = call
			const lookup = yield* findIntegrationByName(call)
			return {
				authorize: () => authorizeIntegrationUse(call, lookup),
				apply: Effect.fn('oauth-resolvers.apply')(function* () {
					// A refresh hands back no token. Checking first keeps an old
					// grant from refreshing a replacement connection; checking
					// after keeps it from being told a replacement swapped in
					// mid-refresh was refreshed for it.
					yield* assertIntegrationUnchanged(call, lookup)
					const result = yield* legacy('refreshIntegrationTokens', () =>
						refreshIntegrationTokens({
							env: input.env,
							userId: lookup.ownerId,
							userEmail: credential.userEmail,
							name: credential.name,
							waitUntil: credential.waitUntil,
						}),
					)
					yield* assertIntegrationUnchanged(call, lookup)
					return result
				}),
			}
		}),
		isFound: () => true,
	}
