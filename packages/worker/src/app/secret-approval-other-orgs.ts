import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { authorizeSecret } from '#mcp/capabilities/secrets/authorize-secret.ts'
import { findSecret } from '#mcp/secrets/service.ts'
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
	if (input.names.length === 0 || !input.user.request) return []
	try {
		return await approvableOrgMatches({ ...input, request: input.user.request })
	} catch (error) {
		// Permanent: a failed hint read keeps the not-found error without the hint.
		reportHandledError('connect_secrets.other_org_hint', error)
		return []
	}
}

async function approvableOrgMatches(input: {
	env: Env
	user: WebsiteUser
	request: NonNullable<WebsiteUser['request']>
	names: ReadonlyArray<string>
}) {
	const personId = input.user.mcpUser.userId
	const currentOrgId = input.request.org.id
	const orgs = (await listOrgsForPerson(input.env.APP_DB, personId))
		// Website reads require membership; a grant-only org would 404.
		.filter((org) => org.id !== currentOrgId && org.role != null)
		.sort((left, right) => left.slug.localeCompare(right.slug))
	const matches: Array<SecretApprovalOrgMatch> = []
	for (const org of orgs) {
		if (matches.length >= maxOrgsNamed) break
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
