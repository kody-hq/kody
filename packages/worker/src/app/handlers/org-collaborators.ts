import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	orgHasPermission,
	type ManagedOrg,
} from '#app/org-management-access.ts'
import { buildUserAvatarUrl } from '#worker/community/public-urls.ts'
import { listOutsideCollaborators } from '#worker/orgs/org-collaborators-list.ts'
import { listOrgGrantsForView } from '#worker/orgs/org-grants-view.ts'
import type {
	OrgCollaboratorView,
	OrgCollaboratorsLoaderData,
	OrgGrantView,
} from '#universal/loader-data.ts'

export const loadOrgCollaboratorsData = Effect.fn(
	'org-collaborators.loadOrgCollaboratorsData',
)(function* (input: {
	env: Env
	user: Parameters<typeof orgHasPermission>[1]
	org: ManagedOrg
}): Effect.fn.Return<OrgCollaboratorsLoaderData, unknown> {
	const canManage =
		!input.org.personal &&
		(yield* legacy(
			'org-collaborators.loadOrgCollaboratorsData.orgHasPermission',
			() => orgHasPermission(input.env, input.user, 'member:write'),
		))
	const [people, grants] = yield* Effect.all(
		[
			legacy(
				'org-collaborators.loadOrgCollaboratorsData.listOutsideCollaborators',
				() => listOutsideCollaborators(input.env.APP_DB, input.org.id),
			),
			legacy(
				'org-collaborators.loadOrgCollaboratorsData.listOrgGrantsForView',
				() => listOrgGrantsForView(input.env.APP_DB, input.org.id),
			),
		],
		{ concurrency: 'unbounded' },
	)
	const grantsById = new Map(grants.map((grant) => [grant.id, grant]))
	return {
		ok: true as const,
		org: input.org,
		collaborators: people.map((person): OrgCollaboratorView => {
			const personGrants: Array<OrgGrantView> = []
			for (const grant of person.grants) {
				const view = grantsById.get(grant.id)
				if (view) personGrants.push(view)
			}
			return {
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
			}
		}),
		canManage,
	}
})
