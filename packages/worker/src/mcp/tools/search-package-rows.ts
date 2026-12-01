import { loadModuleSourceParser } from '#worker/module-source.ts'
import { readListingAheadFlag } from '#universal/community-listing-ahead.ts'
import {
	buildPackageSearchProjection,
	type PackageSearchProjection,
} from '#worker/package-registry/manifest.ts'
import {
	buildPackageReadmeSnippet,
	type PackageReadmeSnippet,
} from '#worker/package-registry/package-readme.ts'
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

export async function buildSavedPackageSearchRows(input: {
	env: Env
	baseUrl: string
	userId: string
	records: Array<Awaited<ReturnType<typeof listSavedPackagesByUserId>>[number]>
}): Promise<BuildSavedPackageSearchRowsResult> {
	const rows = input.records.map((record) => {
		let hydration: Promise<{
			projection: PackageSearchProjection
			readmeSnippet: PackageReadmeSnippet | null
		}> | null = null
		return {
			record,
			listingAhead: readListingAheadFlag(record),
			projection: buildLeanPackageSearchProjection(record),
			readmeSnippet: null,
			hydrate: () => {
				// Source loads are owner-keyed by the record's own userId.
				hydration ??= loadPackageSourceBySourceId({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: record.userId,
					sourceId: record.sourceId,
				}).then(async (loaded) => ({
					projection: buildPackageSearchProjection(loaded.manifest, {
						files: loaded.files,
						parser: await loadModuleSourceParser(),
					}),
					readmeSnippet: buildPackageReadmeSnippet({
						files: loaded.files,
						maxChars: 1_000,
					}),
				}))
				// Rows are reused across searches; a failed load retries next time.
				hydration.catch((error: unknown) => {
					hydration = null
					console.warn('search-package-source-load-failed', error)
				})
				return hydration
			},
		} satisfies PackageSearchRow
	})
	return { rows, warnings: [] }
}
