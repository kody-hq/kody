import { z } from 'zod'
import { openPlatformSecret, sealPlatformSecret } from '#mcp/secrets/crypto.ts'
import { runWithoutRequestPermissions } from '#worker/authorization/authorize.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import {
	readPublishedCredentialNeeds,
	readPublishedSourceSnapshot,
	writePublishedCredentialNeeds,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	computeCredentialNeedsForPublishOrBackfill,
	packageSourceFiles,
} from './credential-needs-closure.ts'

export const credentialNeedsBackfillMaxLimit = 50
const cursorPurpose = 'credential-needs-backfill-cursor'
const cursorSchema = z.tuple([z.string().min(1), z.string().min(1)])

type BackfillMode = 'dryRun' | 'apply'
type VersionRow = {
	source_id: string
	user_id: string
	published_commit: string
}

async function listVersionPage(input: {
	db: D1Database
	after: [string, string]
	limit: number
}) {
	// Bound the inventory work by seeking into the source id index first.
	// The cursor source may have no versions left, hence the extra source.
	const { results } = await input.db
		.prepare(
			`WITH sources AS MATERIALIZED (
				SELECT s.id, s.user_id, s.published_commit, s.serving_commit, s.held_commit
				FROM entity_sources s
				WHERE s.id >= ?1 AND s.entity_kind = 'package'${andLiveDeletedAtSql('s')}
					AND (
						s.published_commit <> '' OR s.serving_commit <> '' OR s.held_commit <> ''
						OR EXISTS (
							SELECT 1 FROM published_bundle_artifacts a
							WHERE a.source_id = s.id AND a.user_id = s.user_id
								AND a.published_commit <> ''
						)
					)
				ORDER BY s.id LIMIT ?3
			), versions(source_id, user_id, published_commit) AS (
				SELECT id, user_id, published_commit FROM sources WHERE published_commit <> ''
				UNION SELECT id, user_id, serving_commit FROM sources WHERE serving_commit <> ''
				UNION SELECT id, user_id, held_commit FROM sources WHERE held_commit <> ''
				UNION SELECT s.id, s.user_id, a.published_commit FROM sources s
					JOIN published_bundle_artifacts a ON a.source_id = s.id AND a.user_id = s.user_id
					WHERE a.published_commit <> ''
			)
			SELECT source_id, user_id, published_commit FROM versions
			WHERE (source_id, published_commit) > (?1, ?2)
			ORDER BY source_id, published_commit LIMIT ?4`,
		)
		.bind(...input.after, input.limit + 2, input.limit + 1)
		.all<VersionRow>()
	return results
}

async function readCursor(env: Env, mode: BackfillMode, cursor?: string) {
	if (cursor === undefined) return ['', ''] as [string, string]
	try {
		return cursorSchema.parse(
			JSON.parse(await openPlatformSecret(env, cursorPurpose, mode, cursor)),
		)
	} catch {
		throw new Error(
			'Invalid backfill cursor. Restart this mode without a cursor.',
		)
	}
}

export async function runCredentialNeedsBackfill(input: {
	env: Env
	mode: BackfillMode
	cursor?: string
	limit?: number
}) {
	const { env, mode } = input
	const limit =
		mode === 'apply'
			? Math.min(input.limit ?? 5, 10)
			: (input.limit ?? credentialNeedsBackfillMaxLimit)
	const rows = await listVersionPage({
		db: env.APP_DB,
		after: await readCursor(env, mode, input.cursor),
		limit,
	})
	const page = rows.slice(0, limit)
	const last = page.at(-1)
	const nextCursor =
		rows.length > limit && last
			? await sealPlatformSecret(
					env,
					cursorPurpose,
					mode,
					JSON.stringify([last.source_id, last.published_commit]),
				)
			: null
	const counts = {
		totalScanned: page.length,
		alreadyStored: 0,
		totalLegacy: 0,
		backfillable: 0,
		noSnapshot: 0,
		written: 0,
		failed: 0,
		nextCursor,
	}

	for (const row of page) {
		const artifact = {
			env,
			sourceId: row.source_id,
			publishedCommit: row.published_commit,
		}
		try {
			if ((await readPublishedCredentialNeeds(artifact)) !== null) {
				counts.alreadyStored++
				continue
			}
			const snapshot = await readPublishedSourceSnapshot(artifact)
			counts.totalLegacy++
			if (!snapshot) {
				counts.noSnapshot++
				continue
			}
			counts.backfillable++
			if (mode === 'dryRun') continue

			const { files, manifestContent } = packageSourceFiles({
				source: {
					manifest_path: snapshot.manifestPath,
					source_root: snapshot.sourceRoot,
				},
				files: snapshot.files,
			})
			if (manifestContent === null) {
				throw new Error('Published source snapshot has no package manifest.')
			}
			const manifest = parseAuthoredPackageJson({
				content: manifestContent,
				manifestPath: snapshot.manifestPath,
				mode: 'published',
			})
			const { needs, conflicts } = await runWithoutRequestPermissions(() =>
				computeCredentialNeedsForPublishOrBackfill({
					env,
					userId: row.user_id,
					manifest,
					files,
					visiting: new Set([row.source_id]),
					persistRecoveredSnapshots: false,
				}),
			)
			if (conflicts.length > 0) {
				throw new Error(
					'Published credential needs conflict with a dependency.',
				)
			}
			if ((await readPublishedCredentialNeeds(artifact)) !== null) continue
			await writePublishedCredentialNeeds({ ...artifact, needs })
			counts.written++
		} catch (error) {
			reportHandledError('credential-needs-backfill-version', error)
			if (mode === 'dryRun') {
				throw new Error(
					'Could not classify all versions on this page. Retry this dry-run page.',
				)
			}
			counts.failed++
		}
	}
	return counts
}
