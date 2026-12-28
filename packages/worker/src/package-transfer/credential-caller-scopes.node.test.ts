import { expect, test, vi } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import { consoleInfo } from '#worker/test-support/console-spies.ts'
import { OrgTransferApplyWorkflow } from '#worker/package-transfer/apply-workflow.ts'
import { packageTransferCredentialUseBudget } from '#worker/package-transfer/credential-use.ts'
import {
	credentialSourceUsageDryRunRefusals,
	scanCredentialSourceUsage,
} from '#worker/package-transfer/credentials.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import {
	addPackage,
	cacheValues,
	fakeStep,
	gammaDependency,
	insertArtifact,
	scanUsage,
	seedCredential,
	startWorkflow,
	testEnv,
	transfer,
} from '#worker/test-support/credential-transfer.ts'
import {
	createEffects,
	dst,
	now,
	pkgA,
	pkgB,
	pkgC,
	src,
} from '#worker/test-support/org-transfer.ts'

vi.mock('#worker/org-transfer/effects.ts', () => ({
	defaultOrgTransferEffects: ({ env }: { env: Env }) =>
		createEffects({ db: env.APP_DB, calls: [], backups: [] }),
}))

vi.mock('#mcp/memory/memory-vectorize.ts', () => ({
	memoryVectorId: (memoryId: string) => `memory_${memoryId}`,
	deleteMemoryVector: vi.fn(async () => {}),
	upsertMemoryVector: vi.fn(async () => {}),
}))

vi.mock('#worker/package-registry/source.ts', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	loadServingPackageManifestBySourceId: async () => ({
		manifest: { kody: {} },
	}),
}))

vi.mock('#worker/jobs/jobs-data.ts', () => ({
	jobsData: () => ({ listJobsForUser: async () => [] }),
}))

vi.mock('#worker/mcp-client/hub-transfer.ts', () => ({
	mcpClientHubTransferStub: () => ({
		listServerIdsForTransfer: async () => [],
	}),
}))

/** A need no credential resolves, so the scan has to read caller scopes. */
function declareUnmatchedNeed(sqlite: DatabaseSync, kodyId: string) {
	insertArtifact(sqlite, {
		kodyId,
		needs: [
			{
				key: 'unmatched',
				provider: 'unmatched-provider',
				description: 'API.',
				multiple: false,
			},
		],
	})
}

function callerScopeCacheKeys() {
	return [...cacheValues.keys()].filter((key) =>
		key.startsWith('credential-caller-scopes:'),
	)
}

/** Fails D1 reads of api tokens while `failing()`; the caller scopes read them. */
function flakyScopeEnv(db: D1Database, failing: () => boolean) {
	const flaky = new Proxy(db, {
		get(target, property) {
			const value = Reflect.get(target, property)
			if (property !== 'prepare') {
				return typeof value === 'function' ? value.bind(target) : value
			}
			return (sql: string) => {
				if (failing() && sql.includes('FROM api_tokens'))
					throw new Error('D1 unavailable')
				return target.prepare(sql)
			}
		},
	})
	return testEnv(flaky)
}

function boundedCallerReads(
	db: D1Database,
	sqlite: DatabaseSync,
	options: {
		before?: (name: string, attempt: number) => void
		rejectRead?: () => boolean
	} = {},
) {
	const insertUser = sqlite.prepare(
		`INSERT INTO users (username, email, password_hash, stable_user_id)
		 VALUES (?, ?, 'x', ?)`,
	)
	const insertMembership = sqlite.prepare(
		`INSERT INTO org_memberships (org_id, user_id, role, created_at)
		 VALUES (?, ?, 'owner', ?)`,
	)
	for (let index = 0; index < 35; index += 1) {
		const person = `fixture-caller-${index}`
		insertUser.run(person, `${person}@example.test`, person)
		insertMembership.run(src, person, now)
	}
	const callers = new Set<unknown>()
	const boundedDb = new Proxy(db, {
		get(target, property) {
			const value = Reflect.get(target, property)
			if (property !== 'prepare')
				return typeof value === 'function' ? value.bind(target) : value
			return (sql: string) => {
				const statement = target.prepare(sql)
				if (
					sql.includes(
						'SELECT o.id AS org_id, o.slug AS org_slug, m.role AS role',
					)
				) {
					return new Proxy(statement, {
						get(target, property) {
							const value = Reflect.get(target, property)
							if (property !== 'bind')
								return typeof value === 'function' ? value.bind(target) : value
							return (...values: Array<unknown>) => {
								callers.add(values[0])
								if (callers.size > 16 || options.rejectRead?.())
									throw new Error('Caller read budget exhausted for step')
								return target.bind(...values)
							}
						},
					})
				}
				return statement
			}
		},
	})
	return {
		env: testEnv(boundedDb),
		...fakeStep({
			before: (name, attempt) => {
				callers.clear()
				options.before?.(name, attempt)
			},
		}),
	}
}

