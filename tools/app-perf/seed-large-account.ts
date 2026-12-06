/**
 * Local-only large-account fixture for `npm run app-perf`: saved packages
 * with some community listings and webhooks, Pro billing with this month's
 * credit attribution, package jobs, and a RunLog
 * Durable Object with runs, invocation ledger rows, and workflow projections.
 * See docs/contributing/app-performance.md.
 *
 * Run `node tools/seed-test-data.ts --local` first. The RunLog step writes
 * the Durable Object's SQLite file directly, so stop the dev server first and
 * open `/@<org>/-/activity` once beforehand so the object exists.
 */
import { spawnSync } from 'node:child_process'
import { createHash, createHmac } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { permissionsForCreator } from '@kody-internal/shared/grant-presets.ts'
import { isExecutedDirectly, resolveLocalBinary } from '../node-runtime.ts'
import { quoteSqlString } from '@kody-internal/shared/sql-literals.ts'
import { seedStableUserIdFromEmail } from '../seed-sql.ts'

const usage = `Usage: node tools/app-perf/seed-large-account.ts [--email kody@example.com]
  [--packages 200] [--jobs 70] [--runs 2000] [--ledger 25000] [--projections 600]
  [--persist-to .wrangler/state] [--wrangler-env production] [--skip-run-log]`

export type LargeAccountShape = {
	packages: number
	jobs: number
	runs: number
	ledger: number
	projections: number
}

const dayMs = 24 * 60 * 60 * 1000

function seedId(kind: string, ownerId: string, index: number) {
	return createHash('sha256')
		.update(`app-perf-large:${kind}:${ownerId}:${index}`)
		.digest('hex')
}

export function largeAccountPackageIds(ownerId: string, count: number) {
	return Array.from({ length: count }, (_, index) =>
		seedId('pkg', ownerId, index),
	)
}

export function largeAccountJobId(packageId: string, index: number) {
	return `package-job:${packageId}:${encodeURIComponent(`perf-job-${index}`)}`
}

export function largeAccountPackageSourceInfo(ownerId: string, index: number) {
	const name = `perf-pkg-${String(index).padStart(3, '0')}`
	return {
		packageId: seedId('pkg', ownerId, index),
		sourceId: seedId('src', ownerId, index),
		repoId: seedId('repo', ownerId, index),
		publishedCommit: seedId('commit', ownerId, index).slice(0, 40),
		name,
		manifestPath: 'package.json',
		sourceRoot: '/',
	}
}

