import { releaseFingerprints } from './dr-worker-release.ts'
import {
	front,
	runtime,
	servingWorkers,
	planRollback,
	type Fleet,
} from '../../packages/shared/src/dr-release.ts'
import { readFileSync } from 'node:fs'
import { expect, test, vi } from 'vitest'
import {
	assertLivePackageAppLimiter,
	assertRollbackOriginCompatibility,
	assertRollbackRuntimeCompatibility,
	readLedgerTuple,
	selectRollbackTuple,
} from './production-worker-ledger.ts'

const v1 = '11111111-1111-1111-1111-111111111111'
const v2 = '22222222-2222-2222-2222-222222222222'
const prior = { platform: v1, runtime: v1, origin: v1 }
const latest = { ...prior, origin: v2 }

function release(version: string) {
	const versions = Object.fromEntries(
		servingWorkers.map((name) => [name, version]),
	) as Fleet
	return {
		commit: version,
		versions,
		schema: 'schema',
		migrations: { ...versions, [runtime]: 'tag' },
		secrets: 'unchanged',
	}
}

test('only the serving front can move ahead of runtime and the verified prefix resumes after a failure', async () => {
	const target = release(v1)
	const source = {
		...release(v2),
		migrations: target.migrations,
		verifiedPreviousFront: v1,
	}
	const records = [source, target]
	const input = {
		records,
		source,
		target,
		live: source.versions,
		servingFront: true,
	}
	await assertRollbackRuntimeCompatibility(input)
	expect(planRollback(records, input.live, false).remaining).toEqual(
		servingWorkers,
	)
	expect(planRollback(records, input.live, true).remaining.slice(0, 4)).toEqual(
		['kody-production', front, runtime, 'kody-platform'],
	)
	const partial = { ...input.live, 'kody-production': v1, [front]: v1 }
	expect(planRollback(records, partial, true).remaining[0]).toBe(runtime)
	await expect(
		assertRollbackRuntimeCompatibility({ ...input, records: [source] }),
	).rejects.toThrow('never recorded together')
	await expect(
		assertRollbackRuntimeCompatibility({
			...input,
			source: { ...source, verifiedPreviousFront: undefined },
		}),
	).rejects.toThrow('No verified call')
	expect(() => planRollback(records, target.versions, true)).toThrow('No older')
})

test('ledger rotation preserves secret comparisons across cutover and abort', () => {
	const target = { ...release(v1), ...releaseFingerprints('same', 'old') }
	const source = { ...release(v2), migrations: target.migrations }
	const overlap = releaseFingerprints('same', 'next', 'old')
	const rotated = { ...source, ...overlap }
	expect(planRollback([rotated, target], source.versions, false).target).toBe(
		target,
	)
	const beforeAbort = { ...target, ...overlap }
	expect(
		planRollback(
			[{ ...source, secrets: target.secrets }, beforeAbort],
			source.versions,
			false,
		).target,
	).toBe(beforeAbort)
	const changed = {
		...source,
		...releaseFingerprints('different', 'next', 'old'),
	}
	expect(() => planRollback([changed, target], source.versions, false)).toThrow(
		'rotation',
	)
})

test('refuses changes to secrets, schema and DO lifecycle including intervening records', () => {
	const target = release(v1)
	const source = { ...release(v2), migrations: target.migrations }
	for (const [change, reason] of [
		[{ secrets: 'new' }, 'rotation'],
		[{ schema: 'other' }, 'D1'],
		[{ migrations: release(v2).migrations }, 'lifecycle'],
	] as const) {
		expect(() =>
			planRollback(
				[source, { ...source, ...change }, target],
				source.versions,
				false,
			),
		).toThrow(reason)
	}
})

test('approved rollback checks browser visit support on the exact origin version being restored', async () => {
	const binding = { type: 'plain_text', name: 'APP_BROWSER_VISITS', text: '1' }
	const read = vi.fn(async (id: string) => ({
		id,
		resources: { bindings: [binding] },
	}))
	await assertRollbackOriginCompatibility(
		latest,
		{ ...latest, platform: v2 },
		read,
	)
	expect(read).not.toHaveBeenCalled()
	await assertRollbackOriginCompatibility(latest, prior, read)
	expect(read).toHaveBeenCalledWith(v1)
	for (const version of [
		null,
		{ id: v1 },
		{ id: v2, resources: { bindings: [binding] } },
		{ id: v1, resources: { bindings: [{ ...binding, text: '0' }] } },
		{ id: v1, resources: { bindings: [{ ...binding, type: 'secret_text' }] } },
	]) {
		await expect(
			assertRollbackOriginCompatibility(latest, prior, async () => version),
		).rejects.toThrow('browser visits')
	}
})

