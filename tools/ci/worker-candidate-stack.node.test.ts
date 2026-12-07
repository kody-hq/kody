import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, test, vi } from 'vitest'
import { planPreviewOriginQueues } from './preview-queue-plan.ts'
import {
	assertPreviewResourceName,
	buildPreviewResourceNames,
	isPreviewProvisioningName,
} from './preview-resources.ts'
import {
	assertCandidateBindings,
	candidateAccount,
	candidateArtifactsToken,
	candidateStack,
	candidateWorkerName,
	needsAdditiveRehearsalMigration,
	prepareCandidateStack,
	rehearsalProbeStack,
	rehearsalStack,
	resolvePrRehearsalStacks,
	runCandidateCommand,
} from './worker-candidate-stack.ts'
import { releaseWorkerNames, releaseWorkers } from './worker-release-bundles.ts'
import {
	hasPrRehearsalMigrationChanges,
	runPrRehearsal,
} from './worker-release-rehearsal.ts'

test('candidate commands can complete without buffering migration output', () => {
	expect(() =>
		runCandidateCommand([
			'-e',
			'require("node:fs").writeSync(1, "x".repeat(2 ** 21))',
		]),
	).not.toThrow()
	expect(
		runCandidateCommand(['-p', '"binding=example"'], { captureOutput: true }),
	).toBe('binding=example\n')
	expect(() => runCandidateCommand(['-e', 'process.exit(1)'])).toThrow(
		'Isolated candidate command failed',
	)
})

test('a migration PR cannot leave its tag or D1 state for an unrelated rehearsal', async () => {
	const base = [{ tag: 'main', new_sqlite_classes: ['Main'] }]
	const branch = [...base, { tag: 'feature', new_sqlite_classes: ['Feature'] }]
	const config = 'packages/platform-worker/wrangler.jsonc'
	const changed = (paths: string, migrations = base) =>
		hasPrRehearsalMigrationChanges('head', (command, at) =>
			command === 'diff'
				? paths
				: JSON.stringify({
						env: {
							preview: {
								migrations: at === `head:${config}` ? migrations : base,
							},
						},
						vars: { feature: at === `head:${config}` },
					}),
		)
	expect(changed(config, branch)).toBe(true)
	expect(
		changed(config, [{ tag: 'main', new_sqlite_classes: ['Other'] }]),
	).toBe(true)
	expect(changed(config)).toBe(false)
	for (const migration of [
		'packages/worker/migrations/0001_init.sql',
		'packages/worker/audit-migrations/0001_init.sql',
		'packages/jobs-worker/migrations/0001_init.sql',
	])
		expect(changed(migration)).toBe(true)

	const tags = new Map([
		[rehearsalProbeStack as string, 'main'],
		[rehearsalStack as string, 'main'],
	])
	const d1 = (stack: string) => {
		const names = buildPreviewResourceNames(stack)
		return [
			names.d1DatabaseName,
			names.auditD1DatabaseName,
			names.jobsD1DatabaseName,
		]
	}
	const sharedD1 = [...d1(rehearsalProbeStack), ...d1(rehearsalStack)]
	await runPrRehearsal(
		'refs/pull/123/merge',
		changed(config, branch),
		async (stacks) => {
			const isolatedD1 = [...d1(stacks.gate), ...d1(stacks.target)]
			expect(new Set([...sharedD1, ...isolatedD1]).size).toBe(12)
			for (const stack of [stacks.gate, stacks.target]) {
				expect(() => assertPreviewResourceName(stack, 'worker')).not.toThrow()
				for (const queue of planPreviewOriginQueues(stack).queueNames) {
					expect(queue.length).toBeLessThanOrEqual(63)
					expect(isPreviewProvisioningName(queue, stack)).toBe(true)
				}
				expect(
					needsAdditiveRehearsalMigration(branch, tags.get(stack) ?? 'main'),
				).toBe(true)
				tags.set(stack, 'feature')
			}
		},
	)
	await runPrRehearsal(
		'refs/pull/456/merge',
		changed(config),
		async (stacks, isolated) => {
			expect(isolated).toBe(false)
			expect(stacks).toEqual({
				gate: rehearsalProbeStack,
				target: rehearsalStack,
			})
			for (const stack of [stacks.gate, stacks.target])
				expect(needsAdditiveRehearsalMigration(base, tags.get(stack))).toBe(
					false,
				)
		},
	)
})

