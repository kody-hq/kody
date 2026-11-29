import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
/**
 * Website adapter for the Agent profiles page (ADR 0092). Mutations use the
 * profile and access capabilities or token operations; the loader also reads
 * data for the page's grant picker and display.
 */
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	callCapabilityAsWebsite,
	websiteCapabilityContext,
} from '#app/website-capability.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { getStaticRegistry } from '#mcp/capabilities/registry.ts'
import { listCredentialsForViewer } from '#worker/credentials/credential-list.ts'
import { listCredentialProviderBindings } from '#worker/credentials/credential-provider-bindings.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { createApiInvocationContext } from '#worker/open-api/context.ts'
import { invokeApiOperation } from '#worker/open-api/invoke.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import { loadOrgBindingForSlug, type OrgBinding } from '#worker/orgs/repo.ts'
import { isProfilesEnabledFor } from '#worker/profiles/flag.ts'
import { profileOrgLevelAllowlist } from '#worker/profiles/rules.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { packageCollaboratorPermissions } from '#universal/package-collaborators.ts'
import type {
	ProfileGrantOption,
	ProfileItem,
	ProfilesPageData,
	ProfileStatus,
	ProfileTokenItem,
} from '#universal/profiles.ts'
import { routes } from '#universal/routes.ts'
import { readExecutionContextFailure } from './execution-contexts.ts'

type AppUser = NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>

type ScopedInput = {
	env: Env
	request: Request
	user: AppUser
	orgSlug: string
}

type ProfilesScope = {
	ctx: CapabilityContext
	binding: OrgBinding
	personal: boolean
}

export type ProfilesFailure = {
	ok: false
	error: string
	message: string
}

const profileStatuses = new Set<ProfileStatus>([
	'active',
	'expired',
	'revoked',
	'parent_inactive',
])

/** Packages offered as grants on a new top-level profile. */
const maxPackageGrantOptions = 200
const maxSecretGrantOptions = 200

const loadScope = Effect.fn('profiles.loadScope')(function* (
	input: ScopedInput,
): Effect.fn.Return<ProfilesScope | null, unknown> {
	const binding = yield* legacy(
		'profiles.loadScope.loadOrgBindingForSlug',
		() =>
			loadOrgBindingForSlug(
				input.env.APP_DB,
				input.user.mcpUser.userId,
				input.orgSlug,
			),
	)
	if (!binding) return null
	return {
		ctx: websiteCapabilityContext({ ...input, orgBinding: binding }),
		binding,
		personal: yield* legacy('profiles.loadScope.isPersonalOrg', () =>
			isPersonalOrg(input.env.APP_DB, binding.org.id),
		),
	}
})

const callProfileCapability = Effect.fn('profiles.callProfileCapability')(
	function* (
		scope: ProfilesScope,
		name:
			| 'profileList'
			| 'profileCreate'
			| 'profileUpdate'
			| 'profileRevoke'
			| 'accessGrant'
			| 'accessRevoke',
		args: Record<string, unknown>,
	): Effect.fn.Return<Record<string, unknown>, unknown> {
		const registry = yield* legacy(
			'profiles.callProfileCapability.getStaticRegistry',
			() => getStaticRegistry(),
		)
		const capability = registry.capabilityMap[name]
		if (!capability)
			return yield* Effect.fail(new Error(`Missing capability ${name}`))
		const result = yield* legacy(
			'profiles.callProfileCapability.callCapabilityAsWebsite',
			() => callCapabilityAsWebsite(scope.ctx, capability, args),
		)
		return result && typeof result === 'object'
			? (result as Record<string, unknown>)
			: {}
	},
)

