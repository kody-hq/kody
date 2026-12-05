import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { chunkArray } from '@kody-internal/shared/chunk.ts'
import { createPasswordHash } from '@kody-internal/shared/password-hash.ts'
import {
	buildSeedFeatureFlagOrgOverrideSql,
	buildSeedFeatureFlagOverrideSql,
	buildSeedUserSql,
} from '../seed-sql.ts'
import { callCapability, readStringAt } from './cli-token.ts'
import {
	assertRehearsalWorkerName,
	queryD1,
	resolveRehearsalDatabases,
} from './d1-rehearsal.ts'
import { openRehearsalSession } from './kody-session.ts'
import { resolveRehearsalOrigins } from './rehearsal-env.ts'

function env(name: string) {
	const value = process.env[name]
	if (!value) throw new Error(`Set ${name}.`)
	return value
}

export function derivePreviewReproCookieSecret(
	worker: string,
	sha: string,
	key: string,
) {
	if (
		worker !== 'kody-branch-up-repro' ||
		!/^[a-f0-9]{40}$/.test(sha) ||
		!key
	) {
		throw new Error(
			'Expected the dedicated repro preview, full SHA, and CI key.',
		)
	}
	return createHmac('sha256', key)
		.update(`kody-preview-repro-cookie-v1:${worker}:${sha}`)
		.digest('hex')
}

function reportPhase(phase: string, start: number, detail: string) {
	const elapsed = Math.round(performance.now() - start)
	const line = `${phase} (${elapsed} ms): ${detail.replace(/[\r\n]+/g, ' ').slice(0, 1500)}`
	console.log(line)
	if (process.env.GITHUB_STEP_SUMMARY) {
		const escaped = line
			.replaceAll('&', '&amp;')
			.replaceAll('<', '&lt;')
			.replaceAll('>', '&gt;')
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, `<pre>${escaped}</pre>\n`)
	}
}

export async function retryReproPackageSave<T>(
	index: number,
	save: (onErrorBody: (body: unknown) => void) => Promise<T>,
	wait: (ms: number) => Promise<void> = delay,
) {
	for (let attempt = 1; ; attempt += 1) {
		const phase = `packageSave fixture ${index + 1}, attempt ${attempt}/4`
		const start = performance.now()
		let body: unknown
		try {
			return await save((value) => {
				body = value
			})
		} catch (error) {
			reportPhase(
				phase,
				start,
				`error=${error instanceof Error ? error.message : String(error)}; response=${JSON.stringify(body) ?? 'unavailable'}`,
			)
			if (attempt === 4) throw error
			await wait(1000 * 2 ** (attempt - 1))
		}
	}
}

function packageFiles(username: string, index: number) {
	const manifest = {
		name: `@${username}/backfill-${index}`,
		version: '1.0.0',
		exports: { '.': './index.ts' },
		kody: {
			description: 'Synthetic preview-only backfill fixture',
			jobs: Object.fromEntries(
				Array.from({ length: 5 }, (_, job) => [
					`backfill-job-${job}`,
					{
						entry: './index.ts',
						schedule: { type: 'interval', every: '1d' },
						enabled: false,
					},
				]),
			),
		},
	}
	return [
		{ path: 'package.json', content: JSON.stringify(manifest) },
		{ path: 'index.ts', content: 'export default async () => 1\n' },
		{
			path: 'README.md',
			content:
				'# Backfill preview fixture\n\n## Intent\nPopulate the preview permission inventory.\n',
		},
		{
			path: 'AGENTS.md',
			content: '# Agents\n\nThis fixture has no side effects.\n',
		},
	]
}

async function seedBatches(
	label: string,
	count: number,
	width: number,
	run: (index: number) => Promise<unknown>,
) {
	let done = 0
	for (const batch of chunkArray(
		Array.from({ length: count }, (_, i) => i),
		width,
	)) {
		await Promise.all(batch.map(run))
		done += batch.length
		if (done === count || done % 100 === 0) console.log(label, done)
	}
}

