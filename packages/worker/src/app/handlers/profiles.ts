/**
 * Website adapter for the Agent profiles page (ADR 0092). Mutations use the
 * profile and access capabilities or token operations. The profile list, token
 * list, and grant choices load separately.
 */
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	callCapabilityAsWebsite,
	websiteCapabilityContext,
} from '#app/website-capability.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	chatCreationPermissions,
	chatRoomPermissions,
} from '@kody-internal/shared/org-permissions.ts'
import {
	canSeeResource,
	checkOrgWide,
	listScopeIncludes,
	computeEffectivePermissions,
	hasOwnerAuthority,
	packageResource,
	resourceListScope,
} from '#worker/authorization/authorize.ts'
import { getStaticRegistry } from '#mcp/capabilities/registry.ts'
import { listCredentialsForViewer } from '#worker/credentials/credential-list.ts'
import { listCredentialProviderBindings } from '#worker/credentials/credential-provider-bindings.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { createApiInvocationContext } from '#worker/open-api/context.ts'
import { invokeApiOperation } from '#worker/open-api/invoke.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import {
	chatGrantOptions,
	visibleChatGrantLabels,
} from '#worker/orgs/chat-grant-targets.ts'
import { chatEnabled } from '#worker/chat/feature.ts'
import { isChatPermission } from '#universal/chat-permissions.ts'
import { experimentOffMessage } from '#universal/feature-flags/experiments.ts'
import { loadOrgBindingForSlug, type OrgBinding } from '#worker/orgs/repo.ts'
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
const maxChatGrantOptions = 200

async function loadScope(input: ScopedInput): Promise<ProfilesScope | null> {
	const binding = await loadOrgBindingForSlug(
		input.env.APP_DB,
		input.user.mcpUser.userId,
		input.orgSlug,
	)
	if (!binding) return null
	return {
		ctx: websiteCapabilityContext({ ...input, orgBinding: binding }),
		binding,
		personal: await isPersonalOrg(input.env.APP_DB, binding.org.id),
	}
}

async function callProfileCapability(
	scope: ProfilesScope,
	name:
		| 'profileList'
		| 'profileCreate'
		| 'profileUpdate'
		| 'profileRevoke'
		| 'accessGrant'
		| 'accessRevoke',
	args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
	const registry = await getStaticRegistry()
	const capability = registry.capabilityMap[name]
	if (!capability) throw new Error(`Missing capability ${name}`)
	const result = await callCapabilityAsWebsite(scope.ctx, capability, args)
	return result && typeof result === 'object'
		? (result as Record<string, unknown>)
		: {}
}

async function callTokenOperation(
	scope: ProfilesScope,
	env: Env,
	operationId: 'tokenList' | 'tokenCreate' | 'tokenRevoke',
	params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
	const callerContext = scope.ctx.callerContext
	const user = callerContext.user
	if (!user) throw new Error('Profile tokens need a signed-in person.')
	const result = await invokeApiOperation({
		operationId,
		params,
		ctx: createApiInvocationContext({
			env,
			callerContext: { ...callerContext, user },
			principal: { kind: 'mcp' },
		}),
	})
	return result && typeof result === 'object'
		? (result as Record<string, unknown>)
		: {}
}

function failureOf(error: unknown): ProfilesFailure | null {
	const failure = readExecutionContextFailure(error)
	if (!failure) return null
	return { ok: false, error: failure.error, message: failure.message }
}

async function runScoped<T>(
	input: ScopedInput,
	run: (scope: ProfilesScope) => Promise<T>,
): Promise<T | ProfilesFailure> {
	const scope = await loadScope(input)
	if (!scope)
		return { ok: false, error: 'not_found', message: 'Organization not found.' }
	try {
		return await run(scope)
	} catch (error) {
		const failure = failureOf(error)
		if (failure) return failure
		throw error
	}
}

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

async function packageLabels(
	db: D1Database,
	org: { id: string; slug: string },
	ids: Array<string>,
) {
	const labels = new Map<string, { label: string; href: string }>()
	if (!ids.length) return labels
	const rows = []
	for (const batch of chunks(ids)) {
		const result = await db
			.prepare(
				`SELECT id, name, kody_id FROM saved_packages
				 WHERE user_id = ? AND id IN (${inList(batch)})${andLiveDeletedAtSql()}`,
			)
			.bind(org.id, ...batch)
			.all<{ id: string; name: string; kody_id: string }>()
		rows.push(...(result.results ?? []))
	}
	for (const row of rows) {
		labels.set(row.id, {
			label: row.name,
			href: routes.communityPackage.href({
				username: org.slug,
				kodyId: row.kody_id,
			}),
		})
	}
	return labels
}

async function usernames(db: D1Database, ids: Array<string>) {
	const names = new Map<string, string>()
	if (!ids.length) return names
	for (const batch of chunks(ids)) {
		const rows = await db
			.prepare(
				`SELECT stable_user_id, username FROM users
				 WHERE stable_user_id IN (${inList(batch)})${andLiveDeletedAtSql()}`,
			)
			.bind(...batch)
			.all<{ stable_user_id: string; username: string }>()
		for (const row of rows.results ?? []) {
			names.set(row.stable_user_id, row.username)
		}
	}
	return names
}