const callTokenOperation = Effect.fn('profiles.callTokenOperation')(function* (
	scope: ProfilesScope,
	env: Env,
	operationId: 'tokenList' | 'tokenCreate' | 'tokenRevoke',
	params: Record<string, unknown>,
): Effect.fn.Return<Record<string, unknown>, unknown> {
	const callerContext = scope.ctx.callerContext
	const user = callerContext.user
	if (!user)
		return yield* Effect.fail(
			new Error('Profile tokens need a signed-in person.'),
		)
	const result = yield* legacy(
		'profiles.callTokenOperation.invokeApiOperation',
		() =>
			invokeApiOperation({
				operationId,
				params,
				ctx: createApiInvocationContext({
					env,
					callerContext: { ...callerContext, user },
					principal: { kind: 'mcp' },
				}),
			}),
	)
	return result && typeof result === 'object'
		? (result as Record<string, unknown>)
		: {}
})

function failureOf(error: unknown): ProfilesFailure | null {
	const failure = readExecutionContextFailure(error)
	if (!failure) return null
	return { ok: false, error: failure.error, message: failure.message }
}

const runScoped = Effect.fn('profiles.runScoped')(function* <T>(
	input: ScopedInput,
	run: (scope: ProfilesScope) => Effect.Effect<T, unknown>,
): Effect.fn.Return<T | ProfilesFailure, unknown> {
	const scope = yield* loadScope(input)
	if (!scope)
		return {
			ok: false as const,
			error: 'not_found' as const,
			message: 'Organization not found.',
		}
	return yield* Effect.gen(function* () {
		return yield* run(scope)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				const failure = failureOf(error)
				if (failure) return failure
				return yield* Effect.fail(error)
			}),
		),
	)
})

function text(value: unknown): string | null {
	return typeof value === 'string' && value ? value : null
}

function rawProfiles(value: unknown): Array<Record<string, unknown>> {
	return Array.isArray(value)
		? value.filter(
				(entry): entry is Record<string, unknown> =>
					Boolean(entry) && typeof entry === 'object',
			)
		: []
}

function inList(ids: ReadonlyArray<string>) {
	return ids.map(() => '?').join(', ')
}

/** D1 binds at most 100 parameters per statement. */
function chunks<T>(items: ReadonlyArray<T>, size = 90) {
	const out: Array<Array<T>> = []
	for (let i = 0; i < items.length; i += size)
		out.push(items.slice(i, i + size))
	return out
}

const packageLabels = Effect.fn('profiles.packageLabels')(function* (
	db: D1Database,
	orgSlug: string,
	ids: Array<string>,
) {
	const labels = new Map<string, { label: string; href: string }>()
	if (!ids.length) return labels
	const rows = []
	for (const batch of chunks(ids)) {
		const result = yield* d1('profiles.packageLabels.all', () =>
			db
				.prepare(
					`SELECT id, name, kody_id FROM saved_packages
				 WHERE id IN (${inList(batch)})${andLiveDeletedAtSql()}`,
				)
				.bind(...batch)
				.all<{ id: string; name: string; kody_id: string }>(),
		).pipe(Effect.mapError(outboundCause))
		rows.push(...(result.results ?? []))
	}
	for (const row of rows) {
		labels.set(row.id, {
			label: row.name,
			href: routes.communityPackage.href({
				username: orgSlug,
				kodyId: row.kody_id,
			}),
		})
	}
	return labels
})

const usernames = Effect.fn('profiles.usernames')(function* (
	db: D1Database,
	ids: Array<string>,
) {
	const names = new Map<string, string>()
	if (!ids.length) return names
	for (const batch of chunks(ids)) {
		const rows = yield* d1('profiles.usernames.all', () =>
			db
				.prepare(
					`SELECT stable_user_id, username FROM users
				 WHERE stable_user_id IN (${inList(batch)})${andLiveDeletedAtSql()}`,
				)
				.bind(...batch)
				.all<{ stable_user_id: string; username: string }>(),
		).pipe(Effect.mapError(outboundCause))
		for (const row of rows.results ?? []) {
			names.set(row.stable_user_id, row.username)
		}
	}
	return names
})