export function parseReproTarget(argv: ReadonlyArray<string>) {
	const { values } = parseArgs({
		args: [...argv],
		options: {
			worker: { type: 'string' },
			confirm: { type: 'string' },
			sha: { type: 'string' },
			scale: { type: 'string', default: '1' },
			ci: { type: 'boolean' },
		},
	})
	const worker = assertRehearsalWorkerName(values.worker ?? '')
	const sha = values.sha
	if (values.confirm !== worker || !sha || !/^[a-f0-9]{40}$/.test(sha)) {
		throw new Error(
			'Pass --worker kody-branch-<slug> --confirm <same worker> --sha <full diagnostic commit SHA>. Use an isolated preview.',
		)
	}
	const scale = Number(values.scale)
	if (!Number.isFinite(scale) || scale <= 0 || scale > 1) {
		throw new Error('--scale must be greater than 0 and at most 1.')
	}
	return { worker, sha, scale, ci: values.ci ?? false }
}

async function main() {
	const { worker, sha, scale, ci } = parseReproTarget(process.argv.slice(2))
	const size = (count: number) => Math.max(1, Math.floor(count * scale))
	const client = {
		accountId: env('CLOUDFLARE_ACCOUNT_ID'),
		apiToken: env('CLOUDFLARE_API_TOKEN'),
	}
	const { app } = await resolveRehearsalOrigins(client, worker)
	const health = await fetch(new URL('/health?format=json', app), {
		redirect: 'error',
	})
	const version = health.ok
		? ((await health.json()) as { commitSha?: string })
		: null
	if (version?.commitSha !== sha) {
		throw new Error(
			'Preview /health is not serving the requested diagnostic SHA.',
		)
	}
	const endpoint = new URL('/__maintenance/unified-permissions', app)
	const cookieSecret = ci
		? derivePreviewReproCookieSecret(worker, sha, client.apiToken)
		: env('COOKIE_SECRET')
	const bearer = createHmac('sha256', cookieSecret)
		.update('unified-permissions-maintenance-v1')
		.digest('hex')
	async function maintenance(body: { orgId?: string; apply?: boolean }) {
		const response = await fetch(endpoint, {
			method: 'POST',
			redirect: 'error',
			headers: {
				Authorization: `Bearer ${bearer}`,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(90_000),
		})
		const result = (await response.json().catch(() => null)) as {
			error?: string
			planned?: number
			applied?: number
			nextCursor?: unknown
		} | null
		if (!response.ok || !result) {
			throw new Error(
				`HTTP ${response.status}: ${result?.error ?? 'no JSON diagnostic'}`,
			)
		}
		return {
			planned: result.planned,
			applied: result.applied,
			hasNextPage: Boolean(result.nextCursor),
		}
	}
	// Authenticate without building any org plan or writing before seeding.
	await maintenance({ orgId: 'preview-repro-auth-check-no-such-org' })
	const databases = await resolveRehearsalDatabases(client, worker)
	const db = databases.find(({ role }) => role === 'app')!
	const username = `repro-${randomBytes(6).toString('hex')}`
	const credentials = {
		username,
		email: `${username}@example.invalid`,
		password: randomBytes(24).toString('base64url'),
	}
	const admin = {
		username: `${username}-admin`,
		email: `${username}-admin@example.invalid`,
		passwordHash: await createPasswordHash(
			randomBytes(24).toString('base64url'),
		),
		admin: false,
	}
	await queryD1(
		client,
		db.uuid,
		[
			buildSeedUserSql({
				...credentials,
				passwordHash: await createPasswordHash(credentials.password),
				admin: false,
				plan: 'max',
			}),
			buildSeedUserSql(admin),
			buildSeedFeatureFlagOverrideSql({
				email: credentials.email,
				flagKey: 'files-workspace',
			}),
			buildSeedFeatureFlagOrgOverrideSql({
				ownerEmail: credentials.email,
				flagKey: 'files-workspace',
			}),
		].join('\n'),
	)
	const [org] = await queryD1<{ orgId: string }>(
		client,
		db.uuid,
		'SELECT personal_org_id AS orgId FROM users WHERE email = ?',
		[credentials.email],
	)
	if (!org?.orgId)
		throw new Error('The synthetic seed owner has no personal org.')
	const session = await openRehearsalSession(app, credentials)
	try {
		await seedBatches('packages and enablements', size(400), 4, async (i) => {
			const files = packageFiles(username, i)
			const saved = await retryReproPackageSave(i, (onErrorBody) =>
				callCapability(session, 'packageSave', { files }, onErrorBody),
			)
			await callCapability(session, 'enablementEnable', {
				packageId: readStringAt(saved, ['package_id'], 'packageSave'),
				triggerKind: 'cron',
				triggerName: 'backfill-job-0',
			})
		})
		await seedBatches('memories', size(2000), 4, (i) =>
			callCapability(session, 'metaMemoryUpsert', {
				subject: `Synthetic ${i}`,
				summary: `Preview backfill fixture ${i}`,
				dedupe_key: `preview-backfill-${i}`,
				verified_by_agent: true,
			}),
		)
		await seedBatches('files', size(2000), 4, (i) =>
			callCapability(session, 'fileCreate', {
				file_id: randomUUID(),
				write_id: randomUUID(),
				name: `fixture-${i}.txt`,
				media_type: 'text/plain',
				content: 'fixture',
			}),
		)
	} finally {
		await session.close()
	}
	const credentialCount = size(2000)
	await queryD1(
		client,
		db.uuid,
		`INSERT INTO mcp_server_settings (id, user_id, name, url, enabled)
		SELECT value, ?, 'repro-credential-' || key, 'https://example.invalid/mcp', 0
		FROM json_each(?)`,
		[
			org.orgId,
			JSON.stringify(
				Array.from({ length: credentialCount }, () => randomUUID()),
			),
		],
	)
	console.log('credentials', credentialCount)
	const jobsDb = databases.find(({ role }) => role === 'jobs')!
	const [jobs] = await queryD1<{ count: number }>(
		client,
		jobsDb.uuid,
		'SELECT COUNT(*) AS count FROM jobs WHERE user_id = ?',
		[org.orgId],
	)
	if (jobs?.count !== size(400) * 5) {
		throw new Error(
			`Seeded ${jobs?.count ?? 0} jobs instead of the expected ${size(400) * 5}.`,
		)
	}
	console.log('jobs', jobs.count)
	// API creation gives the owner explicit grants. Add a second privileged
	// member so the old apply path has grants to stage.
	await queryD1(
		client,
		db.uuid,
		`
INSERT INTO org_memberships (org_id, user_id, role, created_at)
SELECT ?, stable_user_id, 'admin', CURRENT_TIMESTAMP FROM users WHERE email = ?
`,
		[org.orgId, admin.email],
	)
	// The deployed cutover predates API-seeded data, including FileStore
	// timestamps. Recreate coverage only after seeding the disposable preview.
	await queryD1(
		client,
		db.uuid,
		`
UPDATE unified_permission_cutover SET captured_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = 1
`,
	)
	await queryD1(
		client,
		db.uuid,
		`
INSERT OR IGNORE INTO unified_permission_cutover_members (org_id, user_id, role)
SELECT org_id, user_id, role FROM org_memberships WHERE org_id = ? AND deleted_at IS NULL AND role IN ('owner', 'admin')
`,
		[org.orgId],
	)
	for (const apply of [false, true]) {
		const phase = apply ? 'first apply page' : 'dry run'
		const start = performance.now()
		try {
			const result = await maintenance({ orgId: org.orgId, apply })
			if (!result.planned)
				throw new Error(
					'No planned grants; fixture did not exercise the backfill.',
				)
			reportPhase(phase, start, JSON.stringify(result))
		} catch (error) {
			reportPhase(
				phase,
				start,
				error instanceof Error ? error.message : String(error),
			)
			process.exitCode = 1
		}
	}
}

if (import.meta.main) await main()