async function toProfileItems(
	env: Env,
	request: RequestContext | null,
	orgSlug: string,
	orgId: string,
	raw: Array<Record<string, unknown>>,
): Promise<Array<ProfileItem>> {
	const db = env.APP_DB
	const packageIds = new Set<string>()
	const roomIds = new Set<string>()
	const people = new Set<string>()
	for (const profile of raw) {
		const acting = text(profile.actingUserId)
		if (acting) people.add(acting)
		for (const grant of rawProfiles(profile.grants)) {
			const id = text(grant.resourceId)
			if (grant.resourceType === 'package' && id) packageIds.add(id)
			if (grant.resourceType === 'chat' && id) roomIds.add(id)
		}
	}
	const [packages, handles, rooms] = await Promise.all([
		packageLabels(db, { id: orgId, slug: orgSlug }, [...packageIds]),
		usernames(db, [...people]),
		request
			? visibleChatGrantLabels({ env, request }, [...roomIds])
			: new Map<string, string>(),
	])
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
						(resourceType === 'chat' ? rooms.get(resourceId) : null) ??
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
}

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

async function loadGrantOptions(
	env: Env,
	request: RequestContext | null | undefined,
	orgId: string,
	orgSlug: string,
): Promise<Array<ProfileGrantOption>> {
	const [packages, secretOptions, chat] = await Promise.all([
		loadPackageGrantOptions(env, request, orgId),
		loadSecretGrantOptions(env, request, orgId),
		loadChatGrantOptions(env, request),
	])
	return [
		{
			resourceType: 'org',
			resourceId: orgId,
			label: `@${orgSlug} (org-level)`,
			permissions: [...profileOrgLevelAllowlist, ...chat.creation],
		},
		...packages.map((row) => ({
			resourceType: 'package',
			resourceId: row.id,
			label: row.name,
			permissions: [...packageCollaboratorPermissions],
		})),
		...secretOptions,
		...chat.rooms,
	]
}

/** A profile can receive only the permissions its person has in each room. */
async function loadChatGrantOptions(
	env: Env,
	request: RequestContext | null | undefined,
) {
	if (!request || !(await chatEnabled(env.APP_DB, request)))
		return { creation: [], rooms: [] }
	const access = await computeEffectivePermissions({ env, request })
	const rooms = await chatGrantOptions(
		env.APP_DB,
		access,
		'chat:read',
		maxChatGrantOptions,
	)
	const scopes = chatRoomPermissions.map((permission) => ({
		permission,
		scope: resourceListScope(access, permission, 'chat'),
	}))
	return {
		creation: chatCreationPermissions.filter(
			(permission) => checkOrgWide(access, permission).allowed,
		),
		rooms: Array.from(rooms, ([resourceId, label]) => ({
			resourceType: 'chat',
			resourceId,
			label,
			permissions: scopes
				.filter(({ scope }) => listScopeIncludes(scope, resourceId))
				.map(({ permission }) => permission),
		})),
	}
}

/** Org packages the person can see, as package lists show them. */
async function loadPackageGrantOptions(
	env: Env,
	request: RequestContext | null | undefined,
	orgId: string,
) {
	if (!request) return []
	const [rows, access] = await Promise.all([
		env.APP_DB.prepare(
			`SELECT id, name FROM saved_packages
			 WHERE user_id = ?${andLiveDeletedAtSql()}
			 ORDER BY name ASC`,
		)
			.bind(orgId)
			.all<{ id: string; name: string }>(),
		computeEffectivePermissions({ env, request }),
	])
	return (rows.results ?? [])
		.filter((row) =>
			canSeeResource(access, packageResource({ id: row.id, userId: orgId })),
		)
		.slice(0, maxPackageGrantOptions)
}

/** Org secrets and vaults the person can use, with "read locally" (ADR 0097). */
async function loadSecretGrantOptions(
	env: Env,
	request: RequestContext | null | undefined,
	orgId: string,
): Promise<Array<ProfileGrantOption>> {
	if (!request) return []
	const [credentials, providers] = await Promise.all([
		listCredentialsForViewer({ env, request }),
		listCredentialProviderBindings(env.APP_DB, orgId),
	])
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
}

export async function loadProfileGrantOptions(input: ScopedInput) {
	const scope = await loadScope(input)
	if (!scope) return { notFound: true } as const
	return loadGrantOptions(
		input.env,
		scope.ctx.callerContext.request,
		scope.binding.org.id,
		input.orgSlug,
	)
}