const toProfileItems = Effect.fn('profiles.toProfileItems')(function* (
	db: D1Database,
	orgSlug: string,
	orgId: string,
	raw: Array<Record<string, unknown>>,
): Effect.fn.Return<Array<ProfileItem>, unknown> {
	const packageIds = new Set<string>()
	const people = new Set<string>()
	for (const profile of raw) {
		const acting = text(profile.actingUserId)
		if (acting) people.add(acting)
		for (const grant of rawProfiles(profile.grants)) {
			const id = text(grant.resourceId)
			if (grant.resourceType === 'package' && id) packageIds.add(id)
		}
	}
	const [packages, handles] = yield* Effect.all(
		[packageLabels(db, orgSlug, [...packageIds]), usernames(db, [...people])],
		{ concurrency: 'unbounded' },
	)
	return raw.flatMap((profile) => {
		const id = text(profile.id)
		const name = text(profile.name)
		const actingUserId = text(profile.actingUserId)
		const status = profile.status as ProfileStatus
		if (!id || !name || !actingUserId || !profileStatuses.has(status)) return []
		const grants = rawProfiles(profile.grants).flatMap((grant) => {
			const resourceType = text(grant.resourceType)
			const resourceId = text(grant.resourceId)
			if (!resourceType || !resourceId) return []
			const permissions = Array.isArray(grant.permissions)
				? grant.permissions.filter(
						(permission): permission is string =>
							typeof permission === 'string',
					)
				: []
			const pkg =
				resourceType === 'package' ? packages.get(resourceId) : undefined
			return [
				{
					grantId: text(grant.grantId),
					resourceType,
					resourceId,
					permissions,
					label:
						pkg?.label ??
						(resourceType === 'org' && resourceId === orgId
							? `@${orgSlug}`
							: null),
					href: pkg?.href ?? null,
				},
			]
		})
		const chain = rawProfiles(profile.chain).flatMap((entry) => {
			const entryId = text(entry.id)
			const entryName = text(entry.name)
			return entryId && entryName ? [{ id: entryId, name: entryName }] : []
		})
		return [
			{
				id,
				name,
				parentProfileId: text(profile.parentProfileId),
				actingUserId,
				actingHandle: handles.get(actingUserId) ?? null,
				depth: typeof profile.depth === 'number' ? profile.depth : 1,
				status,
				expiresAt: text(profile.expiresAt),
				effectiveExpiresAt: text(profile.effectiveExpiresAt),
				revokedAt: text(profile.revokedAt),
				createdAt: text(profile.createdAt) ?? '',
				chain,
				grants,
			},
		]
	})
})

function toTokenItems(value: unknown, orgId: string): Array<ProfileTokenItem> {
	return rawProfiles(value).flatMap((token) => {
		const id = text(token.id)
		const profileId = text(token.profile_id)
		const status = token.status
		if (
			!id ||
			!profileId ||
			token.org_id !== orgId ||
			(status !== 'active' && status !== 'expired' && status !== 'revoked')
		)
			return []
		return [
			{
				id,
				name: text(token.name) ?? id,
				profileId,
				status,
				scopes: Array.isArray(token.scopes)
					? token.scopes.filter(
							(scope): scope is string => typeof scope === 'string',
						)
					: [],
				expiresAt: text(token.expires_at) ?? '',
				maxExpiresAt: text(token.max_expires_at) ?? '',
				lastUsedAt: text(token.last_used_at),
				createdAt: text(token.created_at) ?? '',
			},
		]
	})
}

