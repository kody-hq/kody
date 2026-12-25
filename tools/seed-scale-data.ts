/**
 * Local-only scale fixtures for the UI audit (`pnpm run ui-audit`). Seeds the
 * local seed user with enough rows that lists, pickers, and usage cards hit
 * their large-account layouts, plus an empty account for the empty states.
 * Writes local D1 through wrangler. Never runs against a remote database.
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildPackageJobId } from '@kody-internal/shared/jobs/package-job-id.ts'
import { quoteSqlString } from '@kody-internal/shared/sql-literals.ts'
import { createPasswordHash } from '@kody-internal/shared/password-hash.ts'
import { fail, runWrangler } from './ci/resource-utils.ts'
import {
	localPersistEnv,
	resolveLocalD1PersistPath,
} from './local-d1-persist.ts'
import { isExecutedDirectly } from './node-runtime.ts'
import { buildSeedUserSql, seedStableUserIdFromEmail } from './seed-sql.ts'
import {
	getDefaultWranglerConfigPath,
	jobsWorkerWranglerConfigPath,
} from './wrangler-env-config.ts'

export const scaleSeed = {
	ownerEmail: 'jane@example.com',
	emptyEmail: 'empty@example.com',
	emptyUsername: 'empty-user',
	password: 'ilikecode',
	teamOrgSlug: 'acme',
	packages: 220,
	credentials: 60,
	memories: 150,
	webhooks: 60,
	jobs: 120,
	members: 120,
	manyVisitorsPackage:
		'acme-visitor-analytics-dashboard-with-a-really-long-package-name',
	manyVisitors: 120,
	pairPackage: 'acme-pair-app',
	lockedCredentialName: 'ACME_SHARED_API_TOKEN',
} as const

const sq = quoteSqlString

function seedId(kind: string, index: number | string) {
	return createHash('sha256')
		.update(`seed-scale:${kind}:${index}`)
		.digest('hex')
		.slice(0, 32)
}

/** Entry id of the credential locked to every seeded package. */
export function lockedCredentialId() {
	return seedId('credential', scaleSeed.lockedCredentialName)
}

function pad(index: number) {
	return String(index).padStart(3, '0')
}

const longWords = [
	'enterprise',
	'customer',
	'onboarding',
	'workflow',
	'automation',
	'reporting',
	'pipeline',
	'integration',
]

/** Every 20th package gets a name near the length limit to stress truncation. */
export function scalePackageName(index: number) {
	if (index % 20 === 0) {
		return `acme-${longWords.join('-')}-${pad(index)}`
	}
	return `acme-package-${pad(index)}`
}

export function visitorEmail(index: number) {
	return `visitor-${pad(index)}@example.com`
}

function ownerIdSql(email: string) {
	return `(SELECT stable_user_id FROM users WHERE email = ${sq(email)})`
}

function packageIdSql(ownerEmail: string, kodyId: string) {
	return `(SELECT id FROM saved_packages WHERE user_id = ${ownerIdSql(ownerEmail)} AND kody_id = ${sq(kodyId)} AND deleted_at IS NULL)`
}

function utcMonthDays(now: Date) {
	const days: Array<string> = []
	const year = now.getUTCFullYear()
	const month = now.getUTCMonth()
	for (let day = 1; day <= now.getUTCDate(); day += 1) {
		days.push(new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10))
	}
	return days
}

