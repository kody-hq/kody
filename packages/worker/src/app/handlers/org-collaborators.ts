import {
	orgHasPermission,
	type ManagedOrg,
} from '#app/org-management-access.ts'
import { buildUserAvatarUrl } from '#worker/community/public-urls.ts'
import { listGrants } from '#worker/orgs/access-writes.ts'
import { listOutsideCollaborators } from '#worker/orgs/org-collaborators-list.ts'
import { listOrgGrantsForView } from '#worker/orgs/org-grants-view.ts'
import type {
	OrgCollaboratorView,
	OrgCollaboratorsLoaderData,
	OrgGrantView,
} from '#universal/loader-data.ts'

export async function loadOrgCollaboratorsData(input: {
	env: Env
	user: Parameters<typeof orgHasPermission>[1]
	org: ManagedOrg
}): Promise<OrgCollaboratorsLoaderData> {
	const db = input.env.APP_DB
	const orgId = input.org.id
	const userGrants = listGrants({ db, orgId, subjectType: 'user' })
	const [canManage, people, grants] = await Promise.all([
		!input.org.personal &&
			orgHasPermission(input.env, input.user, 'member:write'),
		userGrants.then((rows) => listOutsideCollaborators(db, orgId, rows)),
		userGrants.then((rows) =>
			listOrgGrantsForView(db, orgId, rows, {
				env: input.env,
				request: input.user.request,
			}),
		),
	])
	const grantsById = new Map(grants.map((grant) => [grant.id, grant]))
	return {
		ok: true,
		org: input.org,
		collaborators: people.flatMap((person): Array<OrgCollaboratorView> => {
			const personGrants: Array<OrgGrantView> = []
			for (const grant of person.grants) {
				const view = grantsById.get(grant.id)
				if (view) personGrants.push(view)
			}
			if (!personGrants.length) return []
			return [
				{
					userId: person.userId,
					username: person.username,
					displayName: person.displayName,
					avatarUrl: person.username
						? buildUserAvatarUrl({
								username: person.username,
								avatarKey: person.avatarKey,
							})
						: null,
					grants: personGrants,
				},
			]
		}),
		canManage,
	}
}