test('a single staying package crosses durable caller pages and still blocks a credential move', async () => {
	const { db, sqlite, credentialId } = await seedCredential()
	insertArtifact(sqlite, {
		kodyId: 'beta',
		needs: [
			{
				key: 'example',
				kind: 'secret',
				provider: 'example',
				description: 'API.',
				multiple: false,
			},
		],
	})
	const plan = await transfer({
		db,
		from: src,
		to: dst,
		packageIds: [pkgA, pkgC],
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	const { step, names, env } = boundedCallerReads(db, sqlite)
	const result = await startWorkflow({
		db,
		env,
		step,
		packageIds: [pkgA, pkgC],
		credentialId,
		expectedFingerprint: plan.fingerprint,
	})
	expect(consoleInfo).not.toHaveBeenCalledWith(
		expect.stringContaining('package-transfer-credential-use-caller-scopes'),
	)
	expect(result).toMatchObject({
		applied: false,
		refusals: [expect.objectContaining({ code: 'credential_used_in_source' })],
		scan: { scanned: 1 },
	})
	expect(
		names.filter((name) => name.startsWith('scan page 1 caller scopes ')),
	).toEqual([
		'scan page 1 caller scopes 1',
		'scan page 1 caller scopes 2',
		'scan page 1 caller scopes 3',
	])
	expect(names).toContain('scan page 1 with caller scopes')
	expect(names).not.toContain('apply')
})

test('a package-only dry run resolves caller scopes without scanning staying packages', async () => {
	const { db, sqlite } = await seedCredential()
	declareUnmatchedNeed(sqlite, 'beta')
	const { step, names, env } = boundedCallerReads(db, sqlite)
	const workflow = new OrgTransferApplyWorkflow({} as ExecutionContext, env)
	const result = await workflow.run(
		{
			instanceId: 'fixture-dry-run',
			workflowName: 'org-transfer',
			timestamp: new Date(),
			payload: {
				dryRun: true,
				actor: { userId: 'person-brad', username: null },
				baseUrl: 'https://example.test',
				fromOrgId: src,
				toOrgId: dst,
				packageIds: [pkgB],
			},
		},
		step,
	)
	expect(consoleInfo).not.toHaveBeenCalledWith(
		expect.stringContaining('package-transfer-credential-use-caller-scopes'),
	)
	expect(result).toMatchObject({
		outcome: 'complete',
		reason: null,
		credential_use_scan: null,
		plan: {
			credentialUse: {
				uses: [{ package_id: pkgB, status: 'resolved' }],
				warnings: [],
			},
		},
	})
	expect(
		names.filter((name) =>
			name.startsWith('moved credential use page 1 caller scopes '),
		),
	).toHaveLength(3)
	expect(names).not.toContain('initial credential use page')
})

async function planStayingPackage() {
	const fixture = await seedCredential()
	const { db, sqlite, credentialId } = fixture
	declareUnmatchedNeed(sqlite, 'beta')
	const packageIds = [pkgA, pkgC]
	const plan = await transfer({
		db,
		from: src,
		to: dst,
		packageIds,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	return {
		...fixture,
		packageIds,
		expectedFingerprint: plan.fingerprint,
	}
}

test.each([false, true])(
	'background caller batching resumes after a deferred checkpoint (persistent: %s)',
	async (persistent) => {
		const setup = await planStayingPackage()
		let fail = false
		const prefix = 'initial credential use page caller scopes 2'
		const { env, step, names } = boundedCallerReads(setup.db, setup.sqlite, {
			before(name) {
				fail =
					name === prefix || (persistent && name.startsWith(`${prefix} retry`))
			},
			rejectRead: () => fail,
		})
		const result = await new OrgTransferApplyWorkflow(
			{} as ExecutionContext,
			env,
		).run(
			{
				instanceId: 'fixture-dry-run',
				workflowName: 'org-transfer',
				timestamp: new Date(),
				payload: {
					dryRun: true,
					actor: { userId: 'person-brad', username: null },
					baseUrl: 'https://example.test',
					fromOrgId: src,
					toOrgId: dst,
					packageIds: setup.packageIds,
					credentialIds: [setup.credentialId],
				},
			},
			step,
		)
		expect(
			names.filter(
				(name) => name === 'initial credential use page caller scopes 1',
			),
		).toHaveLength(1)
		expect(names).toContain(`${prefix} retry 1`)
		expect(result).toMatchObject(
			persistent
				? {
						outcome: 'refused',
						plan: null,
						reason: expect.stringMatching(/beta.*API_KEY/),
					}
				: {
						outcome: 'complete',
						reason: null,
						credential_use_scan: { next_cursor: null },
					},
		)
	},
)

test.each([false, true])(
	'only a failed caller batch is retried (persistent failure: %s)',
	async (persistent) => {
		const setup = await planStayingPackage()
		let fail = false
		const workflow = boundedCallerReads(setup.db, setup.sqlite, {
			before(name, attempt) {
				fail =
					name === 'scan page 1 caller scopes 2' &&
					(persistent || attempt === 1)
			},
			rejectRead: () => fail,
		})
		const result = await startWorkflow({ ...setup, ...workflow })
		expect(
			workflow.names.filter((name) => name === 'scan page 1 caller scopes 1'),
		).toHaveLength(1)
		expect(
			workflow.names.filter((name) => name === 'scan page 1 caller scopes 2'),
		).toHaveLength(persistent ? 4 : 2)
		expect(result.applied).toBe(!persistent)
		if (persistent) {
			expect(result.refusals).toMatchObject([
				{ code: 'credential_use_unscanned' },
			])
			expect(workflow.names).not.toContain('apply')
		}
	},
)

test('a changed scope input refreshes the request and uses fresh batches', async () => {
	const setup = await planStayingPackage()
	const workflow = boundedCallerReads(setup.db, setup.sqlite, {
		before(name) {
			if (name === 'scan page 1 with caller scopes')
				setup.sqlite
					.prepare(
						'UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?',
					)
					.run(src)
		},
	})
	const result = await startWorkflow({ ...setup, ...workflow })
	expect(result.applied).toBe(true)
	expect(workflow.names).toContain('scan page 1 refreshed caller scopes 1')
	expect(workflow.names).toContain('scan page 1 refreshed with caller scopes')
})

test('apply refuses before a caller batch exceeds the checkpoint budget', async () => {
	const setup = await planStayingPackage()
	const workflow = boundedCallerReads(setup.db, setup.sqlite)
	const result = await startWorkflow({ ...setup, ...workflow, maxScanSteps: 2 })
	expect(result.applied).toBe(false)
	expect(result.refusals).toMatchObject([
		{
			code: 'credential_use_unscanned',
			message: expect.stringContaining('workflow step limit'),
		},
	])
	expect(workflow.names).toEqual([
		'plan',
		'scan page 1',
		'scan page 1 caller scopes 1',
	])
})

test('the apply gate reuses validated caller scopes even when scope-cache writes fail', async () => {
	const setup = await planStayingPackage()
	const workflow = boundedCallerReads(setup.db, setup.sqlite)
	const cache = workflow.env.CREDENTIAL_USE_CACHE_KV
	const put = vi
		.spyOn(cache, 'put')
		.mockImplementation(async (key, value, options) => {
			if (key.startsWith('credential-caller-scopes:'))
				throw new Error('Cache unavailable')
			cacheValues.set(key, {
				value: String(value),
				ttl: options?.expirationTtl,
			})
		})
	try {
		const result = await startWorkflow({ ...setup, ...workflow })
		expect(put).toHaveBeenCalledWith(
			expect.stringMatching(/^credential-caller-scopes:/),
			expect.any(String),
			expect.any(Object),
		)
		expect(callerScopeCacheKeys()).toEqual([])
		expect(result).toMatchObject({ applied: true, scan: { rechecked: 0 } })
	} finally {
		put.mockRestore()
	}
})

test('the 101-package apply gate bounds D1 queries and verifies owner metadata once per pass', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	for (let index = 0; index < 98; index++) {
		const kodyId = `fixture-${index}`
		addPackage(sqlite, kodyId, 'export default () => 1')
		insertArtifact(sqlite, { kodyId, dependencies: [gammaDependency] })
	}
	let digestQueries = 0
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	const counts = {
		digest: {
			pages: 0,
			sources: 0,
			redirects: 0,
			keys: 0,
			reachable: 0,
			callerInputs: 0,
		},
		recheck: {
			pages: 0,
			sources: 0,
			redirects: 0,
			keys: 0,
			reachable: 0,
			callerInputs: 0,
		},
	}
	let pass: keyof typeof counts | undefined
	let applying = false
	const observedDb = new Proxy(db, {
		get(target, property) {
			const value = Reflect.get(target, property)
			if (property !== 'prepare')
				return typeof value === 'function' ? value.bind(target) : value
			return (sql: string) => {
				if (
					applying &&
					sql.includes('source_id AS sourceId FROM saved_packages')
				) {
					pass = sql.includes('json_each(?4)') ? 'recheck' : 'digest'
					expect(sql).toContain(pass === 'digest' ? 'LIMIT 5' : 'LIMIT 2')
					counts[pass].pages++
				}
				if (pass) {
					if (pass === 'digest') digestQueries++
					if (
						sql.includes('SELECT stable_user_id, username FROM active_people')
					)
						counts[pass].callerInputs++
					if (sql.includes('s.held_commit') && sql.includes('LIMIT 128'))
						counts[pass].sources++
					if (sql.includes('JOIN package_owner_redirects r'))
						counts[pass].redirects++
					if (sql.includes("b.scope = 'package'") && sql.includes('LIMIT 128'))
						counts[pass].keys++
					if (
						sql.includes('SELECT DISTINCT user_id FROM credential_org_grants')
					)
						counts[pass].reachable++
				}
				return target.prepare(sql)
			}
		},
	})
	const { step } = fakeStep({
		before: (name) => {
			applying = name === 'apply'
			if (!applying) return
			insertArtifact(sqlite, { kodyId: 'alpha' })
			insertArtifact(sqlite, {
				kodyId: 'beta',
				code: `const token = '{{secret:API_KEY}}'`,
			})
		},
	})
	const result = await startWorkflow({
		db,
		env: testEnv(observedDb),
		credentialId,
		expectedFingerprint: planned.fingerprint,
		step,
	})
	expect(result).toMatchObject({
		outcome: 'refused',
		applied: false,
		scan: { scanned: 101, rechecked: 2 },
		refusals: [expect.objectContaining({ code: 'credential_used_in_source' })],
	})
	expect(counts).toEqual({
		digest: {
			pages: 26,
			sources: 2,
			redirects: 2,
			keys: 2,
			reachable: 2,
			callerInputs: 2,
		},
		recheck: {
			pages: 2,
			sources: 2,
			redirects: 2,
			keys: 2,
			reachable: 2,
			callerInputs: 2,
		},
	})
	// Each candidate load first settles the org's expired temporary grants.
	expect(digestQueries).toBeLessThanOrEqual(184)
})

test.each(['between pages', 'before commit'])(
	'the apply gate refuses a package Key rename %s',
	async (when) => {
		const { sqlite, db, credentialId } = await seedCredential()
		addPackage(sqlite, 'fixture-extra-1', 'export default () => 1')
		addPackage(sqlite, 'fixture-extra-2', 'export default () => 1')
		sqlite
			.prepare(
				`INSERT INTO secret_buckets (id, user_id, scope, binding_key)
			 VALUES ('fixture-package-bucket', ?, 'package', ?)`,
			)
			.run(src, pkgB)
		sqlite
			.prepare(
				`INSERT INTO secret_entries (bucket_id, name, encrypted_value)
			 SELECT 'fixture-package-bucket', name, encrypted_value FROM secret_entries WHERE id = ?`,
			)
			.run(credentialId)
		insertArtifact(sqlite, {
			kodyId: 'beta',
			code: `const token = '{{secret:API_KEY}}'`,
		})
		const planned = await transfer({
			db,
			from: src,
			to: dst,
			credentialIds: [credentialId],
			mode: 'dry-run',
		})
		expect(planned.refusals).toEqual([])
		let applying = false
		let pages = 0
		let renamed = false
		const observedDb = new Proxy(db, {
			get(target, property) {
				const value = Reflect.get(target, property)
				if (property !== 'prepare')
					return typeof value === 'function' ? value.bind(target) : value
				return (sql: string) => {
					if (
						applying &&
						sql.includes('source_id AS sourceId FROM saved_packages')
					)
						pages++
					if (
						applying &&
						!renamed &&
						(when === 'between pages'
							? pages === 2
							: sql.includes(
									'staying package source changed during credential transfer',
								))
					) {
						sqlite
							.prepare(
								`UPDATE secret_entries SET name = 'RENAMED_KEY' WHERE bucket_id = 'fixture-package-bucket'`,
							)
							.run()
						renamed = true
					}
					return target.prepare(sql)
				}
			},
		})
		const { step } = fakeStep({
			before: (name) => {
				applying = name === 'apply'
			},
		})
		const result = await startWorkflow({
			db: observedDb,
			credentialId,
			expectedFingerprint: planned.fingerprint,
			step,
		})
		expect(renamed).toBe(true)
		expect(pages).toBe(2)
		expect(result).toMatchObject({
			outcome: 'refused',
			applied: false,
			refusals: [
				expect.objectContaining({
					code: 'credential_use_unscanned',
					message: expect.stringContaining('metadata'),
				}),
			],
			backup_key: when === 'before commit' ? expect.any(String) : null,
		})
		expect(
			sqlite.prepare('SELECT COUNT(*) AS count FROM package_transfers').get(),
		).toEqual({ count: 0 })
	},
)

test('the apply fallback enumerates one caller batch at a time and preserves digests and conflicts', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	boundedCallerReads(db, sqlite)
	insertArtifact(sqlite, {
		kodyId: 'beta',
		needs: [
			{
				key: 'example',
				kind: 'secret',
				provider: 'example',
				description: 'API.',
				multiple: false,
			},
		],
	})
	const scan = {
		env: {
			...testEnv(db),
			CREDENTIAL_USE_CACHE_KV: undefined,
		} as unknown as Env,
		from: { id: src, slug: 'source' },
		packageIds: new Set([pkgA, pkgC]),
		credentialIds: new Set([credentialId]),
		cursor: null,
		maxPackages: 1,
	}
	const baseline = await scanCredentialSourceUsage(scan)
	expect(baseline.blockers).toMatchObject([
		{ code: 'credential_used_in_source' },
	])
	consoleInfo.mockClear()
	const bounded = await scanCredentialSourceUsage({
		...scan,
		callerScopePaging: { mode: 'reuse' },
	})
	expect(bounded).toEqual(baseline)
	expect(
		consoleInfo.mock.calls
			.flat()
			.filter((line) => String(line).includes('under-lease caller batch start'))
			.map((line) => JSON.parse(String(line)).callers),
	).toEqual([16, 16, 4])
})

test.each([false, true])(
	'oversized scope checkpoint reads retry without rerunning the request (persistent failure: %s)',
	async (persistent) => {
		const setup = await planStayingPackage()
		const workflow = boundedCallerReads(setup.db, setup.sqlite)
		setup.sqlite
			.prepare('UPDATE users SET username = ? WHERE stable_user_id = ?')
			.run('x'.repeat(400 * 1024), 'fixture-caller-0')
		const bundleKv = workflow.env.BUNDLE_ARTIFACTS_KV
		const { kv } = createMemoryKvNamespace()
		const get = kv.get.bind(kv)
		let reads = 0
		vi.spyOn(kv, 'get').mockImplementation(
			(key: string | Array<string>, ...options) => {
				if (
					typeof key !== 'string' ||
					!key.startsWith('package-transfer:checkpoint:')
				)
					return Reflect.apply(bundleKv.get, bundleKv, [key, ...options])
				if (key.includes(':chunk:')) {
					reads++
					if (persistent || reads === 1)
						throw new Error('Checkpoint read unavailable')
				}
				return Reflect.apply(get, undefined, [key, ...options])
			},
		)
		workflow.env.BUNDLE_ARTIFACTS_KV = kv
		const result = await startWorkflow({ ...setup, ...workflow })
		expect(
			workflow.names.filter((name) => name === 'scan page 1'),
		).toHaveLength(1)
		expect(reads).toBe(persistent ? 3 : 2)
		expect(result.applied).toBe(!persistent)
		if (persistent)
			expect(result.refusals).toMatchObject([
				{ code: 'credential_use_unscanned' },
			])
	},
)

test('a credential granted after the moved-package snapshot has its name masked', async () => {
	const { db, sqlite } = await seedCredential()
	const privateName = 'private-fixture-key'
	const privateId = 'private-fixture-id'
	insertArtifact(sqlite, {
		kodyId: 'beta',
		needs: [
			{
				key: 'fixture-need',
				provider: 'fixture-provider',
				description: 'API.',
				multiple: false,
			},
		],
	})
	const { env, step } = boundedCallerReads(db, sqlite, {
		before(name) {
			if (name === 'moved credential use page 1 caller scopes 1')
				sqlite
					.prepare(
						'INSERT INTO credential_org_grants (credential_id, user_id, org_id, created_at) VALUES (?, ?, ?, ?)',
					)
					.run(privateId, 'fixture-caller-0', src, now)
		},
	})
	sqlite
		.prepare(
			'INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, ?, ?, ?)',
		)
		.run('org-fixture', 'fixture', now, now)
	sqlite
		.prepare('UPDATE users SET personal_org_id = ? WHERE stable_user_id = ?')
		.run('org-fixture', 'fixture-caller-0')
	sqlite.exec(`INSERT INTO secret_buckets (id, user_id, scope, binding_key)
		VALUES ('fixture-bucket', 'org-fixture', 'user', '')`)
	sqlite
		.prepare(`INSERT INTO secret_entries (id, bucket_id, name, provider, encrypted_value)
		VALUES (?, 'fixture-bucket', ?, 'fixture-provider', 'fixture-encrypted')`)
		.run(privateId, privateName)
	const workflow = new OrgTransferApplyWorkflow({} as ExecutionContext, env)
	const result = await workflow.run(
		{
			instanceId: 'fixture-private-dry-run',
			workflowName: 'org-transfer',
			timestamp: new Date(),
			payload: {
				dryRun: true,
				actor: { userId: 'person-brad', username: null },
				baseUrl: 'https://example.test',
				fromOrgId: src,
				toOrgId: dst,
				packageIds: [pkgB],
			},
		},
		step,
	)
	expect(result).toMatchObject({
		outcome: 'complete',
		plan: {
			credentialUse: {
				uses: [{ uses: [{ credential: 'a private credential', how: 'auto' }] }],
				warnings: [
					{
						code: 'credential_stays_behind',
						message: expect.stringContaining('private credential'),
					},
				],
			},
		},
	})
	expect(JSON.stringify(result)).not.toContain(privateName)
})

test('a caller scope timeout defers the package to the next page instead of recording it unknown', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	declareUnmatchedNeed(sqlite, 'beta')
	const timedOut = await scanUsage({
		db,
		credentialIds: [credentialId],
		budget: { ...packageTransferCredentialUseBudget, callerScopesBudgetMs: 0 },
	})
	expect(timedOut.unknown).toEqual([])
	expect(timedOut.next_cursor).toBe(pkgB)
	expect(timedOut.stopped_at?.reason).toContain(
		'credential caller scopes not enumerated',
	)
	expect(callerScopeCacheKeys()).toEqual([])
	// Stalled at the same cursor, a dry run says to retry, not to report it.
	const stalled = await scanUsage({
		db,
		credentialIds: [credentialId],
		cursor: pkgB,
		budget: { ...packageTransferCredentialUseBudget, callerScopesBudgetMs: 0 },
	})
	expect(stalled.next_cursor).toBe(pkgB)
	expect(
		credentialSourceUsageDryRunRefusals(stalled, 'bradhave', pkgB).find(
			(finding) => finding.code === 'credential_use_unscanned',
		)?.message,
	).toContain('This is transient')
	const retried = await scanUsage({
		db,
		credentialIds: [credentialId],
		cursor: timedOut.next_cursor,
	})
	expect(retried.unknown).toEqual([])
	expect(retried.next_cursor).toBeNull()
	expect(retried.digests.map(([id]) => id)).toEqual([pkgB, pkgC])
})

test('pages of one scan compute caller scopes once and share them', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	declareUnmatchedNeed(sqlite, 'alpha')
	declareUnmatchedNeed(sqlite, 'gamma')
	const first = await scanUsage({
		db,
		credentialIds: [credentialId],
		budget: { ...packageTransferCredentialUseBudget },
	})
	expect(first.unknown).toEqual([])
	expect(callerScopeCacheKeys()).toHaveLength(1)
	// A later page reuses them: it would defer if it had to compute them.
	const later = await scanUsage({
		db,
		credentialIds: [credentialId],
		cursor: pkgC,
		budget: { ...packageTransferCredentialUseBudget, callerScopesBudgetMs: 0 },
	})
	expect(later.unknown).toEqual([])
	expect(later.next_cursor).toBeNull()
	expect(later.digests).toEqual(first.digests.filter(([id]) => id === pkgC))
	expect(callerScopeCacheKeys()).toHaveLength(1)
	// A change to who can run packages computes them again.
	sqlite
		.prepare(`UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?`)
		.run(src)
	const changed = await scanUsage({
		db,
		credentialIds: [credentialId],
		cursor: pkgC,
		budget: { ...packageTransferCredentialUseBudget, callerScopesBudgetMs: 0 },
	})
	expect(changed.next_cursor).toBe(pkgC)
	expect(changed.unknown).toEqual([])
})

