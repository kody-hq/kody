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
	findIntegrationCredentialRef,
	resolveIntegrationAccessToken,
} from '#worker/integrations/credentials.ts'
import { assertCanUseIntegration } from '#worker/integrations/package-access.ts'
import { getIntegrationFillPlacementWithOptIn } from '#worker/integrations/repo.ts'
import { getJoinedIntegrationFromRow } from '#worker/integrations/service.ts'
import { refreshIntegrationTokens } from '#worker/integrations/token-refresh.ts'
import { assertIntegrationAllowsHost } from '#worker/integrations/integration-host-allowlist.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	authorizeActorPersonalUse,
	authorizeActorUse,
	type CredentialResolver,
	type CredentialTargetFor,
	type ResolverCall,
} from './credential-resolver.ts'
import { rememberFetchFillPlacement } from './fetch-fill-placement-cache.ts'
import {
	effectiveFillPlacement,
	enforceFillPlacement,
	type FillPlacementRefusalLinks,
	refusalLinkOrgSlug,
} from './fill-placement-enforcement.ts'
import { resolveOAuthHostEditHref } from './oauth-host-edit-href.ts'
import { placementNeedsOptIn } from './fill-placement-opt-ins.ts'
import { startRead } from './start-read.ts'

export class IntegrationTokenUnavailableError extends Error {}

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
export async function authorizePersonalIntegrationLookup(input: {
	env: Env
	orgId: OwnerId
	actor: RequestContext | null | undefined
	actorPersonalOrgId?: OwnerId
	credentialId: string | null
	name: string
}) {
	await authorizeActorPersonalUse({ ...input, permission: 'integration:use' })
}

async function authorizeIntegrationUse(
	call: ResolverCall<
		CredentialTargetFor<'integration-token' | 'integration-refresh'>
	>,
	lookup: IntegrationNameLookup,
) {
	const { input } = call
	switch (lookup.owner) {
		case 'org':
			await authorizeActorUse(call, lookup.credentialId)
			break
		case 'personal':
			call.subject.credentialId = lookup.credentialId
			await authorizePersonalIntegrationLookup({
				env: input.env,
				orgId: input.orgId,
				actor: input.actor,
				actorPersonalOrgId: lookup.ownerId,
				credentialId: lookup.credentialId,
				name: call.subject.name,
			})
			break
		default: {
			const exhaustive: never = lookup.owner
			throw new Error(`Unhandled integration owner: ${String(exhaustive)}`)
		}
	}
}

/** The package's usage mode. Returns the connection row it checked. */
function assertPackageMayUseIntegration(
	call: ResolverCall<
		CredentialTargetFor<'integration-token' | 'integration-refresh'>
	>,
	lookup: IntegrationNameLookup,
) {
	const { input, credential } = call
	return assertCanUseIntegration({
		env: input.env,
		baseUrl: input.baseUrl,
		// Package allowlists live on the credential's owning org (run org or
		// the actor's personal org for a granted personal connection).
		userId: lookup.ownerId,
		name: credential.name,
		packageId: input.packageStamp?.packageId ?? null,
		packageKodyId: credential.packageKodyId,
	})
}

/**
 * Tokens are read and refreshed by name, so a connection replaced after the
 * Use check could hand over the replacement's token or be refreshed for the
 * old grant. Refuse when the name no longer names the credential that was
 * authorized.
 */
async function assertIntegrationUnchanged(
	call: ResolverCall<
		CredentialTargetFor<'integration-token' | 'integration-refresh'>
	>,
	lookup: IntegrationNameLookup,
) {
	const current = await findIntegrationCredentialId({
		env: call.input.env,
		userId: lookup.ownerId,
		name: call.credential.name,
	})
	if (current !== lookup.credentialId) {
		throw new Error(
			createMissingIntegrationAccessTokenMessage(call.credential.name),
		)
	}
}

