// effect-edge: framework callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	identityIconNotFound,
	ownerIdentityIconCacheControl,
	serveIdentityIcon,
} from './identity-icon-response.ts'
import { getEntitySourceByEntity } from '#worker/repo/entity-sources.ts'
import { getUserRepoById } from '#worker/repo/user-repos.ts'
import { identityIconCommitForSource } from '#worker/repo/identity-icon.ts'

export function createAccountRepoIconHandler(env: Env) {
	return ({
		request,
		params,
	}: {
		request: Request
		params: { iconCommit: string; repoId: string }
	}) =>
		runEdge(
			Effect.gen(function* () {
				const user = yield* legacy(
					'account-repo-icon.createAccountRepoIconHandler.readAuthenticatedAppUser',
					() => readAuthenticatedAppUser(request, env),
				)
				if (!user) return identityIconNotFound()

				const repo = yield* legacy(
					'account-repo-icon.createAccountRepoIconHandler.getUserRepoById',
					() =>
						getUserRepoById(env.APP_DB, {
							userId: user.mcpUser.userId,
							repoId: params.repoId,
						}),
				)
				if (!repo) return identityIconNotFound()

				const source = yield* legacy(
					'account-repo-icon.createAccountRepoIconHandler.getEntitySourceByEntity',
					() =>
						getEntitySourceByEntity(env.APP_DB, {
							userId: repo.userId,
							entityKind: 'repo',
							entityId: repo.id,
						}),
				)
				if (!source) return identityIconNotFound()

				const iconCommit = identityIconCommitForSource(source)
				if (!iconCommit || params.iconCommit !== iconCommit) {
					return identityIconNotFound()
				}

				return yield* serveIdentityIcon({
					env,
					repoId: source.repo_id,
					iconCommit: params.iconCommit,
					ownerUserId: repo.userId,
					leafName: repo.name,
					includePackageAppIcon: false,
					cacheControl: ownerIdentityIconCacheControl,
					isServableCommit: () =>
						runEdge(
							Effect.gen(function* () {
								const current = yield* legacy(
									'account-repo-icon.createAccountRepoIconHandler.getEntitySourceByEntity',
									() =>
										getEntitySourceByEntity(env.APP_DB, {
											userId: repo.userId,
											entityKind: 'repo',
											entityId: repo.id,
										}),
								)
								return (
									current != null &&
									identityIconCommitForSource(current) === params.iconCommit
								)
							}),
						),
					logLabel: 'repo-identity-icon',
				})
			}),
		)
}