test('the apply workflow retries a scan page whose caller scopes failed, then moves', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	declareUnmatchedNeed(sqlite, 'beta')
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	let failing = false
	const { names, step } = fakeStep({
		before: (name, attempt) => {
			failing =
				name === 'scan page 1' || (name === 'scan page 2' && attempt === 1)
		},
	})
	const result = await startWorkflow({
		db,
		credentialId,
		expectedFingerprint: planned.fingerprint,
		step,
		env: flakyScopeEnv(db, () => failing),
	})
	expect(result.refusals).toEqual([])
	expect(result.applied).toBe(true)
	// Page 1 moved the cursor to the deferred package; page 2 retried it.
	expect(names.filter((name) => name === 'scan page 2')).toHaveLength(2)
})

test('the apply workflow refuses as transient when caller scopes fail on every retry', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	declareUnmatchedNeed(sqlite, 'beta')
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	let scanning = false
	const { names, step } = fakeStep({
		before: (name) => {
			scanning = name.startsWith('scan page ')
		},
	})
	const result = await startWorkflow({
		db,
		credentialId,
		expectedFingerprint: planned.fingerprint,
		step,
		env: flakyScopeEnv(db, () => scanning),
	})
	expect(result.applied).toBe(false)
	expect(result.refusals).toEqual([
		expect.objectContaining({
			code: 'credential_use_unscanned',
			message: expect.stringContaining('This is transient: apply again.'),
		}),
	])
	expect(names.filter((name) => name === 'scan page 2')).toHaveLength(4)
	expect(names).not.toContain('apply')
})