export async function loadProfilesPageData(
	input: ScopedInput & { allMembers: boolean },
): Promise<ProfilesPageData | { notFound: true }> {
	const scope = await loadScope(input)
	if (!scope) return { notFound: true }
	const org = scope.binding.org
	const userId = input.user.mcpUser.userId
	const scopedRequest = scope.ctx.callerContext.request
	let isOwner = scope.personal
	let allMembers = false
	try {
		isOwner =
			scope.personal ||
			(scopedRequest !== null &&
				hasOwnerAuthority(
					await computeEffectivePermissions({
						env: input.env,
						request: scopedRequest,
					}),
				))
		allMembers = input.allMembers && isOwner && !scope.personal
		const viewer = { userId, username: input.user.username, isOwner }
		const listed = await callProfileCapability(
			scope,
			'profileList',
			allMembers ? { all_members: true } : {},
		)
		const profiles = await toProfileItems(
			input.env,
			scopedRequest,
			input.orgSlug,
			org.id,
			rawProfiles(listed.profiles),
		)
		return {
			orgSlug: input.orgSlug,
			orgId: org.id,
			personalOrg: scope.personal,
			viewer,
			allMembers,
			profiles,
			listError: null,
		}
	} catch (error) {
		const failure = failureOf(error)
		if (!failure) throw error
		return {
			orgSlug: input.orgSlug,
			orgId: org.id,
			personalOrg: scope.personal,
			viewer: { userId, username: input.user.username, isOwner },
			allMembers,
			profiles: [],
			listError: failure.message,
		}
	}
}

export async function loadProfileTokens(input: ScopedInput) {
	const scope = await loadScope(input)
	if (!scope) return { notFound: true } as const
	const result = await callTokenOperation(scope, input.env, 'tokenList', {
		include_inactive: true,
	})
	const tokens = toTokenItems(result.tokens, scope.binding.org.id)
	if (!tokens.some((token) => token.scopes.some(isChatPermission)))
		return tokens
	const request = scope.ctx.callerContext.request
	if (request && (await chatEnabled(input.env.APP_DB, request))) return tokens
	return tokens.map((token) => ({
		...token,
		scopes: token.scopes.filter((permission) => !isChatPermission(permission)),
	}))
}

export type ProfileGrantInput = {
	resourceType: string
	resourceId: string
	permissions: Array<string>
}

export async function createProfileForUser(
	input: ScopedInput & {
		name: string
		parentProfileId: string | null
		expiresAt: string | null
		grants: Array<ProfileGrantInput>
	},
) {
	return runScoped(input, async (scope) => {
		const created = await callProfileCapability(scope, 'profileCreate', {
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
	})
}

export async function shortenProfileExpiryForUser(
	input: ScopedInput & { profileId: string; expiresAt: string },
) {
	return runScoped(input, async (scope) => {
		await callProfileCapability(scope, 'profileUpdate', {
			profile_id: input.profileId,
			expires_at: input.expiresAt,
		})
		return { ok: true as const }
	})
}

export async function revokeProfileForUser(
	input: ScopedInput & { profileId: string },
) {
	return runScoped(input, async (scope) => {
		await callProfileCapability(scope, 'profileRevoke', {
			profile_id: input.profileId,
		})
		return { ok: true as const }
	})
}

export async function grantProfileAccessForUser(
	input: ScopedInput & { profileId: string; grant: ProfileGrantInput },
) {
	return runScoped(input, async (scope) => {
		await callProfileCapability(scope, 'accessGrant', {
			resource_type: input.grant.resourceType,
			resource_id: input.grant.resourceId,
			subject_type: 'profile',
			subject_id: input.profileId,
			permissions: input.grant.permissions,
		})
		return { ok: true as const }
	})
}

export async function revokeProfileGrantForUser(
	input: ScopedInput & { grantId: string },
) {
	return runScoped(input, async (scope) => {
		await callProfileCapability(scope, 'accessRevoke', {
			grant_id: input.grantId,
		})
		return { ok: true as const }
	})
}

/** The plaintext comes back once, to this response only; never log it. */
export async function createProfileTokenForUser(
	input: ScopedInput & {
		profileId: string
		name: string
		scopes: Array<string>
		lifetime: 'short' | 'long'
	},
) {
	return runScoped(input, async (scope) => {
		const request = scope.ctx.callerContext.request
		if (
			input.scopes.some(isChatPermission) &&
			(!request || !(await chatEnabled(input.env.APP_DB, request)))
		) {
			return {
				ok: false as const,
				error: 'feature_disabled',
				message: experimentOffMessage('chat'),
			}
		}
		const created = await callTokenOperation(scope, input.env, 'tokenCreate', {
			name: input.name,
			profile_id: input.profileId,
			scopes: input.scopes,
			lifetime: input.lifetime,
		})
		const token = text(created.token)
		const id = text(created.id)
		if (!token || !id) throw new Error('tokenCreate returned no token.')
		return { ok: true as const, tokenId: id, token }
	})
}

export async function revokeProfileTokenForUser(
	input: ScopedInput & { tokenId: string },
) {
	return runScoped(input, async (scope) => {
		const listed = await callTokenOperation(scope, input.env, 'tokenList', {
			include_inactive: true,
		})
		const bound = toTokenItems(listed.tokens, scope.binding.org.id).some(
			(token) => token.id === input.tokenId,
		)
		if (!bound)
			return {
				ok: false as const,
				error: 'not_found',
				message: 'That profile token was not found.',
			}
		await callTokenOperation(scope, input.env, 'tokenRevoke', {
			token_id: input.tokenId,
		})
		return { ok: true as const }
	})
}