test('only incompatible shared migration state retries in the temporary pair', async () => {
	const ref = 'refs/pull/123/merge'
	const attempts: Array<string> = []
	await runPrRehearsal(ref, false, async ({ gate }, isolated) => {
		attempts.push(gate)
		if (!isolated)
			needsAdditiveRehearsalMigration(
				[{ tag: 'main', new_classes: ['Main'] }],
				'old-pr',
			)
	})
	expect(attempts).toEqual([
		rehearsalProbeStack,
		resolvePrRehearsalStacks(ref, true).gate,
	])
	await expect(
		runPrRehearsal(ref, false, async (_stacks, isolated) => {
			expect(isolated).toBe(false)
			throw new Error('probe failed')
		}),
	).rejects.toThrow('probe failed')
	expect(() => resolvePrRehearsalStacks('refs/heads/main', true)).toThrow(
		'merge ref',
	)
})

test('candidate jobs bootstrap keeps the generated config suffix', async () => {
	const directory = await mkdtemp(path.join(os.tmpdir(), 'candidate-jobs-'))
	try {
		const config = path.join(directory, 'wrangler-candidate.generated.json')
		const bootstrap = path.join(
			directory,
			'wrangler-candidate-bootstrap.generated.json',
		)
		const outputs = runCandidateCommand(
			[
				'tools/ci/jobs-worker-resources.ts',
				'ensure',
				'--env',
				'preview',
				'--worker-name',
				`${rehearsalStack}-jobs`,
				'--host-worker-name',
				rehearsalStack,
				'--jobs-d1-name',
				`${rehearsalStack}-jobs-db`,
				'--out-config',
				config,
				'--dry-run',
			],
			{ captureOutput: true },
		)
		expect(outputs.split('\n')).toContain(
			`jobs_wrangler_bootstrap_config=${bootstrap}`,
		)
		expect(
			JSON.parse(await readFile(bootstrap, 'utf8')).env.preview.services,
		).toBeUndefined()
	} finally {
		await rm(directory, { recursive: true, force: true })
	}
})

test('candidate Artifacts prefers its dedicated credential and otherwise matches PR previews', () => {
	try {
		vi.stubEnv('CLOUDFLARE_PREVIEW_ARTIFACTS_API_TOKEN', '')
		expect(candidateArtifactsToken('deploy')).toBe('deploy')
		vi.stubEnv('CLOUDFLARE_PREVIEW_ARTIFACTS_API_TOKEN', 'artifacts')
		expect(candidateArtifactsToken('deploy')).toBe('artifacts')
	} finally {
		vi.unstubAllEnvs()
	}
})

test('release stacks can be provisioned but are outside automatic preview cleanup', () => {
	for (const stack of [candidateStack, rehearsalProbeStack, rehearsalStack]) {
		expect(isPreviewProvisioningName(`${stack}-jobs-db`, stack)).toBe(true)
		expect(() => assertPreviewResourceName(stack, 'worker')).toThrow()
	}
})

test('each release stack can provision every isolated producer and dead-letter queue', () => {
	for (const stack of [candidateStack, rehearsalProbeStack, rehearsalStack]) {
		for (const queue of planPreviewOriginQueues(stack).queueNames) {
			expect(queue.length).toBeLessThanOrEqual(63)
			expect(isPreviewProvisioningName(queue, stack)).toBe(true)
		}
	}
})

