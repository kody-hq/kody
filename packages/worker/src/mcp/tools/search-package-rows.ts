import { sha256Hex } from '@kody-internal/shared/sha256.ts'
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

type HydratedPackageSearchRow = {
	projection: PackageSearchProjection
	readmeSnippet: PackageReadmeSnippet | null
}

/**
 * Colo-shared (Workers Cache API) copy of each package's hydrated search
 * projection, so a cold isolate skips the source load and export parse. The
 * key hashes the whole saved-package record (owner, source, `updatedAt`, and
 * visibility fields), so a publish or edit reads a fresh entry. Bump the
 * version when the projection shape changes.
 */
const sharedProjectionCacheName = 'kody-search-package-projection'
const sharedProjectionCacheOrigin = 'https://search-package-projection.local'
const sharedProjectionCacheVersion = 'v1'
const sharedProjectionCacheMaxAgeSeconds = 24 * 60 * 60

async function sharedProjectionCacheRequest(record: unknown) {
	const key = await sha256Hex(
		JSON.stringify([sharedProjectionCacheVersion, record]),
	)
	return new Request(`${sharedProjectionCacheOrigin}/${key}`)
}

async function openSharedProjectionCache() {
	if (typeof caches === 'undefined') return null
	return await caches.open(sharedProjectionCacheName)
}

async function readSharedProjection(
	record: unknown,
): Promise<HydratedPackageSearchRow | null> {
	try {
		const cache = await openSharedProjectionCache()
		if (!cache) return null
		const cached = await cache.match(await sharedProjectionCacheRequest(record))
		if (!cached?.ok) return null
		const body = (await cached.json()) as Partial<HydratedPackageSearchRow>
		if (!body.projection || !Array.isArray(body.projection.exports)) {
			return null
		}
		return {
			projection: body.projection,
			readmeSnippet: body.readmeSnippet ?? null,
		}
	} catch (error: unknown) {
		console.warn('search-package-projection-cache-read-failed', error)
		return null
	}
}

async function writeSharedProjection(
	record: unknown,
	hydrated: HydratedPackageSearchRow,
): Promise<void> {
	try {
		const cache = await openSharedProjectionCache()
		if (!cache) return
		await cache.put(
			await sharedProjectionCacheRequest(record),
			new Response(JSON.stringify(hydrated), {
				headers: {
					'content-type': 'application/json',
					'cache-control': `public, max-age=${String(sharedProjectionCacheMaxAgeSeconds)}`,
				},
			}),
		)
	} catch (error: unknown) {
		console.warn('search-package-projection-cache-write-failed', error)
	}
}

async function loadHydratedPackageSearchRow(input: {
	env: Env
	baseUrl: string
	record: Awaited<ReturnType<typeof listSavedPackagesByUserId>>[number]
}): Promise<HydratedPackageSearchRow> {
	const shared = await readSharedProjection(input.record)
	if (shared) return shared
	// Source loads are owner-keyed by the record's own userId.
	const loaded = await loadPackageSourceBySourceId({
		env: input.env,
		baseUrl: input.baseUrl,
		userId: input.record.userId,
		sourceId: input.record.sourceId,
	})
	const hydrated: HydratedPackageSearchRow = {
		projection: buildPackageSearchProjection(loaded.manifest, {
			files: loaded.files,
			parser: await loadModuleSourceParser(),
		}),
		readmeSnippet: buildPackageReadmeSnippet({
			files: loaded.files,
			maxChars: 1_000,
		}),
	}
	await writeSharedProjection(input.record, hydrated)
	return hydrated
}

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
		let hydration: Promise<HydratedPackageSearchRow> | null = null
		return {
			record,
			listingAhead: readListingAheadFlag(record),
			projection: buildLeanPackageSearchProjection(record),
			readmeSnippet: null,
			hydrate: () => {
				hydration ??= loadHydratedPackageSearchRow({
					env: input.env,
					baseUrl: input.baseUrl,
					record,
				})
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