export function buildScaleAppSql(input: { passwordHash: string; now?: Date }) {
	const now = input.now ?? new Date()
	const iso = now.toISOString()
	const owner = ownerIdSql(scaleSeed.ownerEmail)
	const out: Array<string> = []

	out.push(
		buildSeedUserSql({
			email: scaleSeed.emptyEmail,
			username: scaleSeed.emptyUsername,
			passwordHash: input.passwordHash,
		}),
	)
	for (let index = 1; index <= scaleSeed.members; index += 1) {
		out.push(
			buildSeedUserSql({
				email: visitorEmail(index),
				username: `visitor-${pad(index)}`,
				passwordHash: input.passwordHash,
			}),
		)
	}

	for (let index = 1; index <= scaleSeed.packages; index += 1) {
		const name = scalePackageName(index)
		const description =
			index % 20 === 0
				? `Long description for ${name}, which syncs customer records between several systems every night and reports what changed to the team channel.`
				: `Scale seed package ${index}`
		out.push(`INSERT INTO saved_packages (
	id, user_id, name, kody_id, description, tags_json, search_text,
	source_id, has_app, hidden, is_private
) VALUES (
	${sq(seedId('package', index))}, ${owner}, ${sq(name)}, ${sq(name)},
	${sq(description)}, '[]', ${sq(`${name} ${description}`)},
	${sq(seedId('package-source', index))}, ${index % 3 === 0 ? 1 : 0}, 0, 1
)
ON CONFLICT(id) DO UPDATE SET name = excluded.name, kody_id = excluded.kody_id,
	description = excluded.description, deleted_at = NULL,
	updated_at = CURRENT_TIMESTAMP;`)
	}

	const userBucket = seedId('bucket', 'user')
	out.push(`INSERT INTO secret_buckets (id, user_id, scope, binding_key, expires_at, created_at, updated_at)
VALUES (${sq(userBucket)}, ${owner}, 'user', '', NULL, ${sq(iso)}, ${sq(iso)})
ON CONFLICT(user_id, scope, binding_key) DO NOTHING;`)
	const bucketSql = `(SELECT id FROM secret_buckets WHERE user_id = ${owner} AND scope = 'user' AND binding_key = '')`
	const secretEntry = (input: {
		name: string
		description: string
		host: string
		allowedPackagesSql: string
	}) => `INSERT INTO secret_entries (
	bucket_id, name, description, encrypted_value, allowed_hosts,
	allowed_packages, created_at, updated_at, id
) VALUES (
	${bucketSql}, ${sq(input.name)}, ${sq(input.description)},
	'seed-scale-not-a-real-ciphertext', ${sq(JSON.stringify([input.host]))},
	${input.allowedPackagesSql}, ${sq(iso)}, ${sq(iso)},
	${sq(seedId('credential', input.name))}
)
ON CONFLICT(bucket_id, name) DO UPDATE SET
	allowed_packages = excluded.allowed_packages, deleted_at = NULL,
	updated_at = excluded.updated_at;`
	out.push(
		secretEntry({
			name: scaleSeed.lockedCredentialName,
			description: 'Shared token locked to every Acme package',
			host: 'api.acme.example',
			allowedPackagesSql: `(SELECT json_group_array(id) FROM (SELECT id FROM saved_packages WHERE user_id = ${owner} AND deleted_at IS NULL ORDER BY id))`,
		}),
	)
	for (let index = 1; index <= scaleSeed.credentials; index += 1) {
		out.push(
			secretEntry({
				name:
					index % 15 === 0
						? `ACME_${longWords.join('_').toUpperCase()}_TOKEN_${pad(index)}`
						: `ACME_TOKEN_${pad(index)}`,
				description: `Scale seed credential ${index}`,
				host: `api-${index}.acme.example`,
				allowedPackagesSql:
					index % 4 === 0
						? `json_array(${sq(seedId('package', index))})`
						: `'[]'`,
			}),
		)
	}

	for (let index = 1; index <= scaleSeed.memories; index += 1) {
		const subject =
			index % 25 === 0
				? `Acme prefers that every customer onboarding workflow report goes to the shared channel before noon ${index}`
				: `Acme memory ${pad(index)}`
		out.push(`INSERT INTO mcp_memories (
	id, user_id, category, status, subject, summary, details, tags_json,
	source_uris_json, created_at, updated_at
) VALUES (
	${sq(seedId('memory', index))}, ${owner}, 'preference', 'active',
	${sq(subject)}, ${sq(`Summary for scale seed memory ${index}.`)}, '',
	'["seed"]', '[]', ${sq(iso)}, ${sq(iso)}
)
ON CONFLICT(id) DO UPDATE SET status = 'active', deleted_at = NULL;`)
	}

	const manyVisitorsPackageId = packageIdSql(
		scaleSeed.ownerEmail,
		scaleSeed.manyVisitorsPackage,
	)
	const pairPackageId = packageIdSql(
		scaleSeed.ownerEmail,
		scaleSeed.pairPackage,
	)
	for (let index = 1; index <= scaleSeed.webhooks; index += 1) {
		out.push(`INSERT INTO webhook_endpoints (
	id, user_id, package_id, webhook_name, url_secret_hash, created_at, rotated_at, instance_label
) SELECT ${sq(seedId('webhook', index))}, ${owner}, ${manyVisitorsPackageId},
	${sq(`acme-hook-${pad(index)}`)}, ${sq(seedId('webhook-hash', index))},
	${sq(iso)}, ${sq(iso)}, ${sq(`Instance ${index}`)}
WHERE ${manyVisitorsPackageId} IS NOT NULL
ON CONFLICT(id) DO UPDATE SET deleted_at = NULL;`)
	}

	const days = utcMonthDays(now)
	for (const day of days) {
		for (const [packageId, units] of [
			[manyVisitorsPackageId, 400],
			[pairPackageId, 40],
		] as const) {
			out.push(`INSERT INTO usage_attribution_daily (user_id, day, package_id, meter, units)
SELECT ${owner}, ${sq(day)}, ${packageId}, 'unique_worker_days', ${units}
WHERE ${packageId} IS NOT NULL
ON CONFLICT(user_id, day, package_id, meter) DO UPDATE SET units = excluded.units;`)
		}
	}
	const visitorRow = (packageId: string, index: number, units: number) =>
		`INSERT INTO package_app_visitor_attribution_daily (
	user_id, day, package_id, visitor_user_id, meter, units
) SELECT ${owner}, ${sq(days[0]!)}, ${packageId}, ${ownerIdSql(visitorEmail(index))},
	'unique_worker_days', ${units}
WHERE ${packageId} IS NOT NULL
ON CONFLICT DO UPDATE SET units = excluded.units;`
	for (let index = 1; index <= scaleSeed.manyVisitors; index += 1) {
		out.push(visitorRow(manyVisitorsPackageId, index, 200 - index))
	}
	out.push(visitorRow(pairPackageId, 1, 30), visitorRow(pairPackageId, 2, 10))

	const orgId = seedId('team-org', scaleSeed.teamOrgSlug)
	out.push(`INSERT INTO orgs (
	id, slug, display_name, profile_visibility, plan, entitlement_ladder,
	stripe_credits_eligible, admin_credits_eligible,
	signup_welcome_credits_pending, access_epoch,
	created_by_user_id, created_at, updated_at
) VALUES (
	${sq(orgId)}, ${sq(scaleSeed.teamOrgSlug)}, 'Acme', 'public', 'free', 'public',
	0, 0, 0, 0, ${owner}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
)
ON CONFLICT(id) DO UPDATE SET deleted_at = NULL, deleting_at = NULL,
	access_epoch = access_epoch + 1, updated_at = CURRENT_TIMESTAMP;
INSERT INTO handles (handle, user_id, org_id, created_at)
VALUES (${sq(scaleSeed.teamOrgSlug)}, NULL, ${sq(orgId)}, CURRENT_TIMESTAMP)
ON CONFLICT(handle) DO NOTHING;
INSERT INTO org_memberships (org_id, user_id, role, created_at)
VALUES (${sq(orgId)}, ${owner}, 'owner', CURRENT_TIMESTAMP)
ON CONFLICT(org_id, user_id) DO UPDATE SET role = 'owner', deleted_at = NULL;`)
	for (let index = 1; index <= scaleSeed.members; index += 1) {
		out.push(`INSERT INTO org_memberships (org_id, user_id, role, invited_by_user_id, created_at)
VALUES (${sq(orgId)}, ${ownerIdSql(visitorEmail(index))}, ${index % 10 === 0 ? "'admin'" : "'member'"}, ${owner}, CURRENT_TIMESTAMP)
ON CONFLICT(org_id, user_id) DO UPDATE SET deleted_at = NULL;`)
	}
	return out.join('\n')
}