/** Every 10th package is public with a community listing; every 6th has a webhook. */
export function buildLargeAccountAppSql(input: {
	ownerId: string
	shape: LargeAccountShape
	now: Date
}) {
	const owner = quoteSqlString(input.ownerId)
	const statements: Array<string> = []
	const packageIds = largeAccountPackageIds(input.ownerId, input.shape.packages)
	packageIds.forEach((packageId, index) => {
		const {
			sourceId,
			repoId,
			publishedCommit,
			name,
			manifestPath,
			sourceRoot,
		} = largeAccountPackageSourceInfo(input.ownerId, index)
		const isPublic = index % 10 === 0
		const updatedAt = new Date(
			input.now.getTime() - index * 60_000,
		).toISOString()
		statements.push(
			`INSERT OR REPLACE INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, indexed_commit, manifest_path, source_root, created_at, updated_at)
VALUES (${quoteSqlString(sourceId)}, ${owner}, 'package', ${quoteSqlString(packageId)}, ${quoteSqlString(repoId)}, ${quoteSqlString(publishedCommit)}, ${quoteSqlString(publishedCommit)}, ${quoteSqlString(manifestPath)}, ${quoteSqlString(sourceRoot)}, ${quoteSqlString(updatedAt)}, ${quoteSqlString(updatedAt)});`,
		)
		statements.push(
			`INSERT OR REPLACE INTO saved_packages (id, user_id, name, kody_id, description, tags_json, search_text, source_id, has_app, has_skills, hidden, is_private, is_internet_visible, created_at, updated_at)
VALUES (${quoteSqlString(packageId)}, ${owner}, ${quoteSqlString(name)}, ${quoteSqlString(name)}, 'Large account perf fixture', '[]', ${quoteSqlString(name)}, ${quoteSqlString(sourceId)}, ${index % 4 === 0 ? 1 : 0}, ${index % 5 === 0 ? 1 : 0}, 0, ${isPublic ? 0 : 1}, ${isPublic ? 1 : 0}, ${quoteSqlString(updatedAt)}, ${quoteSqlString(updatedAt)});`,
		)
		const grantId = quoteSqlString(
			seedId('package-grant', input.ownerId, index),
		)
		statements.push(
			`INSERT OR IGNORE INTO grants (id, org_id, resource_type, resource_id, subject_type, subject_id, preset, origin, created_by_user_id, created_at, updated_at)
VALUES (${grantId}, ${owner}, 'package', ${quoteSqlString(packageId)}, 'user', ${owner}, 'manage', 'created', ${owner}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);`,
			...permissionsForCreator('package').map(
				(permission) =>
					`INSERT OR IGNORE INTO grant_permissions (grant_id, permission)
SELECT id, ${quoteSqlString(permission)} FROM grants WHERE id = ${grantId} AND deleted_at IS NULL;`,
			),
		)
		if (isPublic) {
			statements.push(
				`INSERT OR REPLACE INTO community_listings (id, owner_user_id, package_id, source_id, kody_id, name, description, license, pinned_commit, status)
VALUES (${quoteSqlString(seedId('listing', input.ownerId, index))}, ${owner}, ${quoteSqlString(packageId)}, ${quoteSqlString(sourceId)}, ${quoteSqlString(name)}, ${quoteSqlString(name)}, 'Large account perf fixture', 'MIT', ${quoteSqlString(publishedCommit)}, 'active');`,
			)
		}
		if (index % 6 === 0) {
			const createdAt = quoteSqlString(input.now.toISOString())
			statements.push(
				`INSERT OR REPLACE INTO webhook_endpoints (id, user_id, package_id, webhook_name, url_secret_hash, created_at, rotated_at)
VALUES (${quoteSqlString(seedId('webhook', input.ownerId, index))}, ${owner}, ${quoteSqlString(packageId)}, 'perf-webhook', ${quoteSqlString(seedId('webhook-secret', input.ownerId, index))}, ${createdAt}, ${createdAt});`,
			)
		}
	})
	if (packageIds.length > 0) {
		statements.push(
			`UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ${owner};`,
		)
	}
	return statements.join('\n')
}

/**
 * Billing for the Overview card and Usage page: a credits-eligible Pro plan
 * with a funded wallet, this month's compute past the include, per-package
 * attribution every day so far (including deleted package ids), and app
 * visitors.
 */