const loadGrantOptions = Effect.fn('profiles.loadGrantOptions')(function* (
	env: Env,
	request: RequestContext | null | undefined,
	orgId: string,
	orgSlug: string,
): Effect.fn.Return<Array<ProfileGrantOption>, unknown> {
	const db = env.APP_DB
	const packages = yield* d1('profiles.loadGrantOptions.all', () =>
		db
			.prepare(
				`SELECT id, name FROM saved_packages
			 WHERE user_id = ?${andLiveDeletedAtSql()}
			 ORDER BY name ASC LIMIT ?`,
			)
			.bind(orgId, maxPackageGrantOptions)
			.all<{ id: string; name: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return [
		{
			resourceType: 'org',
			resourceId: orgId,
			label: `@${orgSlug} (org-level)`,
			permissions: [...profileOrgLevelAllowlist],
		},
		...(packages.results ?? []).map((row) => ({
			resourceType: 'package',
			resourceId: row.id,
			label: row.name,
			permissions: [...packageCollaboratorPermissions],
		})),
		...(yield* loadSecretGrantOptions(env, request, orgId)),
	]
})

/** Org secrets and vaults the person can use, with "read locally" (ADR 0097). */
const loadSecretGrantOptions = Effect.fn('profiles.loadSecretGrantOptions')(
	function* (
		env: Env,
		request: RequestContext | null | undefined,
		orgId: string,
	): Effect.fn.Return<Array<ProfileGrantOption>, unknown> {
		if (!request) return []
		const [credentials, providers] = yield* Effect.all(
			[
				legacy('profiles.loadSecretGrantOptions.listCredentialsForViewer', () =>
					listCredentialsForViewer({ env, request }),
				),
				legacy(
					'profiles.loadSecretGrantOptions.listCredentialProviderBindings',
					() => listCredentialProviderBindings(env.APP_DB, orgId),
				),
			],
			{ concurrency: 'unbounded' },
		)
		const permissions = ['secret:use', 'secret:read_local']
		return [
			...credentials
				.filter(
					(item) =>
						item.kind === 'secret' &&
						item.scope === 'org' &&
						item.packageId === null,
				)
				.slice(0, maxSecretGrantOptions)
				.map((item) => ({
					resourceType: 'credential',
					resourceId: item.id,
					label: item.name,
					permissions,
				})),
			...providers.map((binding) => ({
				resourceType: 'credential',
				resourceId: binding.id,
				label: binding.provider ?? binding.providerId,
				permissions,
			})),
		]
	},
)

export const loadProfilesPageData = Effect.fn('profiles.loadProfilesPageData')(
	function* (
		input: ScopedInput & { allMembers: boolean },
	): Effect.fn.Return<ProfilesPageData | { notFound: true }, unknown> {
		const scope = yield* loadScope(input)
		if (!scope) return { notFound: true as const }
		const db = input.env.APP_DB
		const org = scope.binding.org
		const userId = input.user.mcpUser.userId
		if (
			!(yield* legacy(
				'profiles.loadProfilesPageData.isProfilesEnabledFor',
				() => isProfilesEnabledFor(db, userId, org.id),
			))
		) {
			return { enabled: false as const, orgSlug: input.orgSlug }
		}
		const isOwner =
			scope.personal ||
			scope.binding.role === 'owner' ||
			scope.binding.role === 'admin'
		const allMembers = input.allMembers && isOwner && !scope.personal
		const viewer = { userId, username: input.user.username, isOwner }
		return yield* Effect.gen(function* () {
			const [listed, tokens, grantOptions] = yield* Effect.all(
				[
					callProfileCapability(
						scope,
						'profileList',
						allMembers ? { all_members: true } : {},
					),
					callTokenOperation(scope, input.env, 'tokenList', {
						include_inactive: true,
					}),
					loadGrantOptions(
						input.env,
						scope.ctx.callerContext.request,
						org.id,
						input.orgSlug,
					),
				],
				{ concurrency: 'unbounded' },
			)
			return {
				enabled: true as const,
				orgSlug: input.orgSlug,
				orgId: org.id,
				personalOrg: scope.personal,
				viewer,
				allMembers,
				profiles: yield* toProfileItems(
					db,
					input.orgSlug,
					org.id,
					rawProfiles(listed.profiles),
				),
				tokens: toTokenItems(tokens.tokens, org.id),
				grantOptions,
				listError: null,
			}
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					const failure = failureOf(error)
					if (!failure) return yield* Effect.fail(error)
					return {
						enabled: true as const,
						orgSlug: input.orgSlug,
						orgId: org.id,
						personalOrg: scope.personal,
						viewer,
						allMembers,
						profiles: [],
						tokens: [],
						grantOptions: [],
						listError: failure.message,
					}
				}),
			),
		)
	},
)

export type ProfileGrantInput = {
	resourceType: string
	resourceId: string
	permissions: Array<string>
}

