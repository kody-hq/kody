import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	callCapabilityAsWebsite,
	websiteCapabilityContext,
} from '#app/website-capability.ts'
import { isMcpCallerError } from '#mcp/caller-error.ts'
import { repoCreateCapability } from '#mcp/capabilities/repo/repo-create.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { compileAccessForRequests } from '#worker/authorization/access-compile.ts'
import {
	AuthorizationError,
	checkPermission,
	computeEffectivePermissions,
} from '#worker/authorization/authorize.ts'
import { isEntitlementLimitError } from '#worker/entitlements/errors.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import {
	listOrganizationsForPerson,
	loadOrgBindingForSlug,
	loadOrgBindingsForSlugs,
	type OrgBinding,
} from '#worker/orgs/repo.ts'
import {
	buildRepositoryStartPrompt,
	repositoryCloneUrl,
	repositoryNameError,
	type RepositoryCreateOptions,
	type RepositoryCreateResult,
	type RepositoryOwnerOption,
} from '#universal/repository-create.ts'

type User = NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>

type RepositoryCreateInput = {
	env: Env
	request: Request
	user: User
}

function callerContextFor(input: RepositoryCreateInput, binding: OrgBinding) {
	return websiteCapabilityContext({ ...input, orgBinding: binding })
		.callerContext
}

const canCreateIn = Effect.fn('repository-create.canCreateIn')(function* (
	input: RepositoryCreateInput,
	binding: OrgBinding,
) {
	const callerContext = callerContextFor(input, binding)
	if (!callerContext.request) return false
	const access = yield* legacy(
		'repository-create.canCreateIn.computeEffectivePermissions',
		() =>
			computeEffectivePermissions({
				env: input.env,
				request: callerContext.request!,
			}),
	)
	return checkPermission(access, 'package:create').allowed
})

/**
 * Owners the viewer may create a repository in: their personal account first,
 * then every org where `repoCreate` would pass its `package:create` check.
 */
export const loadRepositoryCreateOptions = Effect.fn(
	'repository-create.loadRepositoryCreateOptions',
)(function* (
	input: RepositoryCreateInput,
): Effect.fn.Return<RepositoryCreateOptions, unknown> {
	const { env, user } = input
	const organizations = yield* legacy(
		'repository-create.loadRepositoryCreateOptions.listOrganizationsForPerson',
		() => listOrganizationsForPerson(env.APP_DB, user.mcpUser.userId),
	)
	const bindings = yield* legacy(
		'repository-create.loadRepositoryCreateOptions.loadOrgBindingsForSlugs',
		() =>
			loadOrgBindingsForSlugs(
				env.APP_DB,
				user.mcpUser.userId,
				organizations.map((organization) => organization.slug),
			),
	)
	const candidates = organizations.flatMap((organization) => {
		const binding = bindings.get(organization.slug.trim().toLowerCase())
		return binding ? [{ organization, binding }] : []
	})
	// One compile for every org, so each package:create check below reads
	// its permissions from the request memo instead of D1.
	yield* legacy(
		'repository-create.loadRepositoryCreateOptions.compileAccessForRequests',
		() =>
			compileAccessForRequests({
				db: env.APP_DB,
				requests: candidates.flatMap(
					({ binding }) => callerContextFor(input, binding).request ?? [],
				),
			}),
	)
	const checked = yield* Effect.forEach(
		candidates,
		Effect.fnUntraced(function* ({ organization, binding }) {
			if (!(yield* canCreateIn(input, binding))) return null
			const owner: RepositoryOwnerOption = {
				slug: organization.slug,
				displayName: organization.displayName,
				personal: organization.personal,
			}
			return owner
		}),
		{ concurrency: 'unbounded' },
	)
	const owners = checked
		.filter((owner): owner is RepositoryOwnerOption => owner !== null)
		.sort((a, b) =>
			a.personal === b.personal
				? a.slug.localeCompare(b.slug)
				: a.personal
					? -1
					: 1,
		)
	return { ok: true as const, owners }
})

/**
 * Website entry to `repoCreate`: binds the chosen owner org, then runs the
 * capability so naming, `package:create`, the repos plan limit, and the
 * duplicate check stay identical to MCP and `POST /v1/repos`.
 */
export const createWebsiteRepository = Effect.fn(
	'repository-create.createWebsiteRepository',
)(function* (
	input: RepositoryCreateInput & { ownerSlug: string; name: string },
): Effect.fn.Return<RepositoryCreateResult, unknown> {
	const nameError = repositoryNameError(input.name)
	if (nameError)
		return { ok: false as const, error: nameError, field: 'name' as const }
	const binding = yield* legacy(
		'repository-create.createWebsiteRepository.loadOrgBindingForSlug',
		() =>
			loadOrgBindingForSlug(
				input.env.APP_DB,
				input.user.mcpUser.userId,
				input.ownerSlug,
			),
	)
	const ownerRefused = {
		ok: false as const,
		error: "You can't create repositories in that account.",
		field: 'owner' as const,
	}
	if (!binding?.org.slug) return ownerRefused
	let created!: Awaited<ReturnType<typeof repoCreateCapability.handler>>
	const outcome1 = yield* Effect.gen(function* () {
		created = yield* legacy(
			'repository-create.createWebsiteRepository.callCapabilityAsWebsite',
			() =>
				callCapabilityAsWebsite(
					{ ...input, orgBinding: binding },
					repoCreateCapability,
					{ name: input.name },
				),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				if (error instanceof AuthorizationError)
					return {
						value: {
							...ownerRefused,
							error: `${ownerRefused.error} ${error.message}`,
						},
					}
				if (isEntitlementLimitError(error) && error instanceof Error)
					return {
						value: { ok: false as const, error: error.message, field: null },
					}
				if (isMcpCallerError(error) && error instanceof Error)
					return {
						value: {
							ok: false as const,
							error: error.message,
							field: 'name' as const,
						},
					}
				return yield* Effect.fail(error)
			}),
		),
	)
	if (outcome1) return outcome1.value
	const owner = binding.org.slug
	const personal = yield* legacy(
		'repository-create.createWebsiteRepository.isPersonalOrg',
		() => isPersonalOrg(input.env.APP_DB, binding.org.id),
	)
	const origin = getAppBaseUrl({
		env: input.env,
		requestUrl: input.request.url,
	})
	return {
		ok: true as const,
		owner,
		name: created.name,
		personal,
		repositoryHref: `/@${owner}/${created.name}`,
		cloneUrl: repositoryCloneUrl({ origin, owner, name: created.name }),
		prompt: buildRepositoryStartPrompt({
			origin,
			owner,
			name: created.name,
			personal,
		}),
	}
})