export function buildLargeAccountBillingSql(input: {
	ownerId: string
	shape: LargeAccountShape
	now: Date
}) {
	const owner = quoteSqlString(input.ownerId)
	const nowIso = quoteSqlString(input.now.toISOString())
	const month = input.now.toISOString().slice(0, 7)
	const today = input.now.getUTCDate()
	const packageIds = largeAccountPackageIds(input.ownerId, input.shape.packages)
	const deletedPackageIds = Array.from({ length: 20 }, (_, index) =>
		seedId('deleted-pkg', input.ownerId, index),
	)
	const statements = [
		`UPDATE orgs SET plan = 'pro', stripe_plan = 'pro', stripe_credits_eligible = 1 WHERE id = ${owner};`,
		`INSERT OR REPLACE INTO credit_wallets (user_id, balance_micro_usd, auto_refill_enabled, auto_refill_threshold_cents, auto_refill_amount_cents, auto_refill_monthly_cap_cents, created_at, updated_at)
VALUES (${owner}, 25000000, 1, 500, 2000, 10000, ${nowIso}, ${nowIso});`,
		`INSERT OR REPLACE INTO credit_ledger_entries (id, user_id, kind, amount_micro_usd, month, created_at)
VALUES (${quoteSqlString(seedId('refill', input.ownerId, 0))}, ${owner}, 'auto_refill', 20000000, ${quoteSqlString(month)}, ${nowIso});`,
		`DELETE FROM usage_attribution_daily WHERE user_id = ${owner} AND day LIKE ${quoteSqlString(`${month}-%`)};`,
		`DELETE FROM package_app_visitor_attribution_daily WHERE user_id = ${owner} AND day LIKE ${quoteSqlString(`${month}-%`)};`,
	]
	let workerDays = 0
	let rowsRead = 0
	for (let day = 1; day <= today; day += 1) {
		const dayKey = quoteSqlString(`${month}-${String(day).padStart(2, '0')}`)
		;[...packageIds, ...deletedPackageIds, ''].forEach((packageId, index) => {
			const units = 40 + (index % 17) * 25
			const reads = 2_000_000 + (index % 11) * 500_000
			workerDays += units
			rowsRead += reads
			statements.push(
				`INSERT OR REPLACE INTO usage_attribution_daily (user_id, day, package_id, meter, units, updated_at)
VALUES (${owner}, ${dayKey}, ${quoteSqlString(packageId)}, 'unique_worker_days', ${units}, ${nowIso}), (${owner}, ${dayKey}, ${quoteSqlString(packageId)}, 'durable_object_rows_read', ${reads}, ${nowIso});`,
			)
		})
		packageIds
			.filter((_, index) => index % 4 === 0)
			.forEach((packageId, packageIndex) => {
				for (let visitor = 0; visitor < 25; visitor += 1) {
					const visitorId = quoteSqlString(
						seedId('visitor', input.ownerId, packageIndex * 25 + visitor),
					)
					statements.push(
						`INSERT OR REPLACE INTO package_app_visitor_attribution_daily (user_id, day, package_id, visitor_user_id, meter, units, updated_at)
VALUES (${owner}, ${dayKey}, ${quoteSqlString(packageId)}, ${visitorId}, 'unique_worker_days', 1, ${nowIso});`,
					)
				}
			})
	}
	statements.push(
		`INSERT OR REPLACE INTO usage_rollups (user_id, metric, month, event_count, updated_at)
VALUES (${owner}, 'dynamic_worker_day', ${quoteSqlString(month)}, ${workerDays}, ${nowIso}), (${owner}, 'durable_object_rows_read', ${quoteSqlString(month)}, ${rowsRead}, ${nowIso});`,
	)
	return statements.join('\n')
}

/**
 * KV entries for `BUNDLE_ARTIFACTS_KV` matching the `entity_sources` rows
 * inserted by `buildLargeAccountAppSql`, so package pages that read published
 * source/manifest snapshots (`/credentials`, `/triggers`) render without
 * calling Artifacts git.
 */
export function buildLargeAccountBundleArtifactsKvEntries(input: {
	ownerId: string
	shape: LargeAccountShape
	now: Date
}): Array<{ key: string; value: string }> {
	const entries: Array<{ key: string; value: string }> = []
	for (let index = 0; index < input.shape.packages; index += 1) {
		const {
			packageId,
			sourceId,
			repoId,
			publishedCommit,
			name,
			manifestPath,
			sourceRoot,
		} = largeAccountPackageSourceInfo(input.ownerId, index)
		const createdAt = new Date(
			input.now.getTime() - index * 60_000,
		).toISOString()
		const manifestContent = JSON.stringify(
			{
				name: `@perf/${name}`,
				exports: { '.': './src/index.ts' },
				kody: {
					id: name,
					description: 'Large account perf fixture',
				},
			},
			null,
			2,
		)
		const entryContent =
			'export default async function main() {\n\treturn { ok: true }\n}\n'
		entries.push({
			key: `source-snapshot:v1:${sourceId}:${publishedCommit}`,
			value: JSON.stringify({
				version: 1,
				sourceId,
				repoId,
				entityKind: 'package',
				entityId: packageId,
				publishedCommit,
				manifestPath,
				sourceRoot,
				files: {
					[manifestPath]: manifestContent,
					'src/index.ts': entryContent,
				},
				createdAt,
			}),
		})
		entries.push({
			key: `source-manifest-snapshot:v1:${sourceId}:${publishedCommit}`,
			value: JSON.stringify({
				version: 1,
				sourceId,
				publishedCommit,
				manifestPath,
				manifestContent,
				createdAt,
			}),
		})
	}
	return entries
}