test('single-worker migrations require every live limiter to match the release flag', () => {
	const platform = {
		className: 'PackageAppRateLimitBucket',
		scriptName: undefined,
	}
	const state = {
		className: 'PackageAppRateLimitBucketV2',
		scriptName: 'kody-app-state',
	}
	expect(() =>
		assertLivePackageAppLimiter('kody-platform', platform, false),
	).not.toThrow()
	expect(() =>
		assertLivePackageAppLimiter(
			'kody-runtime',
			{
				...platform,
				scriptName: 'kody-platform',
			},
			false,
		),
	).not.toThrow()
	expect(() =>
		assertLivePackageAppLimiter('kody-production', state, true),
	).not.toThrow()
	for (const [binding, desired] of [
		[state, false],
		[platform, true],
		[undefined, false],
	] as const) {
		expect(() =>
			assertLivePackageAppLimiter('kody-platform', binding, desired),
		).toThrow('Use a coordinated production Deploy to change limiter targets.')
	}
})

test('rejects malformed and incomplete production tuples', () => {
	expect(readLedgerTuple(prior)).toEqual(prior)
	expect(() => readLedgerTuple({ origin: v1 })).toThrow(
		'Invalid Worker version',
	)
	expect(() => readLedgerTuple({ ...prior, origin: '--yes' })).toThrow(
		'Invalid Worker version',
	)
})

test('selects the newest verified tuple that is not already serving', () => {
	expect(selectRollbackTuple([latest, prior], latest)).toEqual(prior)
	expect(
		selectRollbackTuple([latest, prior], { ...latest, platform: v2 }),
	).toEqual(latest)
	expect(selectRollbackTuple([latest], latest)).toBeUndefined()
})

function rollbackRuntimeFixture() {
	const frontCommit = 'a'.repeat(40)
	const oldCommit = 'b'.repeat(40)
	const commitBinding = {
		name: 'APP_COMMIT_SHA',
		type: 'plain_text',
		text: frontCommit,
	}
	return {
		live: { ...latest, runtime: v2 },
		targetRuntime: v1,
		readWildcardOwner: vi.fn(() => 'kody-package-app-front' as const),
		readFrontBindings: vi.fn(async () => [
			commitBinding,
			{
				name: 'RUNTIME_WORKER',
				type: 'service',
				service: 'kody-runtime',
				entrypoint: 'RuntimeWorkerService',
			},
		]),
		readRecords: vi.fn(() => [
			{
				commit: frontCommit,
				versions: { ...latest, runtime: v2 },
				migrationHead: {},
			},
			{ commit: oldCommit, versions: prior, migrationHead: {} },
		]),
	}
}

test('refuses a runtime version recorded only for a different release while the front uses runtime RPC', async () => {
	const input = rollbackRuntimeFixture()
	await expect(assertRollbackRuntimeCompatibility(input)).rejects.toThrow(
		'the target runtime version was not recorded for that front release',
	)
	await expect(assertRollbackRuntimeCompatibility(input)).rejects.not.toThrow(
		'Newest older recorded tuple',
	)
	await expect(
		assertRollbackRuntimeCompatibility({
			...input,
			readFrontBindings: async () => [
				{ name: 'RUNTIME_WORKER', type: 'service' },
			],
		}),
	).rejects.toThrow('Cannot roll back kody-runtime')
})

test('refuses the first target but identifies the newest older compatible tuple', async () => {
	const input = rollbackRuntimeFixture()
	const [paired, incompatible] = input.readRecords()
	const live = {
		...input.live,
		runtime: '33333333-3333-3333-3333-333333333333',
	}
	const compatible = {
		...paired!,
		commit: 'c'.repeat(40),
		versions: { ...prior, runtime: v2 },
	}
	await expect(
		assertRollbackRuntimeCompatibility({
			...input,
			live,
			readRecords: () => [
				{ ...paired!, versions: live },
				incompatible!,
				compatible,
				paired!,
			],
		}),
	).rejects.toThrow(
		`Newest older recorded tuple compatible with the serving front: release ${compatible.commit} (platform ${v1}, runtime ${v2}, origin ${v1}).`,
	)
})