test('caller scopes cached before the personal credential filter changed are not reused', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	declareUnmatchedNeed(sqlite, 'alpha')
	declareUnmatchedNeed(sqlite, 'gamma')
	await scanUsage({ db, credentialIds: [credentialId] })
	const [key] = callerScopeCacheKeys()
	expect(key).toMatch(/^credential-caller-scopes:v2:/)
	const entry = cacheValues.get(key!)!
	cacheValues.delete(key!)
	cacheValues.set(key!.replace(':v2:', ':v1:'), {
		...entry,
		value: JSON.stringify({ ...JSON.parse(entry.value), version: 1 }),
	})
	const result = await scanUsage({
		db,
		credentialIds: [credentialId],
		cursor: pkgC,
		budget: { ...packageTransferCredentialUseBudget, callerScopesBudgetMs: 0 },
	})
	expect(result.next_cursor).toBe(pkgC)
})

test('cached caller scopes miss once a grant they depend on expires', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	declareUnmatchedNeed(sqlite, 'alpha')
	declareUnmatchedNeed(sqlite, 'gamma')
	const startedAt = Date.parse('2026-06-01T00:00:00.000Z')
	vi.useFakeTimers({ toFake: ['Date'], now: startedAt })
	try {
		sqlite
			.prepare(
				`INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type, subject_id, preset, created_by_user_id, created_at, updated_at, expires_at)
				 VALUES ('grant-expiring', ?, 'package', ?, 'user', 'person-ann', 'use', 'person-brad', ?, ?, ?)`,
			)
			.run(src, pkgC, now, now, new Date(startedAt + 60 * 60_000).toISOString())
		await scanUsage({ db, credentialIds: [credentialId] })
		expect(callerScopeCacheKeys()).toHaveLength(1)
		const cachedScan = () =>
			scanUsage({
				db,
				credentialIds: [credentialId],
				cursor: pkgC,
				budget: {
					...packageTransferCredentialUseBudget,
					callerScopesBudgetMs: 0,
				},
			})
		expect((await cachedScan()).next_cursor).toBeNull()
		vi.setSystemTime(startedAt + 2 * 60 * 60_000)
		// Recomputing is needed, and a zero budget defers instead.
		expect((await cachedScan()).next_cursor).toBe(pkgC)
	} finally {
		vi.useRealTimers()
	}
})