export const createProfileForUser = Effect.fn('profiles.createProfileForUser')(
	function* (
		input: ScopedInput & {
			name: string
			parentProfileId: string | null
			expiresAt: string | null
			grants: Array<ProfileGrantInput>
		},
	) {
		return yield* runScoped(
			input,
			Effect.fnUntraced(function* (scope) {
				const created = yield* callProfileCapability(scope, 'profileCreate', {
					name: input.name,
					...(input.parentProfileId
						? { parent_profile_id: input.parentProfileId }
						: {}),
					...(input.expiresAt ? { expires_at: input.expiresAt } : {}),
					grants: input.grants.map((grant) => ({
						resource_type: grant.resourceType,
						resource_id: grant.resourceId,
						permissions: grant.permissions,
					})),
				})
				return { ok: true as const, profileId: text(created.id) }
			}),
		)
	},
)

export const shortenProfileExpiryForUser = Effect.fn(
	'profiles.shortenProfileExpiryForUser',
)(function* (input: ScopedInput & { profileId: string; expiresAt: string }) {
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			yield* callProfileCapability(scope, 'profileUpdate', {
				profile_id: input.profileId,
				expires_at: input.expiresAt,
			})
			return { ok: true as const }
		}),
	)
})

export const revokeProfileForUser = Effect.fn('profiles.revokeProfileForUser')(
	function* (input: ScopedInput & { profileId: string }) {
		return yield* runScoped(
			input,
			Effect.fnUntraced(function* (scope) {
				yield* callProfileCapability(scope, 'profileRevoke', {
					profile_id: input.profileId,
				})
				return { ok: true as const }
			}),
		)
	},
)

export const grantProfileAccessForUser = Effect.fn(
	'profiles.grantProfileAccessForUser',
)(function* (
	input: ScopedInput & { profileId: string; grant: ProfileGrantInput },
) {
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			yield* callProfileCapability(scope, 'accessGrant', {
				resource_type: input.grant.resourceType,
				resource_id: input.grant.resourceId,
				subject_type: 'profile',
				subject_id: input.profileId,
				permissions: input.grant.permissions,
			})
			return { ok: true as const }
		}),
	)
})

export const revokeProfileGrantForUser = Effect.fn(
	'profiles.revokeProfileGrantForUser',
)(function* (input: ScopedInput & { grantId: string }) {
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			yield* callProfileCapability(scope, 'accessRevoke', {
				grant_id: input.grantId,
			})
			return { ok: true as const }
		}),
	)
})

/** The plaintext comes back once, to this response only; never log it. */
export const createProfileTokenForUser = Effect.fn(
	'profiles.createProfileTokenForUser',
)(function* (
	input: ScopedInput & {
		profileId: string
		name: string
		scopes: Array<string>
		lifetime: 'short' | 'long'
	},
) {
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			const created = yield* callTokenOperation(
				scope,
				input.env,
				'tokenCreate',
				{
					name: input.name,
					profile_id: input.profileId,
					scopes: input.scopes,
					lifetime: input.lifetime,
				},
			)
			const token = text(created.token)
			const id = text(created.id)
			if (!token || !id)
				return yield* Effect.fail(new Error('tokenCreate returned no token.'))
			return { ok: true as const, tokenId: id, token }
		}),
	)
})

export const revokeProfileTokenForUser = Effect.fn(
	'profiles.revokeProfileTokenForUser',
)(function* (input: ScopedInput & { tokenId: string }) {
	return yield* runScoped(
		input,
		Effect.fnUntraced(function* (scope) {
			const listed = yield* callTokenOperation(scope, input.env, 'tokenList', {
				include_inactive: true,
			})
			const bound = toTokenItems(listed.tokens, scope.binding.org.id).some(
				(token) => token.id === input.tokenId,
			)
			if (!bound)
				return {
					ok: false as const,
					error: 'not_found' as const,
					message: 'That profile token was not found.',
				}
			yield* callTokenOperation(scope, input.env, 'tokenRevoke', {
				token_id: input.tokenId,
			})
			return { ok: true as const }
		}),
	)
})
