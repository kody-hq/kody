import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	writePublishedCredentialNeeds,
	writePublishedSourceSnapshot,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { ownManifestCredentialNeeds } from '#worker/credentials/credential-needs.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { getEntitySourceById } from './entity-sources.ts'
import {
	runStagedPublishWorkStep,
	stagePublishWorkFiles,
	type PublishWorkRequest,
} from './publish-work.ts'

const org = 'org-example' as OwnerId
const publisher = 'person-example'
const commit = 'commit-example'
const date = '2026-01-01T00:00:00Z'
const dependencies = 30
const needsPerPackage = 72
const credentials = 1600
const profileFiles = 160

function cpuMs(start: NodeJS.CpuUsage) {
	const { user, system } = process.cpuUsage(start)
	return Math.round((user + system) / 1000)
}

test('reconciles a large staged app and its unchanged republish', async () => {
	using sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const queries: Array<string> = []
	let sampleHeap = () => {}
	const db = createD1FromSqlite(sqlite, {
		queries,
		maxBindings: 100,
		onQueryRows: () => sampleHeap(),
	})
	const { kv } = createMemoryKvNamespace()
	let kvReads = 0
	const env = {
		APP_DB: db,
		AUDIT_DB: createAuditTestDb(),
		BUNDLE_ARTIFACTS_KV: kv,
	} as Env
	await provisionPersonalOrg(db, {
		stableUserId: publisher,
		username: 'publisher',
	})
	sqlite
		.prepare(
			'INSERT INTO orgs (id, slug, plan, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
		)
		.run(org, 'example', 'pro', date, date)
	sqlite
		.prepare(
			'INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
		)
		.run(org, publisher, 'owner', date)
	sqlite
		.prepare(
			"INSERT INTO secret_buckets (id, user_id, scope, binding_key) VALUES (?, ?, 'user', '')",
		)
		.run('org-keys', org)
	const insertKey = sqlite.prepare(
		"INSERT INTO secret_entries (id, bucket_id, name, provider, encrypted_value) VALUES (?, 'org-keys', ?, ?, 'fixture')",
	)
	const insertMapping = sqlite.prepare(
		"INSERT INTO credential_mappings (id, org_id, package_id, need_key, target, credential_ids_json, created_at, updated_at) VALUES (?, ?, ?, ?, 'org', ?, ?, ?)",
	)
	const credentialId = (i: number) => `key-example-${i}`
	for (let i = 0; i < credentials; i++) {
		insertKey.run(credentialId(i), `key-${i}`, `provider-${i}`)
	}
	async function register(index: number, imports: string) {
		const app = index === dependencies
		const leaf = app ? 'app' : `dep-${index}`
		const id = `package-${leaf}`
		const sourceId = `source-${leaf}`
		const slots = Object.fromEntries(
			Array.from({ length: needsPerPackage }, (_, i) => {
				const credential = (index * needsPerPackage + i) % credentials
				const key = `need-${index}-${i}`
				insertMapping.run(
					`mapping-${key}`,
					org,
					id,
					key,
					JSON.stringify([credentialId(credential)]),
					date,
					date,
				)
				return [
					key,
					{
						kind: 'secret',
						provider: `provider-${credential}`,
						description: key,
					},
				]
			}),
		)
		const content = JSON.stringify({
			name: `@example/${leaf}`,
			exports: { '.': './index.ts' },
			kody: {
				description: 'Synthetic publish',
				credentials: slots,
				...(app ? { app: { entry: './index.ts' } } : {}),
			},
		})
		const files = {
			'package.json': content,
			'index.ts': `${imports}\nexport default () => 1`,
			...(app
				? Object.fromEntries(
						Array.from({ length: profileFiles }, (_, i) => [
							`fixtures/large-${i}.txt`,
							`file-${i} `.padEnd(28_000, 'x'),
						]),
					)
				: {}),
		}
		sqlite
			.prepare(
				"INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, manifest_path, source_root, published_commit, created_at, updated_at) VALUES (?, ?, 'package', ?, ?, 'package.json', '', ?, ?, ?)",
			)
			.run(sourceId, org, id, `repo-${leaf}`, commit, date, date)
		sqlite
			.prepare(
				'INSERT INTO saved_packages (id, user_id, kody_id, name, description, source_id, has_app, is_internet_visible, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)',
			)
			.run(
				id,
				org,
				leaf,
				`@example/${leaf}`,
				'Synthetic publish',
				sourceId,
				Number(app),
				date,
				date,
			)
		const source = await getEntitySourceById(db, sourceId)
		if (!source) throw new Error('Missing synthetic source')
		if (!app) {
			await writePublishedSourceSnapshot({ env, source, files })
			const manifest = parseAuthoredPackageJson({ content, mode: 'published' })
			await writePublishedCredentialNeeds({
				env,
				sourceId,
				publishedCommit: commit,
				needs: ownManifestCredentialNeeds(manifest),
			})
		}
		return { source, files }
	}
	for (let i = 0; i < dependencies; i++) await register(i, '')
	const { source, files } = await register(
		dependencies,
		Array.from(
			{ length: dependencies },
			(_, i) => `import dep${i} from 'kody:@example/dep-${i}'`,
		).join('\n'),
	)
	const stagingKey = await stagePublishWorkFiles({
		kv,
		userId: org,
		tree: { files, kodyIgnoredDeclarationFiles: [] },
	})
	const input = {
		source,
		publishedCommit: commit,
		publisherId: publisher,
		baseUrl: 'https://example.com',
	}

	async function measure(request: PublishWorkRequest) {
		queries.length = 0
		kvReads = 0
		const start = process.cpuUsage()
		const baseHeap = process.memoryUsage().heapUsed
		let peakHeap = baseHeap
		sampleHeap = () => {
			peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed)
		}
		let stagingCpuMs = 0
		let stagingKvReads = 0
		const result = await runStagedPublishWorkStep({
			env: {
				...env,
				BUNDLE_ARTIFACTS_KV: {
					...kv,
					async get(key: string, options?: never) {
						kvReads++
						const value = await kv.get(key, options)
						sampleHeap()
						return value
					},
				} as KVNamespace,
			},
			request,
			onStep: async (step) => {
				sampleHeap()
				if (step !== 'staging') {
					stagingCpuMs = cpuMs(start)
					stagingKvReads = kvReads
				}
			},
		})
		sampleHeap()
		if (process.env.KODY_PROFILE_PUBLISH_BENCHMARK === '1') {
			process.stdout.write(
				JSON.stringify({
					op: request.op,
					cpuMs: cpuMs(start),
					sampledPeakHeapMiB: +((peakHeap - baseHeap) / 2 ** 20).toFixed(1),
					stagingCpuMs,
					stagingKvReads,
					kvReads,
					d1Statements: queries.length,
					credentialListQueries: queries.filter((q) =>
						q.includes('AS bucket_scope'),
					).length,
					grantWrites: queries.filter((q) =>
						/^(INSERT INTO grant[s_]|UPDATE grants SET deleted_at)/.test(q),
					).length,
				}) + '\n',
			)
		}
		return result
	}
	const scanRequest = {
		op: 'package-app-profile-scan',
		stagingKey,
		userId: org,
		input,
	} as const
	const scan = await measure(scanRequest)
	expect(scan).toEqual({ status: 'clean', capabilities: [] })
	const grantRequest = {
		op: 'package-app-profile-grants',
		stagingKey,
		userId: org,
		input: { ...input, scan: { status: 'clean', capabilities: [] } },
	} satisfies PublishWorkRequest
	expect(await measure(grantRequest)).toMatchObject({
		status: 'granted',
		added: credentials + dependencies,
	})
	for (let i = 0; i < 3; i++) {
		expect(await measure(grantRequest)).toMatchObject({
			status: 'granted',
			added: 0,
		})
		expect(
			queries.filter((query) =>
				/^(INSERT INTO grant[s_]|UPDATE grants SET deleted_at)/.test(query),
			),
		).toHaveLength(0)
	}
	insertKey.run(credentialId(credentials), 'new-key', 'new-provider')
	sqlite
		.prepare(
			'UPDATE credential_mappings SET credential_ids_json = ? WHERE id = ?',
		)
		.run(
			JSON.stringify([credentialId(0), credentialId(credentials)]),
			'mapping-need-0-0',
		)
	expect(await measure(grantRequest)).toMatchObject({
		status: 'granted',
		added: 1,
	})
})