test('cached caller scopes miss once a profile they depend on expires', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	declareUnmatchedNeed(sqlite, 'alpha')
	declareUnmatchedNeed(sqlite, 'gamma')
	const startedAt = Date.parse('2026-06-01T00:00:00.000Z')
	vi.useFakeTimers({ toFake: ['Date'], now: startedAt })
	try {
		sqlite
			.prepare(
				`INSERT INTO profiles (id, org_id, acting_user_id, name, depth, created_by_user_id, created_at, updated_at, expires_at)
				 VALUES ('profile-expiring', ?, 'person-ann', 'expiring', 1, 'person-ann', ?, ?, ?)`,
			)
			.run(src, now, now, new Date(startedAt + 60 * 60_000).toISOString())
		await scanUsage({ db, credentialIds: [credentialId] })
		expect(callerScopeCacheKeys()).toHaveLength(1)
		const cachedScan = () =>
			scanUsage({
				db,
				credentialIds: [credentialId],
				cursor: pkgC,
				budget: {
					...packageTransferCredentialUseBudget,
					callerScopesBudgetMs: 0,
				},
			})
		expect((await cachedScan()).next_cursor).toBeNull()
		vi.setSystemTime(startedAt + 2 * 60 * 60_000)
		// Recomputing is needed, and a zero budget defers instead.
		expect((await cachedScan()).next_cursor).toBe(pkgC)
	} finally {
		vi.useRealTimers()
	}
})