test('never resolves an isolated release target to a production script', () => {
	const production = Object.values(releaseWorkerNames)
	for (const stack of [
		candidateStack,
		rehearsalProbeStack,
		rehearsalStack,
	] as const) {
		for (const worker of releaseWorkers) {
			expect(production).not.toContain(candidateWorkerName(stack, worker))
		}
	}
	expect(() =>
		assertCandidateBindings(
			{ services: [{ service: releaseWorkerNames.origin }] },
			rehearsalStack,
		),
	).toThrow('non-candidate script')
	expect(() =>
		assertCandidateBindings(
			{ services: [{ service: rehearsalProbeStack }] },
			rehearsalStack,
		),
	).toThrow('non-candidate script')
	expect(() =>
		assertCandidateBindings(
			{ services: [{ service: rehearsalStack }] },
			rehearsalStack,
		),
	).not.toThrow()
})

test('fails closed unless the configured account matches CI and the environment is preview', () => {
	try {
		vi.stubEnv('CLOUDFLARE_API_TOKEN', 'fixture')
		vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'wrong-account')
		vi.stubEnv('CI_CLOUDFLARE_ACCOUNT_ID', 'ci-account')
		vi.stubEnv('CLOUDFLARE_ENV', 'preview')
		expect(candidateAccount).toThrow('CI account in preview mode')
		vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'ci-account')
		vi.stubEnv('CLOUDFLARE_ENV', 'production')
		expect(candidateAccount).toThrow('CI account in preview mode')
		vi.stubEnv('CLOUDFLARE_ENV', 'preview')
		expect(candidateAccount().accountId).toBe('ci-account')
	} finally {
		vi.unstubAllEnvs()
	}
})

test('rejects a Workflow binding to a production script', () => {
	expect(() =>
		assertCandidateBindings(
			{ workflows: [{ script_name: releaseWorkerNames.runtime }] },
			rehearsalStack,
		),
	).toThrow('non-candidate script')
})

test('only additive tags after the applied tag can use the rehearsal migration path', () => {
	const migrations = [
		{ tag: 'retired-class', deleted_classes: ['AlreadyRetired'] },
		{ tag: 'file-rooms-v1', new_sqlite_classes: ['FileRoom'] },
		{
			tag: 'app-rate-limits-v1',
			new_sqlite_classes: ['PackageAppRateLimitBucket'],
		},
	]
	expect(needsAdditiveRehearsalMigration(migrations, 'file-rooms-v1')).toBe(
		true,
	)
	expect(
		needsAdditiveRehearsalMigration(migrations, 'app-rate-limits-v1'),
	).toBe(false)
	for (const unknown of [undefined, 'different-history']) {
		expect(() => needsAdditiveRehearsalMigration(migrations, unknown)).toThrow(
			'Cannot establish the installed rehearsal migration history',
		)
	}
})

test.each([
	{ renamed_classes: [{ from: 'Old', to: 'New' }] },
	{ deleted_classes: ['Old'] },
	{
		transferred_classes: [
			{ from: 'Old', from_script: 'old-worker', to: 'New' },
		],
	},
])(
	'rejects pending non-additive changes even when the tag adds a class (%j)',
	(change) => {
		expect(() =>
			needsAdditiveRehearsalMigration(
				[
					{ tag: 'v1', new_sqlite_classes: ['Existing'] },
					{ tag: 'v2', new_sqlite_classes: ['Added'], ...change },
				],
				'v1',
			),
		).toThrow('Refusing non-additive rehearsal migration: v2.')
	},
)

test('does not allow automatic migrations for the Deploy candidate stack', async () => {
	await expect(
		prepareCandidateStack({
			stack: candidateStack,
			root: '.',
			tree: '',
			commit: '',
			migrateRehearsal: true,
		}),
	).rejects.toThrow('Automatic migrations are only allowed for rehearsals')
})