/** Org integration by name, else the actor's granted personal one. */
function findIntegrationByName(
	call: ResolverCall<
		CredentialTargetFor<'integration-token' | 'integration-refresh'>
	>,
): Promise<IntegrationNameLookup> {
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
export async function findIntegrationLookupByName(input: {
	env: Pick<Env, 'APP_DB'>
	orgId: OwnerId
	actor: RequestContext | null | undefined
	name: string
}): Promise<IntegrationNameLookup> {
	const org = await findIntegrationCredentialRef({
		env: input.env,
		userId: input.orgId,
		name: input.name,
	})
	// A personal connection pinned to another org's app is never an org
	// credential of its own (personal) org; the personal path decides.
	if (org && !org.pinnedOrgId) {
		return {
			owner: 'org',
			ownerId: input.orgId,
			credentialId: org.credentialId,
		}
	}
	const person = input.actor?.actor?.userId
	if (!person) {
		return { owner: 'org', ownerId: input.orgId, credentialId: null }
	}
	const personalOwner = await loadPersonalOrgIdForPerson(
		input.env.APP_DB,
		person,
	)
	const personalId = await findIntegrationCredentialId({
		env: input.env,
		userId: personalOwner,
		name: input.name,
	})
	if (personalId) {
		return {
			owner: 'personal',
			ownerId: personalOwner,
			credentialId: personalId,
		}
	}
	return { owner: 'org', ownerId: input.orgId, credentialId: null }
}

export const integrationTokenResolver: CredentialResolver<'integration-token'> =
	{
		resolveOnlyReads: true,
		auditSubject: (credential) => ({
			use: credential.use,
			resourceType: 'integration',
			name: credential.name,
			credentialId: null,
			details: { host: credential.requestHost ?? null },
		}),
		async resolve(call) {
			const { input, credential } = call
			const lookup = await findIntegrationByName(call)
			/**
			 * What the owner allows this request: the package's usage mode, the
			 * fill placement with its opt-in, and the destination host. `authorize`
			 * overlaps these reads, so `apply` runs this again once it holds the
			 * token: an edit that lands before that last read refuses the fetch.
			 */
			const assertOwnerAllowsRequest = async (check: 'first' | 'last') => {
				const fillSites = credential.fillSites ?? []
				const placementRead =
					fillSites.length > 0
						? startRead(
								getIntegrationFillPlacementWithOptIn({
									db: input.env.APP_DB,
									userId: lookup.ownerId,
									name: credential.name,
									credentialId: lookup.credentialId,
								}),
							)
						: null
				const row = await assertPackageMayUseIntegration(call, lookup)
				if (placementRead) {
					const { stored, optIn } = await placementRead
					const placement = placementNeedsOptIn(stored)
						? effectiveFillPlacement(stored, optIn)
						: stored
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
						sites: fillSites,
						surface: 'placeholder',
						links: refusalLinks,
						observe: check === 'first',
					})
				}
				if (!credential.requestHost) return
				const joined = await getJoinedIntegrationFromRow({
					env: input.env,
					userId: lookup.ownerId,
					name: credential.name,
					row,
				})
				if (!joined) {
					throw new IntegrationTokenUnavailableError(
						createMissingIntegrationAccessTokenMessage(credential.name),
					)
				}
				const hosts = {
					requiredHosts: joined.connection.requiredHosts,
					apiBaseUrl: joined.app.apiBaseUrl,
				}
				try {
					assertIntegrationAllowsHost(
						credential.name,
						hosts,
						credential.requestHost,
					)
				} catch (error) {
					if (!lookup.credentialId) throw error
					// Only a refusal needs the edit link, so only a refusal reads it.
					const editHostsHref = await resolveOAuthHostEditHref({
						db: input.env.APP_DB,
						ownerId: lookup.ownerId,
						credentialId: lookup.credentialId,
						request: input.actor,
						baseUrl: input.baseUrl,
						builtIn: joined.lane === 'platform',
					})
					assertIntegrationAllowsHost(
						credential.name,
						{ ...hosts, editHostsHref },
						credential.requestHost,
					)
					throw error
				}
			}
			return {
				async authorize() {
					await authorizeIntegrationUse(call, lookup)
					await assertOwnerAllowsRequest('first')
				},
				async apply() {
					const resolved = await resolveIntegrationAccessToken({
						env: input.env,
						userId: lookup.ownerId,
						name: credential.name,
					})
					// One more round trip, with the token in hand and before it is
					// returned. Tokens are read by name, so the name must still name
					// the connection that was authorized, and its owner must still
					// allow this request.
					const unchanged = startRead(assertIntegrationUnchanged(call, lookup))
					const allowed = startRead(assertOwnerAllowsRequest('last'))
					await unchanged
					await allowed
					// The same id as the row the token itself came from.
					if ((resolved?.credentialId ?? null) !== lookup.credentialId) {
						throw new Error(
							createMissingIntegrationAccessTokenMessage(credential.name),
						)
					}
					return resolved?.accessToken ?? null
				},
			}
		},
		isFound: (token) => token !== null,
	}

export const integrationRefreshResolver: CredentialResolver<'integration-refresh'> =
	{
		resolveOnlyReads: true,
		auditSubject: (credential) => ({
			use: credential.use,
			resourceType: 'integration',
			name: credential.name,
			credentialId: null,
		}),
		async resolve(call) {
			const { input, credential } = call
			const lookup = await findIntegrationByName(call)
			return {
				async authorize() {
					await authorizeIntegrationUse(call, lookup)
					await assertPackageMayUseIntegration(call, lookup)
				},
				async apply() {
					// A refresh hands back no token. Checking first keeps an old
					// grant from refreshing a replacement connection; checking
					// after keeps it from being told a replacement swapped in
					// mid-refresh was refreshed for it.
					await assertIntegrationUnchanged(call, lookup)
					const result = await refreshIntegrationTokens({
						env: input.env,
						userId: lookup.ownerId,
						userEmail: credential.userEmail,
						name: credential.name,
						waitUntil: credential.waitUntil,
					})
					await assertIntegrationUnchanged(call, lookup)
					return result
				},
			}
		},
		isFound: () => true,
	}