export function buildScaleJobsSql(input: { now?: Date } = {}) {
	const iso = (input.now ?? new Date()).toISOString()
	const userId = seedStableUserIdFromEmail(scaleSeed.ownerEmail)
	const out: Array<string> = []
	for (let index = 1; index <= scaleSeed.jobs; index += 1) {
		const name =
			index % 20 === 0
				? `nightly-${longWords.join('-')}-${pad(index)}`
				: `acme-job-${pad(index)}`
		const id = buildPackageJobId(seedId('package', index), name)
		out.push(`INSERT INTO jobs (
	id, user_id, name, source_id, storage_id, schedule_json, timezone,
	caller_context_json, created_at, updated_at, next_run_at
) VALUES (
	${sq(id)}, ${sq(userId)}, ${sq(name)}, ${sq(seedId('package-source', index))},
	${sq(`job:${id}`)}, '{"type":"interval","every":"1h"}', 'UTC', '{}',
	${sq(iso)}, ${sq(iso)}, ${sq(iso)}
)
ON CONFLICT(id) DO UPDATE SET deleted_at = NULL, name = excluded.name;`)
	}
	return out.join('\n')
}

function executeLocalSql(input: {
	binding: string
	config: string
	sql: string
	env?: string
}) {
	const dir = mkdtempSync(join(tmpdir(), 'kody-scale-seed-'))
	const file = join(dir, 'seed.sql')
	try {
		writeFileSync(file, input.sql, 'utf8')
		const args = [
			'd1',
			'execute',
			input.binding,
			'--file',
			file,
			'--local',
			'--persist-to',
			resolveLocalD1PersistPath({ env: localPersistEnv() }),
			'--config',
			input.config,
		]
		if (input.env) args.push('--env', input.env)
		const result = runWrangler(args)
		if (result.status !== 0) fail(`Scale seed failed for ${input.binding}.`)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

async function main() {
	if (process.argv.slice(2).some((arg) => arg === '--remote')) {
		fail('seed-scale-data is local only.')
	}
	const passwordHash = await createPasswordHash(scaleSeed.password)
	executeLocalSql({
		binding: 'APP_DB',
		config: getDefaultWranglerConfigPath(),
		env: 'production',
		sql: buildScaleAppSql({ passwordHash }),
	})
	executeLocalSql({
		binding: 'JOBS_DB',
		config: jobsWorkerWranglerConfigPath,
		env: 'production',
		sql: buildScaleJobsSql(),
	})
	console.log(
		`Seeded scale data for ${scaleSeed.ownerEmail} (local) and empty account ${scaleSeed.emptyEmail}.`,
	)
}

if (isExecutedDirectly(import.meta.url)) await main()