export function buildLargeAccountJobsSql(input: {
	ownerId: string
	shape: LargeAccountShape
	now: Date
}) {
	const packageIds = largeAccountPackageIds(input.ownerId, input.shape.packages)
	const statements: Array<string> = []
	for (let index = 0; index < input.shape.jobs; index += 1) {
		const packageId = packageIds[index % packageIds.length]!
		const id = largeAccountJobId(packageId, index)
		const nextRunAt = new Date(
			input.now.getTime() + (index + 1) * 7 * 60_000,
		).toISOString()
		const createdAt = new Date(input.now.getTime() - 30 * dayMs).toISOString()
		statements.push(
			`INSERT OR REPLACE INTO jobs (id, user_id, name, source_id, storage_id, schedule_json, timezone, enabled, kill_switch_enabled, caller_context_json, created_at, updated_at, next_run_at, retry_count)
VALUES (${quoteSqlString(id)}, ${quoteSqlString(input.ownerId)}, ${quoteSqlString(`perf-job-${index}`)}, ${quoteSqlString(seedId('src', input.ownerId, index % packageIds.length))}, ${quoteSqlString(`job:${id}`)}, ${quoteSqlString(JSON.stringify({ type: 'interval', every: `${(index % 12) + 1}h` }))}, 'UTC', ${index % 9 === 0 ? 0 : 1}, 0, '{}', ${quoteSqlString(createdAt)}, ${quoteSqlString(createdAt)}, ${quoteSqlString(nextRunAt)}, 0);`,
		)
	}
	return statements.join('\n')
}

/** Miniflare names a Durable Object's SQLite file after `idFromName`. */
export function localDurableObjectFileName(uniqueKey: string, name: string) {
	const key = createHash('sha256').update(uniqueKey).digest()
	const base = createHmac('sha256', key).update(name).digest().subarray(0, 16)
	const mac = createHmac('sha256', key).update(base).digest().subarray(0, 16)
	return `${Buffer.concat([base, mac]).toString('hex')}.sqlite`
}

const surfaces = ['job', 'execute', 'workflow', 'webhook', 'app_fetch'] as const