test('allows the recorded runtime version paired with the serving front', async () => {
	const input = rollbackRuntimeFixture()
	await expect(
		assertRollbackRuntimeCompatibility({
			...input,
			readRecords: () =>
				input.readRecords().map((record) => ({ ...record, versions: prior })),
		}),
	).resolves.toBeUndefined()
})

test('allows rollback without a runtime change or without a serving front runtime dependency', async () => {
	const input = rollbackRuntimeFixture()
	await assertRollbackRuntimeCompatibility({ ...input, targetRuntime: v2 })
	expect(input.readWildcardOwner).not.toHaveBeenCalled()
	await assertRollbackRuntimeCompatibility({
		...input,
		readWildcardOwner: () => 'kody-runtime',
	})
	expect(input.readFrontBindings).not.toHaveBeenCalled()
	input.readFrontBindings.mockResolvedValueOnce([])
	await assertRollbackRuntimeCompatibility(input)
	expect(input.readRecords).not.toHaveBeenCalled()
})

test('production operations require typed confirmation and repository maintain or admin permission', () => {
	const workflow = readFileSync(
		new URL(
			'../../.github/workflows/production-worker-operations.yml',
			import.meta.url,
		),
		'utf8',
	)
	expect(workflow).toContain('inputs.operation == inputs.confirmation')
	expect(workflow).toContain('environment: production\n')
	expect(workflow).toContain('secrets.CLOUDFLARE_API_TOKEN')
	expect(workflow).toContain('/collaborators/$encoded_actor/permission')
	expect(workflow).toContain(
		'.role_name == "maintain" or .role_name == "admin"',
	)
	expect(workflow.indexOf('Authorize production operation')).toBeLessThan(
		workflow.indexOf('actions/checkout'),
	)
	expect(workflow).toContain(
		'node tools/ci/production-worker-ledger.ts rollback',
	)
	expect(workflow).toMatch(
		/migrate-runtime\|migrate-platform\)\s+node tools\/ci\/production-worker-ledger\.ts check-package-app-limiter/,
	)
	expect(workflow.indexOf('check-package-app-limiter')).toBeLessThan(
		workflow.indexOf('production-resources.ts ensure'),
	)
})

test('approved bootstrap and migrations pass only option pairs to config generators', () => {
	const workflow = readFileSync(
		new URL(
			'../../.github/workflows/production-worker-operations.yml',
			import.meta.url,
		),
		'utf8',
	)
	const lines = workflow.replaceAll(/\\\n\s*/g, ' ').split('\n')
	for (const worker of ['runtime', 'platform']) {
		const command = lines.find((line) =>
			line
				.trimStart()
				.startsWith(`node tools/ci/${worker}-worker-config.ts generate `),
		)
		expect(command).toBeDefined()
		expect(command?.split(' | ')[0]).toMatch(/ generate(?: +--[\w-]+ +\S+)+$/)
	}
})

test('the wildcard operations use the route helper and not the deployment steps', () => {
	const workflow = readFileSync(
		new URL(
			'../../.github/workflows/production-worker-operations.yml',
			import.meta.url,
		),
		'utf8',
	)
	expect(workflow).toContain('group: deploy-production')
	expect(workflow).toContain('inputs.operation == inputs.confirmation')
	const [, routeStep = ''] = workflow.split(
		'Switch the production package-app wildcard',
	)
	expect(
		routeStep.split('Generate reviewed production Worker configurations')[0],
	).toMatch(
		/inputs\.operation == 'route-package-app-front'[\s\S]*inputs\.operation ==\s+'rollback-package-app-front-route'[\s\S]*node tools\/ci\/package-app-wildcard-route\.ts/,
	)
	expect(
		workflow.match(
			/inputs\.operation == 'bootstrap' \|\| inputs\.operation ==\s+'migrate-runtime' \|\| inputs\.operation == 'migrate-platform'/g,
		),
	).toHaveLength(2)
})

test('fresh topology links jobs after the bootstrap origin but before the final origin', () => {
	const bootstrap =
		readFileSync(
			new URL(
				'../../.github/workflows/production-worker-operations.yml',
				import.meta.url,
			),
			'utf8',
		)
			.split('            bootstrap)')[1]
			?.split(';;')[0] ?? ''
	expect(bootstrap).toMatch(
		/deploy kody-production "\$ORIGIN_BOOTSTRAP_CONFIG"[\s\S]*deploy kody-jobs "\$jobs_config"[\s\S]*deploy kody-production "\$ORIGIN_CONFIG"/,
	)
})
