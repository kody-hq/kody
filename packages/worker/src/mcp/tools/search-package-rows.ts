import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { loadModuleSourceParser } from '#worker/module-source.ts'
import { readListingAheadFlag } from '#universal/community-listing-ahead.ts'
import {
	buildPackageSearchProjection,
	type PackageSearchProjection,
} from '#worker/package-registry/manifest.ts'
import { buildPackageReadmeSnippet } from '#worker/package-registry/package-readme.ts'
import type { listSavedPackagesByUserId } from '#worker/package-registry/repo.ts'
import { loadPackageSourceBySourceId } from '#worker/package-registry/source.ts'

import type {
	BuildSavedPackageSearchRowsResult,
	PackageSearchRow,
} from './search-types.ts'

function buildLeanPackageSearchProjection(
	record: Awaited<ReturnType<typeof listSavedPackagesByUserId>>[number],
): PackageSearchProjection {
	return {
		name: record.name,
		kodyId: record.kodyId,
		description: record.description,
		tags: record.tags,
		searchText: record.searchText,
		hasApp: record.hasApp,
		isPrivate: record.isPrivate,
		appEntry: null,
		exports: [],
		jobs: [],
		subscriptions: [],
		webhooks: [],
	}
}

export const buildSavedPackageSearchRows = Effect.fn(
	'mcp.buildSavedPackageSearchRows',
)(function* (input: {
	env: Env
	baseUrl: string
	userId: string
	records: Array<Awaited<ReturnType<typeof listSavedPackagesByUserId>>[number]>
}): Effect.fn.Return<BuildSavedPackageSearchRowsResult> {
	const rows = yield* Effect.forEach(
		input.records,
		(record) =>
			Effect.gen(function* () {
				const hydration = yield* Effect.cached(
					Effect.gen(function* () {
						// Source loads are owner-keyed by the record's own userId.
						const loaded = yield* legacy('loadPackageSourceBySourceId', () =>
							loadPackageSourceBySourceId({
								env: input.env,
								baseUrl: input.baseUrl,
								userId: record.userId,
								sourceId: record.sourceId,
							}),
						)
						const parser = yield* legacy('loadModuleSourceParser', () =>
							loadModuleSourceParser(),
						)
						return {
							projection: buildPackageSearchProjection(loaded.manifest, {
								files: loaded.files,
								parser,
							}),
							readmeSnippet: buildPackageReadmeSnippet({
								files: loaded.files,
								maxChars: 1_000,
							}),
						}
					}),
				)
				return {
					record,
					listingAhead: readListingAheadFlag(record),
					projection: buildLeanPackageSearchProjection(record),
					readmeSnippet: null,
					hydrate: () => hydration,
				} satisfies PackageSearchRow
			}),
		{ concurrency: 1 },
	)
	return { rows, warnings: [] }
})
