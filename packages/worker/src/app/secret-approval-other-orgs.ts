import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { authorizeSecret } from '#mcp/capabilities/secrets/authorize-secret.ts'
import { findSecret } from '#worker/secrets/service.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import { listOrgsForPerson, loadOrgBindingForOrg } from '#worker/orgs/repo.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'

type WebsiteUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

export type SecretApprovalOrgMatch = {
	slug: string
	displayName: string | null
	/** Requested names saved in that org that the viewer can approve hosts for. */
	names: Array<string>
}

const maxOrgsNamed = 3

/**
 * A `/connect/secrets` approval missed in the org the page resolved: the
 * viewer's other orgs that hold one of the named user-scope secrets and grant
 * Write on it (the check approving hosts runs). Never switches orgs itself.
 */
export async function findApprovalSecretsInOtherOrgs(input: {
	env: Env
	user: WebsiteUser
	names: ReadonlyArray<string>
}): Promise<Array<SecretApprovalOrgMatch>> {
	const request = input.user.request
	if (input.names.length === 0 || !request) return []
	try {
		return await approvableOrgMatches({
			...input,
			excludeOrgId: request.org.id,
			limit: maxOrgsNamed,
		})
	} catch (error) {
		// Permanent: a failed hint read keeps the not-found error without the hint.
		reportHandledError('connect_secrets.other_org_hint', error)
		return []
	}
}

const maxOwnerOrgs = 10

/**
 * Every org the viewer is a member of, the current one included, that holds
 * one of the named user-scope secrets and grants Write on it. A link without
 * an org in its path uses this to find where it belongs.
 */
export async function findApprovalSecretOwnerOrgs(input: {
	env: Env
	user: WebsiteUser
	names: ReadonlyArray<string>
}): Promise<Array<SecretApprovalOrgMatch>> {
	if (input.names.length === 0) return []
	try {
		return await approvableOrgMatches({
			...input,
			excludeOrgId: null,
			limit: maxOwnerOrgs,
		})
	} catch (error) {
		// Permanent: a failed lookup falls back to the viewer's current org.
		reportHandledError('connect_secrets.owner_org_lookup', error)
		return []
	}
}

async function approvableOrgMatches(input: {
	env: Env
	user: WebsiteUser
	names: ReadonlyArray<string>
	excludeOrgId: string | null
	limit: number
}) {
	const personId = input.user.mcpUser.userId
	const orgs = (await listOrgsForPerson(input.env.APP_DB, personId))
		// Website reads require membership; a grant-only org would 404.
		.filter((org) => org.id !== input.excludeOrgId && org.role != null)
		.sort((left, right) => left.slug.localeCompare(right.slug))
	const matches: Array<SecretApprovalOrgMatch> = []
	for (const org of orgs) {
		if (matches.length >= input.limit) break
		const names = await approvableNamesInOrg({
			...input,
			orgId: org.id,
			personId,
		})
		if (names.length > 0)
			matches.push({ slug: org.slug, displayName: org.display_name, names })
	}
	return matches
}

async function approvableNamesInOrg(input: {
	env: Env
	user: WebsiteUser
	names: ReadonlyArray<string>
	orgId: string
	personId: string
}) {
	const binding = await loadOrgBindingForOrg(
		input.env.APP_DB,
		input.personId,
		input.orgId,
	)
	if (!binding) return []
	const request = deriveRequestContext({
		user: input.user.mcpUser,
		source: { kind: 'session' },
		orgBinding: binding,
	})
	const names: Array<string> = []
	for (const name of input.names) {
		const found = await findSecret({
			env: input.env,
			userId: input.orgId as OwnerId,
			name,
			scope: 'user',
			storageContext: null,
			includeExpired: true,
		})
		if (!found.found) continue
		try {
			await authorizeSecret(
				{
					env: input.env,
					callerContext: { request, user: input.user.mcpUser },
				},
				'secret:write',
				{ name, scope: 'user', storageContext: null },
			)
			names.push(name)
		} catch (error) {
			if (!(error instanceof AuthorizationError)) throw error
		}
	}
	return names
}
