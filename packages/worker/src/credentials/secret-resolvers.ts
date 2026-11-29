import type { EffectCredentialResolver } from './resolve-credential.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
/**
 * Resolvers for stored secrets and vault references. Stored secrets check
 * the actor's Use, package rules, and host allowlist from metadata before the
 * value is decrypted. A vault item's hosts come back with its value, so the
 * vault checks Use on the binding first and the host after the read.
 */
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { loadPersonalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { loadOrgSlug } from '#worker/orgs/owner-emails.ts'
import {
	assertPackageCanAccessResolvedSecret,
	loadPackageSecretMounts,
	PackageSecretMissingError,
	PackageSecretMountError,
} from '#mcp/secrets/package-access.ts'
import { SecretHostNotApprovedError } from '#mcp/secrets/errors.ts'
import { secretPageOrgSlugFromCaller } from '#mcp/secrets/package-approval-url.ts'
import { buildSecretPlaceholder } from '#mcp/secrets/placeholders.ts'
import {
	createProviderHostDeniedMessage,
	createProviderNoWebsitesMessage,
	SecretProviderHostDeniedError,
} from '#mcp/secrets/secret-providers/errors.ts'
import { providerHostsAllowRequestHost } from '#mcp/secrets/secret-providers/hosts.ts'
import { invokeSealedSecretProvider } from '#mcp/secrets/secret-providers/sealed-invoke.ts'
import {
	getSecretProviderBinding,
	normalizeProviderId,
	resolveProviderSecret,
} from '#mcp/secrets/secret-providers/service.ts'
import {
	findSecretForUse,
	type FoundSecret,
	type ResolvedSecret,
} from '#mcp/secrets/service.ts'
import { createUnresolvedSecretMessage } from '#mcp/secrets/unresolved-secret.ts'
import type { StorageContext } from '#mcp/storage.ts'
import { assertCredentialUsesDeclared } from './credential-need-enforcement.ts'
import { pickLegacyMappedKey } from './legacy-key-pick.ts'
import {
	authorizeActorPersonalUse,
	authorizeActorUse,
	type CredentialTargetFor,
	type ResolverCall,
} from './credential-resolver.ts'
import { rememberFetchFillPlacement } from './fetch-fill-placement-cache.ts'
import { readCredentialInject } from './credential-fields.ts'
import { CredentialRequestRefusedError } from './credential-request.ts'
import {
	enforceFillPlacement,
	resolveEffectiveFillPlacement,
	type FillPlacementRefusalLinks,
	refusalLinkOrgSlug,
} from './fill-placement-enforcement.ts'

function isFoundSecret(secret: ResolvedSecret) {
	return secret.found && typeof secret.value === 'string'
}

type SecretNameLookup = {
	owner: 'org' | 'personal'
	ownerId: OwnerId
	found: FoundSecret
	storedName?: string
	injectJson?: string
	readValue: () => Promise<ResolvedSecret>
}

/** Org secret by name, else the actor's granted personal secret of that name. */
const findSecretByName = Effect.fn('secret-resolvers.findSecretByName')(
	function* (
		call: ResolverCall,
		input: {
			name: string
			credentialId?: string
			scope?: Parameters<typeof findSecretForUse>[0]['scope']
			storageContext: StorageContext
		},
	): Effect.fn.Return<SecretNameLookup, unknown> {
		const orgLookup = yield* legacy('findSecretForUse', () =>
			findSecretForUse({
				env: call.input.env,
				userId: call.input.orgId,
				name: input.name,
				credentialId: input.credentialId,
				scope: input.scope,
				storageContext: input.storageContext,
			}),
		)
		if (orgLookup.found.found) {
			return {
				owner: 'org',
				ownerId: call.input.orgId,
				...orgLookup,
			}
		}
		if (call.credential.use === 'secret' && call.credential.orgOnly)
			return {
				owner: 'org',
				ownerId: call.input.orgId,
				found: orgLookup.found,
				readValue: orgLookup.readValue,
			}
		const person = call.input.actor?.actor?.userId
		if (!person) {
			return {
				owner: 'org',
				ownerId: call.input.orgId,
				found: orgLookup.found,
				readValue: orgLookup.readValue,
			}
		}
		const personalOwner = yield* legacy('loadPersonalOrgIdForPerson', () =>
			loadPersonalOrgIdForPerson(call.input.env.APP_DB, person),
		)
		const personalLookup = yield* legacy('findSecretForUse', () =>
			findSecretForUse({
				env: call.input.env,
				userId: personalOwner,
				name: input.name,
				credentialId: input.credentialId,
				scope: input.scope,
				storageContext: input.storageContext,
			}),
		)
		if (personalLookup.found.found) {
			return {
				owner: 'personal',
				ownerId: personalOwner,
				...personalLookup,
			}
		}
		return {
			owner: 'org',
			ownerId: call.input.orgId,
			found: orgLookup.found,
			readValue: orgLookup.readValue,
		}
	},
)

const authorizeSecretNameUse = Effect.fn(
	'secret-resolvers.authorizeSecretNameUse',
)(function* (call: ResolverCall, lookup: SecretNameLookup) {
	const { found } = lookup
	switch (lookup.owner) {
		case 'org':
			yield* legacy('authorizeActorUse', () =>
				authorizeActorUse(call, found.credentialId),
			)
			break
		case 'personal':
			call.subject.credentialId = found.credentialId
			yield* legacy('authorizeActorPersonalUse', () =>
				authorizeActorPersonalUse({
					env: call.input.env,
					actor: call.input.actor,
					orgId: call.input.orgId,
					credentialId: found.credentialId,
					name: call.subject.name,
					permission: 'secret:use',
				}),
			)
			break
		default: {
			const exhaustive: never = lookup.owner
			return yield* Effect.fail(
				new Error(`Unhandled secret owner: ${String(exhaustive)}`),
			)
		}
	}
})

export const secretResolver: EffectCredentialResolver<'secret'> = {
	auditSubject: (credential) => ({
		use: credential.use,
		resourceType: 'secret',
		name: credential.name,
		credentialId: null,
		details: { host: credential.requestHost ?? null },
	}),
	resolve: Effect.fn('secret-resolvers.resolve')(function* (
		call: ResolverCall<CredentialTargetFor<'secret'>>,
	) {
		const { input, credential } = call
		const lookup = yield* findSecretByName(call, {
			name: credential.name,
			credentialId: credential.credentialId,
			scope: credential.scope,
			storageContext: credential.storageContext,
		})
		const found = lookup.found
		const storedName = lookup.storedName ?? credential.name
		return {
			authorize: Effect.fn('secret-resolvers.authorize')(function* () {
				yield* authorizeSecretNameUse(call, lookup)
				if (!found.found) return
				const injectKind = readCredentialInject(lookup.injectJson)?.kind
				if (
					credential.fillSites?.length &&
					(injectKind === 'body' ||
						injectKind === 'path' ||
						injectKind === 'composition')
				) {
					return yield* Effect.fail(
						new CredentialRequestRefusedError(
							'invalid_request',
							'This credential has an approved request profile. Use credential(key).fetch.',
						),
					)
				}
				yield* legacy('assertPackageCanAccessResolvedSecret', () =>
					assertPackageCanAccessResolvedSecret({
						env: input.env,
						baseUrl: input.baseUrl,
						orgSlug: credential.orgSlug,
						// Package allowlists and implicit personal-secret access live on
						// the credential's owning org (run org, or the actor's personal
						// org for a granted personal Key) — same as oauth-resolvers.
						userId: lookup.ownerId,
						storageContext: credential.storageContext,
						authorityPackageId: input.packageStamp?.packageId ?? null,
						runContextPackageId: input.runContextPackageId,
						secretName: storedName,
						resolved: found,
					}),
				)
				if (
					credential.requestHost &&
					!found.allowedHosts.includes(credential.requestHost)
				) {
					return yield* Effect.fail(
						new SecretHostNotApprovedError({
							secretName: storedName,
							host: credential.requestHost,
							scope: found.scope ?? credential.scope ?? 'user',
							// A granted personal Key is approved in its owner's personal org.
							orgSlug:
								lookup.owner === 'org'
									? credential.orgSlug?.trim() ||
										refusalLinkOrgSlug({
											actor: call.input.actor,
											orgId: call.input.orgId,
										})
									: yield* legacy('loadOrgSlug', () =>
											loadOrgSlug(call.input.env.APP_DB, lookup.ownerId),
										),
						}),
					)
				}
				const placement = yield* legacy('resolveEffectiveFillPlacement', () =>
					resolveEffectiveFillPlacement({
						db: call.input.env.APP_DB,
						credentialId: found.credentialId,
						stored: found.placement,
					}),
				)
				const ownedByRunOrg = lookup.owner === 'org'
				const refusalLinks: FillPlacementRefusalLinks | null = ownedByRunOrg
					? {
							baseUrl: input.baseUrl,
							orgSlug:
								credential.orgSlug?.trim() ||
								refusalLinkOrgSlug({
									actor: call.input.actor,
									orgId: call.input.orgId,
								}),
							approvalSecretName:
								(found.scope ?? credential.scope ?? 'user') === 'user'
									? storedName
									: null,
							requestHost: credential.requestHost ?? null,
						}
					: null
				rememberFetchFillPlacement({
					actor: call.input.actor,
					orgId: call.input.orgId,
					packageStamp: call.input.packageStamp,
					credential,
					placement,
					credentialId: found.credentialId,
					refusalLinks,
				})
				if (credential.fillSites && credential.fillSites.length > 0) {
					enforceFillPlacement({
						env: call.input.env,
						credentialName: credential.name,
						credentialId: found.credentialId,
						slot: credential.name,
						placement,
						sites: credential.fillSites,
						surface: 'placeholder',
						links: refusalLinks,
					})
				}
			}),
			apply: () => legacy('lookup.readValue', () => lookup.readValue()),
		}
	}),
	isFound: isFoundSecret,
}

export const webhookSecretResolver: EffectCredentialResolver<'webhook-secret'> =
	{
		auditSubject: (credential) => ({
			use: credential.use,
			resourceType: 'secret',
			name: credential.name,
			credentialId: null,
		}),
		resolve: Effect.fn('secret-resolvers.resolve')(function* (
			call: ResolverCall<CredentialTargetFor<'webhook-secret'>>,
		) {
			const { input, credential } = call
			// Every webhook belongs to a package, and the read is limited to secrets
			// that package may read, like placeholder and mount reads.
			const packageId = input.packageStamp?.packageId
			if (!packageId) {
				return yield* Effect.fail(
					new Error('Webhook secrets resolve only for the webhook package.'),
				)
			}
			const storageContext = { sessionId: null, appId: null, packageId }
			const lookup = yield* legacy('findSecretForUse', () =>
				findSecretForUse({
					env: input.env,
					userId: input.orgId,
					name: credential.name,
					credentialId: credential.credentialId,
					storageContext,
				}),
			)
			const found = lookup.found
			return {
				authorize: Effect.fn('secret-resolvers.authorize')(function* () {
					yield* legacy('authorizeActorUse', () =>
						authorizeActorUse(call, found.credentialId),
					)
					if (!found.found) return
					yield* legacy('assertPackageCanAccessResolvedSecret', () =>
						assertPackageCanAccessResolvedSecret({
							env: input.env,
							baseUrl: input.baseUrl,
							userId: input.orgId,
							storageContext,
							authorityPackageId: packageId,
							secretName: credential.name,
							resolved: found,
						}),
					)
				}),
				apply: () => legacy('lookup.readValue', () => lookup.readValue()),
			}
		}),
		isFound: isFoundSecret,
	}

export const packageSecretMountResolver: EffectCredentialResolver<'package-secret-mount'> =
	{
		// The mounted secret's name replaces the alias once the mount loads.
		auditSubject: (credential) => ({
			use: credential.use,
			resourceType: 'secret',
			name: credential.alias,
			credentialId: null,
			details: {
				mountAlias: credential.alias,
				access: credential.access ?? 'value',
			},
		}),
		resolve: Effect.fn('secret-resolvers.resolve')(function* (
			call: ResolverCall<CredentialTargetFor<'package-secret-mount'>>,
		) {
			const { input, credential, subject } = call
			const packageId = input.packageStamp?.packageId ?? ''
			if (!packageId) {
				return yield* Effect.fail(
					new Error(
						'Package secret access requires a matching server-side package runtime context.',
					),
				)
			}
			if (!input.orgId) {
				return yield* Effect.fail(
					new Error(
						'Package secret access requires an authenticated package caller context.',
					),
				)
			}
			const callerContext = credential.callerContext
			const packageInfo = yield* legacy('loadPackageSecretMounts', () =>
				loadPackageSecretMounts({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: input.orgId,
					packageId,
				}),
			)
			const mount = packageInfo.mounts[credential.alias]
			if (!mount) {
				return yield* Effect.fail(
					new PackageSecretMountError(
						`Package "${packageInfo.savedPackage.kodyId}" does not declare secret mount "${credential.alias}".`,
					),
				)
			}
			// The alias is not a stamp key. Once this package carries a credential
			// stamp, the mounted secret name must be a declared kody.credentials
			// slot (kind secret, signing, or omitted). A name that is not
			// declared fails closed. The mount's package or session scope does
			// not skip that check, and resolution still reads only the current
			// manifest's secretMounts.
			yield* legacy('assertCredentialUsesDeclared', () =>
				assertCredentialUsesDeclared({
					env: input.env,
					request: input.actor,
					orgId: input.orgId,
					packageId,
					references: [{ use: 'secret', name: mount.name, scope: null }],
				}),
			)
			subject.name = mount.name
			const storageContext: StorageContext = {
				sessionId: callerContext.storageContext?.sessionId ?? null,
				appId: callerContext.storageContext?.appId ?? null,
				packageId,
				storageId: callerContext.storageContext?.storageId ?? null,
			}
			const credentialId = yield* legacy('pickLegacyMappedKey', () =>
				pickLegacyMappedKey({
					env: input.env,
					request: input.actor,
					packageId,
					reference: { name: mount.name, scope: mount.scope },
				}),
			)
			const mountLookup = {
				name: mount.name,
				credentialId: credentialId ?? undefined,
				scope: mount.scope,
				storageContext,
			}
			const lookup = credentialId
				? yield* findSecretByName(call, mountLookup)
				: {
						owner: 'org' as const,
						ownerId: input.orgId,
						...(yield* legacy('findSecretForUse', () =>
							findSecretForUse({
								...mountLookup,
								env: input.env,
								userId: input.orgId,
							}),
						)),
					}
			const found = lookup.found
			const missing = Effect.fn('secret-resolvers.missing')(function* () {
				return new PackageSecretMissingError(
					yield* legacy('createUnresolvedSecretMessage', () =>
						createUnresolvedSecretMessage({
							env: input.env,
							userId: input.orgId,
							name: mount.name,
							scope: mount.scope,
							storageContext,
							baseUrl: input.baseUrl,
						}),
					),
				)
			})
			// The placeholder carries name+scope only, never the owner id (that
			// would be caller-forgeable).
			const scope = found.scope ?? mount.scope ?? 'user'
			return {
				authorize: Effect.fn('secret-resolvers.authorize')(function* () {
					yield* authorizeSecretNameUse(call, lookup)
					if (!found.found) return yield* Effect.fail(yield* missing())
					yield* legacy('assertPackageCanAccessResolvedSecret', () =>
						assertPackageCanAccessResolvedSecret({
							env: input.env,
							baseUrl: input.baseUrl,
							orgSlug: secretPageOrgSlugFromCaller(callerContext),
							userId: lookup.ownerId,
							storageContext,
							authorityPackageId: packageId,
							runContextPackageId: input.runContextPackageId,
							secretName: lookup.storedName ?? mount.name,
							resolved: found,
						}),
					)
				}),
				apply: Effect.fn('secret-resolvers.apply')(function* () {
					const access = credential.access ?? 'value'
					switch (access) {
						case 'presence':
							break
						case 'value': {
							// `.get` proves the stored value still decrypts; the value
							// itself stays on the host.
							const resolved = yield* legacy('lookup.readValue', () =>
								lookup.readValue(),
							)
							if (!isFoundSecret(resolved))
								return yield* Effect.fail(yield* missing())
							break
						}
						default: {
							const exhaustive: never = access
							return yield* Effect.fail(
								new Error(
									`Unhandled package secret access: ${String(exhaustive)}`,
								),
							)
						}
					}
					return {
						alias: credential.alias,
						name: mount.name,
						ref: buildSecretPlaceholder({ name: mount.name, scope }),
						scope,
						packageId: packageInfo.savedPackage.id,
						kodyId: packageInfo.savedPackage.kodyId,
					}
				}),
			}
		}),
		isFound: () => true,
	}

export const vaultSecretResolver: EffectCredentialResolver<'provider-secret'> =
	{
		auditSubject: (credential) => ({
			use: credential.use,
			resourceType: 'secret-provider',
			// Validated inside the audited resolve; building the subject must not throw.
			name: credential.provider.trim().toLowerCase(),
			credentialId: null,
			details: { host: credential.requestHost ?? null },
		}),
		resolve: Effect.fn('secret-resolvers.resolve')(function* (
			call: ResolverCall<CredentialTargetFor<'provider-secret'>>,
		) {
			const { input, credential } = call
			const request = input.actor
			if (!request) {
				return yield* Effect.fail(
					new Error('Provider secrets require the fetching run request.'),
				)
			}
			const binding = yield* legacy('getSecretProviderBinding', () =>
				getSecretProviderBinding(input.env.APP_DB, {
					userId: input.orgId,
					providerId: normalizeProviderId(credential.provider),
				}),
			)
			return {
				// The binding is the credential: Use on it before any decrypt or
				// provider invoke. A missing binding is checked like any credential
				// that was not found, then fails inside resolveProviderSecret.
				authorize: Effect.fn('secret-resolvers.authorize')(function* () {
					yield* legacy('authorizeActorUse', () =>
						authorizeActorUse(call, binding?.credentialId ?? null),
					)
					if (binding) {
						const placement = yield* legacy(
							'resolveEffectiveFillPlacement',
							() =>
								resolveEffectiveFillPlacement({
									db: call.input.env.APP_DB,
									credentialId: binding.credentialId,
									stored: binding.placement,
								}),
						)
						const refusalLinks: FillPlacementRefusalLinks = {
							baseUrl: input.baseUrl,
							orgSlug: refusalLinkOrgSlug({
								actor: call.input.actor,
								orgId: call.input.orgId,
							}),
						}
						rememberFetchFillPlacement({
							actor: call.input.actor,
							orgId: call.input.orgId,
							packageStamp: call.input.packageStamp,
							credential,
							placement,
							credentialId: binding.credentialId,
							refusalLinks,
						})
						if (credential.fillSites && credential.fillSites.length > 0) {
							enforceFillPlacement({
								env: call.input.env,
								credentialName: `secret/${normalizeProviderId(credential.provider)}`,
								credentialId: binding.credentialId,
								slot: null,
								placement,
								sites: credential.fillSites,
								surface: 'placeholder',
								links: refusalLinks,
							})
						}
					}
				}),
				apply: Effect.fn('secret-resolvers.apply')(function* () {
					const resolved = yield* legacy('resolveProviderSecret', () =>
						resolveProviderSecret({
							env: input.env,
							baseUrl: input.baseUrl,
							userId: input.orgId,
							request,
							provider: credential.provider,
							binding,
							ref: credential.ref,
							storageContext: credential.storageContext,
							// Claimed packages are held to their grants too; only Use differs.
							authorityPackageId: input.packageStamp?.packageId ?? null,
							invokeProvider: invokeSealedSecretProvider,
						}),
					)
					const host = credential.requestHost
					if (host) {
						if (resolved.hosts.length === 0) {
							return yield* Effect.fail(
								new SecretProviderHostDeniedError(
									createProviderNoWebsitesMessage(resolved.provider),
								),
							)
						}
						if (!providerHostsAllowRequestHost(resolved.hosts, host)) {
							return yield* Effect.fail(
								new SecretProviderHostDeniedError(
									createProviderHostDeniedMessage({
										providerId: resolved.provider,
										host,
									}),
								),
							)
						}
					}
					return resolved
				}),
			}
		}),
		isFound: () => true,
	}