export function seedRunLog(input: {
	db: DatabaseSync
	ownerId: string
	shape: LargeAccountShape
	now: Date
}) {
	const { db, ownerId, shape, now } = input
	const packageIds = largeAccountPackageIds(ownerId, shape.packages)
	const insertRun = db.prepare(
		`INSERT OR REPLACE INTO runs (id, surface, status, name, package_id, package_kody_id, job_id, started_at, finished_at, duration_ms, error_name, error_message, metadata_json, created_at, updated_at, log_count)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, 0)`,
	)
	// Move each replaced run's day count to its new day, so rollups for days
	// with no retained runs stay as they are.
	const previousRun = db.prepare(
		`SELECT substr(started_at, 1, 10) AS day, surface, status FROM runs WHERE id = ?`,
	)
	const addDayCount = db.prepare(
		`INSERT INTO run_day_counts (day, surface, status, count) VALUES (?, ?, ?, 1)
		ON CONFLICT(day, surface, status) DO UPDATE SET count = count + 1`,
	)
	const removeDayCount = db.prepare(
		`UPDATE run_day_counts SET count = max(0, count - 1)
		WHERE day = ? AND surface = ? AND status = ?`,
	)
	db.exec('BEGIN')
	for (let index = 0; index < shape.runs; index += 1) {
		const surface = surfaces[index % surfaces.length]!
		const status =
			index < 2 ? 'running' : index % 13 === 0 ? 'error' : 'success'
		const packageIndex = index % packageIds.length
		const packageId = packageIds[packageIndex]!
		const startedAt = new Date(
			now.getTime() - (index * 14 * dayMs) / shape.runs - 1000,
		)
		const started = startedAt.toISOString()
		const finished =
			status === 'running'
				? null
				: new Date(startedAt.getTime() + 800).toISOString()
		const name = `perf-pkg-${String(packageIndex).padStart(3, '0')}`
		const runId = seedId('run', ownerId, index)
		const previous = previousRun.get(runId) as
			| { day: string; surface: string; status: string }
			| undefined
		if (previous) {
			removeDayCount.run(previous.day, previous.surface, previous.status)
		}
		addDayCount.run(started.slice(0, 10), surface, status)
		insertRun.run(
			runId,
			surface,
			status,
			name,
			packageId,
			name,
			surface === 'job'
				? largeAccountJobId(
						packageIds[(index % shape.jobs) % packageIds.length]!,
						index % shape.jobs,
					)
				: null,
			started,
			finished,
			finished ? 800 : null,
			status === 'error' ? 'Error' : null,
			status === 'error' ? 'perf fixture failure' : null,
			started,
			finished ?? started,
		)
	}
	// The Durable Object reads this counter for cap eviction and retention.
	db.exec(
		`INSERT INTO run_log_meta (key, value) VALUES ('run_count', (SELECT COUNT(*) FROM runs))
		ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
	)
	const insertLedger = db.prepare(
		`INSERT OR REPLACE INTO package_invocation_ledger (id, token_id, package_id, package_kody_id, export_name, idempotency_key, request_hash, status, created_at, updated_at)
		VALUES (?, 'perf-token', ?, ?, 'default', ?, 'perf', 'completed', ?, ?)`,
	)
	for (let index = 0; index < shape.ledger; index += 1) {
		const at = new Date(now.getTime() - index * 60_000).toISOString()
		const packageId = packageIds[index % packageIds.length]!
		insertLedger.run(
			seedId('ledger', ownerId, index),
			packageId,
			`perf-pkg-${index % packageIds.length}`,
			`perf-${index}`,
			at,
			at,
		)
	}
	const insertProjection = db.prepare(
		`INSERT OR REPLACE INTO workflow_projections (id, binding_name, source_type, package_id, kody_id, workflow_name, idempotency_key, run_at, status, created_at, updated_at, completed_at)
		VALUES (?, 'PACKAGE_WORKFLOW', 'package', ?, ?, 'perf-workflow', ?, ?, 'complete', ?, ?, ?)`,
	)
	for (let index = 0; index < shape.projections; index += 1) {
		const at = new Date(now.getTime() - index * 30 * 60_000).toISOString()
		const packageId = packageIds[index % packageIds.length]!
		insertProjection.run(
			seedId('projection', ownerId, index),
			packageId,
			`perf-pkg-${index % packageIds.length}`,
			`perf-${index}`,
			at,
			at,
			at,
			at,
		)
	}
	db.exec('COMMIT')
}

function runSql(input: {
	binding: string
	sql: string
	persistTo: string
	wranglerEnv: string
}) {
	const dir = mkdtempSync(path.join(tmpdir(), 'kody-perf-seed-'))
	try {
		const file = path.join(dir, 'seed.sql')
		writeFileSync(file, input.sql, 'utf8')
		const result = spawnSync(
			resolveLocalBinary('wrangler'),
			[
				'd1',
				'execute',
				input.binding,
				'--local',
				'--persist-to',
				input.persistTo,
				'--env',
				input.wranglerEnv,
				'--config',
				// Local migrations apply JOBS_DB from the jobs worker config.
				input.binding === 'JOBS_DB'
					? 'packages/jobs-worker/wrangler.jsonc'
					: 'packages/worker/wrangler.jsonc',
				'--file',
				file,
			],
			{ stdio: 'inherit' },
		)
		if (result.status !== 0)
			throw new Error(`wrangler d1 execute ${input.binding} failed`)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

function runKvBulkPut(input: {
	binding: 'BUNDLE_ARTIFACTS_KV'
	persistTo: string
	wranglerEnv: string
	entries: ReadonlyArray<{ key: string; value: string }>
}) {
	if (input.entries.length === 0) return
	const dir = mkdtempSync(path.join(tmpdir(), 'kody-app-perf-kv-'))
	const file = path.join(dir, 'kv-bulk.json')
	try {
		writeFileSync(file, JSON.stringify(input.entries))
		const result = spawnSync(
			resolveLocalBinary('wrangler'),
			[
				'kv',
				'bulk',
				'put',
				file,
				'--binding',
				input.binding,
				'--local',
				'--persist-to',
				input.persistTo,
				'--env',
				input.wranglerEnv,
				'--config',
				'packages/worker/wrangler.jsonc',
			],
			{ stdio: 'inherit' },
		)
		if (result.status !== 0)
			throw new Error(`wrangler kv bulk put ${input.binding} failed`)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

async function devServerRunning() {
	for (let port = 3742; port <= 3751; port += 1) {
		try {
			await fetch(`http://127.0.0.1:${port}/health`, {
				signal: AbortSignal.timeout(500),
			})
			return true
		} catch {
			// Nothing on this port.
		}
	}
	return false
}

