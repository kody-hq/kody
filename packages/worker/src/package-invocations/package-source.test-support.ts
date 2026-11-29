import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import * as Effect from 'effect/Effect'
import type * as source from '#worker/package-registry/source.ts'
import { packageInvocationsRepoMockModule as mocks } from '#worker/test-support/package-invocations.ts'

export const packageSourceMocks = {
	loadPackageSourceRowForUser(
		input: Parameters<typeof source.loadPackageSourceRowForUser>[0],
	) {
		return Effect.tryPromise({
			try: async () =>
				(await mocks.loadPackageManifestBySourceId(input)).source,
			catch: (error) => error,
		})
	},
	loadPackageManifestForSource(
		input: Parameters<typeof source.loadPackageManifestForSource>[0],
	) {
		return Effect.tryPromise({
			try: async () =>
				await mocks.loadPackageManifestBySourceId({
					...input,
					sourceId: input.source.id,
				}),
			catch: (error) => error,
		})
	},
	loadPackageSourceRowsForUser(
		input: Parameters<typeof source.loadPackageSourceRowsForUser>[0],
	) {
		return Effect.sync(() => {
			const rows: Effect.Success<
				ReturnType<typeof source.loadPackageSourceRowsForUser>
			> = new Map()
			for (const sourceId of new Set(input.sourceIds)) {
				rows.set(sourceId, {
					id: sourceId,
					user_id: ownerIdFromStored(input.userId),
					entity_kind: 'package',
					entity_id: `package-${sourceId}`,
					repo_id: `repo-${sourceId}`,
					published_commit: 'commit-1',
					indexed_commit: null,
					manifest_path: 'package.json',
					source_root: '/',
					last_external_check_at: null,
					external_check_until: null,
					created_at: '2026-01-01T00:00:00.000Z',
					updated_at: '2026-01-01T00:00:00.000Z',
				})
			}
			return rows
		})
	},
} satisfies Pick<
	typeof source,
	| 'loadPackageSourceRowForUser'
	| 'loadPackageManifestForSource'
	| 'loadPackageSourceRowsForUser'
>