async function main() {
	const { values } = parseArgs({
		options: {
			email: { type: 'string', default: 'kody@example.com' },
			packages: { type: 'string', default: '200' },
			jobs: { type: 'string', default: '70' },
			runs: { type: 'string', default: '2000' },
			ledger: { type: 'string', default: '25000' },
			projections: { type: 'string', default: '600' },
			'persist-to': { type: 'string', default: '.wrangler/state' },
			'wrangler-env': { type: 'string', default: 'production' },
			'skip-run-log': { type: 'boolean', default: false },
			help: { type: 'boolean', default: false },
		},
	})
	if (values.help) {
		console.log(usage)
		return
	}
	const shape: LargeAccountShape = {
		packages: Number(values.packages),
		jobs: Number(values.jobs),
		runs: Number(values.runs),
		ledger: Number(values.ledger),
		projections: Number(values.projections),
	}
	for (const [name, count] of Object.entries(shape)) {
		if (!Number.isSafeInteger(count) || count < 0) {
			throw new Error(`--${name} must be a whole number of 0 or more.`)
		}
	}
	if (shape.packages === 0 && (shape.jobs > 0 || shape.runs > 0)) {
		throw new Error('--packages must be at least 1 when seeding jobs or runs.')
	}
	const ownerId = seedStableUserIdFromEmail(values.email)
	const persistTo = values['persist-to']
	const wranglerEnv = values['wrangler-env']
	const now = new Date()
	runSql({
		binding: 'APP_DB',
		persistTo,
		wranglerEnv,
		sql: buildLargeAccountAppSql({ ownerId, shape, now }),
	})
	runSql({
		binding: 'APP_DB',
		persistTo,
		wranglerEnv,
		sql: buildLargeAccountBillingSql({ ownerId, shape, now }),
	})
	runKvBulkPut({
		binding: 'BUNDLE_ARTIFACTS_KV',
		persistTo,
		wranglerEnv,
		entries: buildLargeAccountBundleArtifactsKvEntries({ ownerId, shape, now }),
	})
	runSql({
		binding: 'JOBS_DB',
		persistTo,
		wranglerEnv,
		sql: buildLargeAccountJobsSql({ ownerId, shape, now }),
	})
	console.log(
		`Seeded ${shape.packages} packages and ${shape.jobs} jobs for ${values.email}`,
	)
	if (values['skip-run-log']) return
	if (wranglerEnv !== 'production') {
		throw new Error(
			`The ${wranglerEnv} runtime does not read the local RunLog file this seeds. Pass --skip-run-log.`,
		)
	}
	if (await devServerRunning()) {
		throw new Error(
			'Stop the dev server before seeding the RunLog Durable Object.',
		)
	}
	const file = path.join(
		persistTo,
		'v3/do/kody-runtime-RunLog',
		localDurableObjectFileName('kody-runtime-RunLog', ownerId),
	)
	if (!existsSync(file)) {
		throw new Error(
			`No RunLog object for ${values.email}. Start the dev server, open the activity page once, stop it, and rerun.`,
		)
	}
	const db = new DatabaseSync(file)
	try {
		seedRunLog({ db, ownerId, shape, now })
	} finally {
		db.close()
	}
	console.log(
		`Seeded ${shape.runs} runs, ${shape.ledger} ledger rows, ${shape.projections} workflow projections`,
	)
}

if (isExecutedDirectly(import.meta.url)) {
	await main()
}
