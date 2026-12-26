import * as childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { writeSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { inspect, parseEnv } from 'node:util'
import { expect, test, vi } from 'vitest'
import { planPreviewOriginQueues } from './preview-queue-plan.ts'
import {
	assertPreviewResourceName,
	buildPreviewResourceNames,
	isPreviewProvisioningName,
} from './preview-resources.ts'
import * as cloudflare from './resource-utils.ts'
import * as splitDeploy from './split-worker-deploy.ts'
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
import { runWorkerPromotion } from './worker-promotion.ts'
import * as releaseBundles from './worker-release-bundles.ts'
import { releaseWorkerNames, releaseWorkers } from './worker-release-bundles.ts'
import {
	createPrRehearsalStateCommit,
	planPrRehearsal,
	prepareRehearsalFleets,
	runPrRehearsal,
} from './worker-release-rehearsal.ts'

vi.mock('node:child_process', async (importOriginal) => {
	const actual = await importOriginal<typeof childProcess>()
	return { ...actual, spawn: vi.fn(actual.spawn) }
})

const { execFileSync } = childProcess

function stubCandidateCommands(
	run: (args: Array<string>) => string | { stderr: string; status: number },
) {
	return vi.spyOn(childProcess, 'spawn').mockImplementation(((
		_command: string,
		args: Array<string>,
		options: childProcess.SpawnOptions,
	) => {
		const child = new EventEmitter()
		const output = run(args)
		const ok = typeof output === 'string'
		const fd = options.stdio?.[ok ? 1 : 2]
		if (typeof fd === 'number') writeSync(fd, ok ? output : output.stderr)
		queueMicrotask(() => child.emit('close', ok ? 0 : output.status, null))
		return child
	}) as typeof childProcess.spawn)
}

test('PR rehearsal state records the tuple without copying PR workflows or history', async () => {
	const cwd = await mkdtemp(path.join(os.tmpdir(), 'rehearsal-state-'))
	try {
		const env = { ...process.env }
		for (const key of execFileSync('git', ['rev-parse', '--local-env-vars'], {
			encoding: 'utf8',
		})
			.trim()
			.split('\n'))
			delete env[key]
		const git = (...args: Array<string>) =>
			execFileSync('git', args, {
				cwd,
				env,
				encoding: 'utf8',
				stdio: ['ignore', 'pipe', 'inherit'],
			}).trim()
		git('init', '-q')
		await mkdir(path.join(cwd, '.github/workflows'), { recursive: true })
		await writeFile(
			path.join(cwd, '.github/workflows/validate.yml'),
			'name: PR validation\n',
		)
		git('add', '.github/workflows/validate.yml')
		const sourceTree = git('write-tree')
		const commit = git(
			'-c',
			'user.name=Fixture',
			'-c',
			'user.email=fixture@example.test',
			'commit-tree',
			sourceTree,
			'-m',
			'PR merge',
		)
		const state = {
			commit,
			runId: '1234',
			starting: { platform: 'p1', runtime: 'r1', origin: 'o1' },
			candidate: { platform: 'p2', runtime: 'r2', origin: 'o2' },
		}
		const recorded = createPrRehearsalStateCommit(state, git)
		expect(git('ls-tree', '-r', '--name-only', commit)).toBe(
			'.github/workflows/validate.yml',
		)
		expect(git('ls-tree', '-r', '--name-only', recorded)).toBe('')
		expect(git('show', '-s', '--format=%P', recorded)).toBe('')
		expect(JSON.parse(git('show', '-s', '--format=%B', recorded))).toEqual(
			state,
		)
	} finally {
		await rm(cwd, { recursive: true, force: true })
	}
})

test('candidate commands can complete without buffering migration output', async () => {
	await expect(
		runCandidateCommand([
			'-e',
			'require("node:fs").writeSync(1, "x".repeat(2 ** 21)); require("node:fs").writeSync(2, "y".repeat(2 ** 21))',
		]),
	).resolves.toBe('')
	expect(
		await runCandidateCommand(['-p', '"binding=example"'], {
			captureOutput: true,
		}),
	).toBe('binding=example\n')
	await expect(runCandidateCommand(['-e', 'process.exit(1)'])).rejects.toThrow(
		'Isolated candidate command failed: -e process.exit(1) (exit 1)',
	)
	await expect(
		runCandidateCommand(
			[
				'-e',
				'console.error("Cloudflare API 503 with token " + process.env.CLOUDFLARE_API_TOKEN + " and Bearer topsecret-header-token"); process.exit(1)',
			],
			{
				env: {
					...process.env,
					CLOUDFLARE_API_TOKEN: 'cf-super-secret-value-12345',
				},
			},
		),
	).rejects.toThrow(
		/Cloudflare API 503 with token \[REDACTED\] and Bearer \[REDACTED\]/,
	)
	const longSecret = 'cf-boundary-secret-'.padEnd(64, 'x')
	try {
		await runCandidateCommand(
			[
				'-e',
				'process.stderr.write(process.env.CLOUDFLARE_API_TOKEN + "\\n".repeat(8160)); process.exit(1)',
			],
			{
				env: {
					...process.env,
					CLOUDFLARE_API_TOKEN: longSecret,
				},
			},
		)
		expect.unreachable('expected runCandidateCommand to throw')
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		expect(message).toContain('Isolated candidate command failed')
		expect(message).not.toContain(longSecret.slice(-16))
	}
})

test('a failed spawn cannot leak child arguments through its cause', async () => {
	const secret = 'private-command-argument'
	const result = await runCandidateCommand(['arg', secret], {
		command: path.join(os.tmpdir(), 'nonexistent-candidate-command', secret),
		env: { API_TOKEN: secret },
	}).catch((error: unknown) => error)
	expect(result).toBeInstanceOf(Error)
	expect(inspect(result)).toContain('ENOENT')
	expect(inspect(result)).not.toContain(secret)
})

test.each([
	['tools/ci/worker-release-rehearsal.ts', true, false],
	['tools/ci/worker-candidate-stack.ts', true, false],
	['tools/ci/preview-resources.ts', true, false],
	['tools/ci/package-app-release.ts', true, true],
	['packages/worker/src/package-app-front.ts', true, true],
	['tools/ci/lint-warning-summary.ts', false, false],
] as const)(
	'chooses the rehearsal and canary for %s',
	(file, isolated, probeAppFront) => {
		const plan = planPrRehearsal('head', (...args) => {
			expect(args.slice(0, 6)).toEqual([
				'diff',
				'--name-only',
				'--no-renames',
				'head^1',
				'head',
				'--',
			])
			return args.includes(file) ? file : ''
		})
		expect(plan).toEqual({ isolated, probeAppFront })
	},
)

test('a migration PR cannot leave its tag or D1 state for an unrelated rehearsal', async () => {
	const base = [{ tag: 'main', new_sqlite_classes: ['Main'] }]
	const branch = [...base, { tag: 'feature', new_sqlite_classes: ['Feature'] }]
	const config = 'packages/platform-worker/wrangler.jsonc'
	const changed = (paths: string, migrations = base) =>
		planPrRehearsal('head', (command, at) =>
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
		).isolated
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
	const prepareIsolated = vi.fn(async () => {})
	await runPrRehearsal(
		'refs/pull/123/merge',
		changed(config, branch),
		async (stacks) => {
			expect(prepareIsolated).toHaveBeenCalledExactlyOnceWith(stacks)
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
		prepareIsolated,
	)
	prepareIsolated.mockClear()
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
		prepareIsolated,
	)
	expect(prepareIsolated).not.toHaveBeenCalled()
})

test('only incompatible shared migration state retries in the temporary pair', async () => {
	const ref = 'refs/pull/123/merge'
	const attempts: Array<string> = []
	await runPrRehearsal(
		ref,
		false,
		async ({ gate }, isolated) => {
			attempts.push(gate)
			if (!isolated)
				needsAdditiveRehearsalMigration(
					[{ tag: 'main', new_classes: ['Main'] }],
					'old-pr',
				)
		},
		async ({ gate }) => {
			attempts.push(`clean ${gate}`)
		},
	)
	expect(attempts).toEqual([
		rehearsalProbeStack,
		`clean ${resolvePrRehearsalStacks(ref, true).gate}`,
		resolvePrRehearsalStacks(ref, true).gate,
	])
	await expect(
		runPrRehearsal(
			ref,
			false,
			async (_stacks, isolated) => {
				expect(isolated).toBe(false)
				throw new Error('probe failed')
			},
			async () => {
				throw new Error('unexpected cleanup')
			},
		),
	).rejects.toThrow('probe failed')
	expect(() => resolvePrRehearsalStacks('refs/heads/main', true)).toThrow(
		'merge ref',
	)
})

test('a failed cleanup blocks isolated provisioning', async () => {
	const rehearse = vi.fn(async () => {})
	await expect(
		runPrRehearsal('refs/pull/123/merge', true, rehearse, async () => {
			throw new Error('cleanup failed')
		}),
	).rejects.toThrow('cleanup failed')
	expect(rehearse).not.toHaveBeenCalled()
})

test.each(['success', 'gate', 'target', 'both', 'limited capacity'])(
	'temporary fleets finish all started work before cleanup (%s)',
	async (scenario) => {
		const stacks = resolvePrRehearsalStacks('refs/pull/42/merge', true)
		const events: Array<string> = []
		try {
			vi.stubEnv('CLOUDFLARE_ENV', 'preview')
			vi.stubEnv('CI_CLOUDFLARE_ACCOUNT_ID', 'ci-account')
			vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'ci-account')
			vi.stubEnv('CLOUDFLARE_API_TOKEN', 'fixture')
			const remaining = scenario === 'limited capacity' ? 79 : 80
			using _headroom = vi
				.spyOn(cloudflare, 'assertDurableObjectNamespaceHeadroom')
				.mockResolvedValue({
					count: 500 - remaining,
					remaining,
					required: 40,
					limit: 500,
				})
			const gate = async () => {
				events.push('start gate')
				if (scenario === 'target')
					await new Promise<void>((resolve) => setImmediate(resolve))
				else await Promise.resolve()
				events.push('end gate')
				if (!['success', 'target'].includes(scenario))
					throw new Error('gate failed')
				return 'probe'
			}
			const target = async () => {
				events.push('start target')
				if (scenario !== 'target')
					await new Promise<void>((resolve) => setImmediate(resolve))
				events.push('end target')
				if (scenario === 'target' || scenario === 'both')
					throw new Error('target failed')
				return 'stack'
			}
			const preparation = prepareRehearsalFleets(stacks, gate, target)
			if (scenario === 'success') {
				await expect(preparation).resolves.toEqual({
					gate: 'probe',
					target: 'stack',
				})
			} else if (scenario === 'both') {
				await expect(preparation).rejects.toMatchObject({
					errors: [new Error('gate failed'), new Error('target failed')],
				})
			} else {
				await expect(preparation).rejects.toThrow(
					scenario === 'target' ? 'target failed' : 'gate failed',
				)
			}
			if (scenario === 'limited capacity')
				expect(events).toEqual(['start gate', 'end gate'])
			else
				expect(events).toEqual([
					'start gate',
					'start target',
					...(scenario === 'target'
						? ['end target', 'end gate']
						: ['end gate', 'end target']),
				])
		} finally {
			vi.unstubAllEnvs()
		}
	},
)

test('a failed shared gate leaves the existing rehearsal target untouched', async () => {
	const target = vi.fn(async () => 'existing')
	await expect(
		prepareRehearsalFleets(
			resolvePrRehearsalStacks('refs/pull/42/merge', false),
			async () => {
				throw new Error('gate probe failed')
			},
			target,
		),
	).rejects.toThrow('gate probe failed')
	expect(target).not.toHaveBeenCalled()
})

test('candidate jobs bootstrap keeps the generated config suffix', async () => {
	const directory = await mkdtemp(path.join(os.tmpdir(), 'candidate-jobs-'))
	try {
		const config = path.join(directory, 'wrangler-candidate.generated.json')
		const bootstrap = path.join(
			directory,
			'wrangler-candidate-bootstrap.generated.json',
		)
		const outputs = await runCandidateCommand(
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

test('candidate Artifacts requires its dedicated credential even with a deploy token', async () => {
	try {
		vi.stubEnv('CLOUDFLARE_API_TOKEN', 'deploy')
		for (const missing of [undefined, '', '   ']) {
			vi.stubEnv('CLOUDFLARE_PREVIEW_ARTIFACTS_API_TOKEN', missing)
			await expect(
				prepareCandidateStack({
					stack: candidateStack,
					root: '.',
					tree: '',
					commit: '',
				}),
			).rejects.toThrow(
				'Set the repository Actions secret CLOUDFLARE_PREVIEW_ARTIFACTS_API_TOKEN',
			)
		}
		vi.stubEnv('CLOUDFLARE_PREVIEW_ARTIFACTS_API_TOKEN', ' artifacts ')
		expect(candidateArtifactsToken()).toBe('artifacts')
	} finally {
		vi.unstubAllEnvs()
	}
})

test('release stacks can be provisioned but are outside automatic preview cleanup', () => {
	for (const stack of [candidateStack, rehearsalProbeStack, rehearsalStack]) {
		expect(isPreviewProvisioningName(`${stack}-jobs-db`, stack)).toBe(true)
		expect(() => assertPreviewResourceName(stack, 'worker')).toThrow(
			'Refusing to delete worker',
		)
	}
})

test('a rehearsal after a rejected upload carries the dedicated token on its new version', async () => {
	const directory = await mkdtemp(path.join(os.tmpdir(), 'candidate-release-'))
	const config = path.join(directory, 'wrangler.json')
	try {
		await writeFile(config, '{}')
		vi.stubEnv('CLOUDFLARE_ENV', 'preview')
		vi.stubEnv('CI_CLOUDFLARE_ACCOUNT_ID', 'ci-account')
		vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'ci-account')
		vi.stubEnv('CLOUDFLARE_API_TOKEN', 'deploy')
		vi.stubEnv('CLOUDFLARE_ARTIFACTS_API_TOKEN', 'unexpected')
		vi.stubEnv('CLOUDFLARE_PREVIEW_ARTIFACTS_API_TOKEN', 'artifacts')
		using commands = stubCandidateCommands(([script]) => {
			if (script === 'tools/ci/sync-worker-secrets.ts')
				throw new Error('Cloudflare 10215: latest version is not deployed')
			if (script === 'tools/ci/preview-resources.ts')
				return 'origin_deploy_mode=steady\norigin_entry=slim\njobs_d1_database_name=jobs\nrepo_session_blobs_bucket_name=repo'
			if (script === 'tools/ci/jobs-worker-resources.ts')
				return 'jobs_wrangler_config=jobs.json'
			return ''
		})
		using _bundles = vi
			.spyOn(releaseBundles, 'readReleaseBundles')
			.mockResolvedValue(
				{} as Awaited<ReturnType<typeof releaseBundles.readReleaseBundles>>,
			)
		using _staged = vi
			.spyOn(releaseBundles, 'stageReleaseConfig')
			.mockResolvedValue(config)
		using _api = vi
			.spyOn(cloudflare, 'cloudflareApiRequest')
			.mockImplementation(
				async ({ pathname }) =>
					({
						success: true,
						result:
							pathname === '/workers/subdomain'
								? { subdomain: 'ci' }
								: {
										bindings: [
											{
												type: 'service',
												name: 'KODY_API',
												service: rehearsalStack,
												entrypoint: 'KodyApi',
											},
										],
									},
					}) as Awaited<ReturnType<typeof cloudflare.cloudflareApiRequest>>,
			)
		const workerName = (args: ReadonlyArray<string>) =>
			args[args.indexOf('--name') + 1]!
		const live = new Map(
			releaseWorkers.map((worker) => [
				candidateWorkerName(rehearsalStack, worker),
				`baseline-${worker}`,
			]),
		)
		const latest = new Map(live)
		using _readLive = vi
			.spyOn(splitDeploy, 'readLiveWorkerVersion')
			.mockImplementation(async ({ args }) => {
				const name = workerName(args)
				const versionId = live.get(name)!
				return {
					versionId,
					supportsBrowserVisits:
						name === candidateWorkerName(rehearsalStack, 'origin'),
					hasUndeployedVersion: latest.get(name) !== versionId,
					message: undefined,
					commit: undefined,
				}
			})
		let run = 1
		using _upload = vi
			.spyOn(splitDeploy, 'uploadWorkerVersion')
			.mockImplementation(async ({ args, env }) => {
				const file = args[args.indexOf('--secrets-file') + 1]!
				expect(parseEnv(await readFile(file, 'utf8'))).toEqual({
					CLOUDFLARE_ARTIFACTS_API_TOKEN:
						'${CLOUDFLARE_PREVIEW_ARTIFACTS_API_TOKEN}',
				})
				expect(env?.CLOUDFLARE_PREVIEW_ARTIFACTS_API_TOKEN).toBe('artifacts')
				expect(env?.CLOUDFLARE_ARTIFACTS_API_TOKEN).toBeUndefined()
				const name = workerName(args)
				const versionId = `upload-${run}-${name}`
				latest.set(name, versionId)
				return { versionId, status: 0, output: '', errorMessage: '' }
			})
		using promote = vi
			.spyOn(splitDeploy, 'promoteWorkerVersion')
			.mockImplementation(async ({ args, versionId }) => {
				live.set(workerName(args), versionId)
				return { versionId, status: 0, output: '', errorMessage: '' }
			})
		const rehearse = async (broken: boolean) => {
			const target = await prepareCandidateStack({
				stack: rehearsalStack,
				root: directory,
				tree: 'tree',
				commit: 'commit',
				requireExisting: true,
			})
			return runWorkerPromotion({
				...target,
				canRestoreOrigin: true,
				async probe(phase) {
					if (broken && phase === 'before') throw new Error('broken fixture')
				},
				async freeze() {},
				async pause() {},
			})
		}

		await expect(rehearse(true)).rejects.toThrow('broken fixture')
		expect(promote).not.toHaveBeenCalled()
		const rejected = new Map(latest)
		expect(rejected).not.toEqual(live)
		run++
		await rehearse(false)
		expect(promote.mock.calls.map(([input]) => input.versionId)).toEqual(
			releaseWorkers.map(
				(worker) => `upload-2-${candidateWorkerName(rehearsalStack, worker)}`,
			),
		)
		expect(live).toEqual(latest)
		expect(
			commands.mock.calls.some(
				([, args]) => args?.[0] === 'tools/ci/sync-worker-secrets.ts',
			),
		).toBe(false)
	} finally {
		vi.unstubAllEnvs()
		await rm(directory, { recursive: true, force: true })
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

test('bootstrap failure propagates redacted last 40 lines of Wrangler stderr with cause', async () => {
	const directory = await mkdtemp(
		path.join(os.tmpdir(), 'candidate-bootstrap-err-'),
	)
	const config = path.join(directory, 'wrangler.json')
	try {
		await writeFile(config, '{}')
		vi.stubEnv('CLOUDFLARE_ENV', 'preview')
		vi.stubEnv('CI_CLOUDFLARE_ACCOUNT_ID', 'ci-account')
		vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'ci-account')
		vi.stubEnv('CLOUDFLARE_API_TOKEN', 'cf-deploy-secret-token-99999')
		vi.stubEnv(
			'CLOUDFLARE_PREVIEW_ARTIFACTS_API_TOKEN',
			'cf-artifacts-secret-token-88888',
		)
		const wranglerLines = [
			...Array.from({ length: 50 }, (_, index) => `wrangler line ${index + 1}`),
			'✘ [ERROR] Failed with token cf-deploy-secret-token-99999 and artifacts cf-artifacts-secret-token-88888 and Bearer header-secret-123456',
		]
		using _commands = stubCandidateCommands((args) => {
			const script = args[0]
			if (script === 'tools/ci/preview-resources.ts')
				return 'origin_deploy_mode=fresh\norigin_entry=slim\njobs_d1_database_name=jobs\nrepo_session_blobs_bucket_name=repo'
			if (script === 'tools/ci/jobs-worker-resources.ts')
				return 'jobs_wrangler_config=jobs.json\njobs_wrangler_bootstrap_config=jobs-bootstrap.json'
			if (script === 'deploy')
				return { stderr: wranglerLines.join('\n'), status: 7 }
			return ''
		})
		using _bundles = vi
			.spyOn(releaseBundles, 'readReleaseBundles')
			.mockResolvedValue(
				{} as Awaited<ReturnType<typeof releaseBundles.readReleaseBundles>>,
			)
		using _staged = vi
			.spyOn(releaseBundles, 'stageReleaseConfig')
			.mockResolvedValue(config)
		using _api = vi
			.spyOn(cloudflare, 'cloudflareApiRequest')
			.mockResolvedValue({
				success: true,
				result: { subdomain: 'ci' },
			} as Awaited<ReturnType<typeof cloudflare.cloudflareApiRequest>>)

		let caught: unknown
		try {
			await prepareCandidateStack({
				stack: rehearsalStack,
				root: directory,
				tree: 'tree',
				commit: 'commit',
			})
		} catch (error) {
			caught = error
		}
		expect(caught).toBeInstanceOf(Error)
		const err = caught as Error & { cause?: unknown }
		expect(err.cause).toMatchObject({ status: 7 })
		expect(err.message).toMatch(
			/^Could not bootstrap candidate platform \(exit 7\):/,
		)
		expect(err.message).toContain(
			'Failed with token [REDACTED] and artifacts [REDACTED] and Bearer [REDACTED]',
		)
		expect(inspect(err)).not.toContain('cf-deploy-secret-token-99999')
		expect(inspect(err)).not.toContain('cf-artifacts-secret-token-88888')
		expect(inspect(err)).not.toContain('header-secret-123456')
		expect(err.message).toContain('wrangler line 50')
		expect(err.message).toContain('wrangler line 12')
		expect(err.message.split('\n').length).toBeLessThanOrEqual(42)
	} finally {
		vi.unstubAllEnvs()
		await rm(directory, { recursive: true, force: true })
	}
})

test('a manual main Deploy can apply exactly the approved additive CI platform tag once', async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), 'candidate-migration-'))
	try {
		const input = {
			root,
			stack: candidateStack,
			tree: 'tree',
			commit: 'current',
			approvedPlatformTag: 'chat-rooms-v1',
		}
		vi.stubEnv('GITHUB_EVENT_NAME', 'workflow_run')
		vi.stubEnv('GITHUB_REF', 'refs/heads/main')
		vi.stubEnv('GITHUB_SHA', input.commit)
		await expect(prepareCandidateStack(input)).rejects.toThrow('manual Deploy')
		vi.stubEnv('GITHUB_EVENT_NAME', 'workflow_dispatch')
		await expect(
			prepareCandidateStack({ ...input, commit: 'old' }),
		).rejects.toThrow('manual Deploy')
		await expect(
			prepareCandidateStack({ ...input, stack: rehearsalStack }),
		).rejects.toThrow('manual Deploy')
		vi.stubEnv('GITHUB_REF', 'refs/heads/test')
		await expect(prepareCandidateStack(input)).rejects.toThrow('manual Deploy')
		vi.stubEnv('GITHUB_REF', 'refs/heads/main')
		vi.stubEnv('CLOUDFLARE_ENV', 'preview')
		vi.stubEnv('CI_CLOUDFLARE_ACCOUNT_ID', 'ci-account')
		vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'ci-account')
		vi.stubEnv('CLOUDFLARE_API_TOKEN', 'deploy-fixture')
		vi.stubEnv('CLOUDFLARE_PREVIEW_ARTIFACTS_API_TOKEN', 'artifacts-fixture')
		const config = path.join(root, 'candidate.json')
		await writeFile(
			config,
			JSON.stringify({
				migrations: [
					{ tag: 'earlier', new_classes: ['Earlier'] },
					{ tag: 'previous', new_sqlite_classes: ['Current'] },
					{ tag: input.approvedPlatformTag, new_sqlite_classes: ['ChatRoom'] },
				],
			}),
		)
		const deployments: Array<string> = []
		using _commands = stubCandidateCommands((args) => {
			if (args[0] === 'tools/ci/preview-resources.ts')
				return 'origin_deploy_mode=steady\norigin_entry=slim\njobs_d1_database_name=jobs\nrepo_session_blobs_bucket_name=repo'
			if (args[0] === 'tools/ci/jobs-worker-resources.ts')
				return 'jobs_wrangler_config=jobs.json'
			if (args[0] === 'deploy')
				deployments.push(args[args.indexOf('--name') + 1]!)
			return ''
		})
		using _bundles = vi
			.spyOn(releaseBundles, 'readReleaseBundles')
			.mockResolvedValue(
				{} as Awaited<ReturnType<typeof releaseBundles.readReleaseBundles>>,
			)
		using _staged = vi
			.spyOn(releaseBundles, 'stageReleaseConfig')
			.mockResolvedValue(config)
		let tag = 'earlier'
		using _api = vi
			.spyOn(cloudflare, 'cloudflareApiRequest')
			.mockImplementation(async ({ pathname }) => {
				if (pathname.startsWith('/workers/services/'))
					expect(pathname).toBe(
						'/workers/services/' + candidateStack + '-platform',
					)
				return {
					success: true,
					result: {
						subdomain: 'ci',
						default_environment: { script: { migration_tag: tag } },
						bindings: [
							{
								type: 'service',
								name: 'KODY_API',
								service: candidateStack,
								entrypoint: 'KodyApi',
							},
						],
					},
				} as Awaited<ReturnType<typeof cloudflare.cloudflareApiRequest>>
			})
		await expect(
			prepareCandidateStack({ ...input, approvedPlatformTag: 'wrong' }),
		).rejects.toThrow('match the candidate platform')
		await expect(prepareCandidateStack(input)).rejects.toThrow('single pending')
		tag = 'previous'
		await prepareCandidateStack({ ...input, approvedPlatformTag: '' })
		expect(deployments).toEqual([])
		await prepareCandidateStack(input)
		tag = input.approvedPlatformTag
		await prepareCandidateStack(input)
		expect(deployments).toEqual([candidateStack + '-platform'])
	} finally {
		vi.unstubAllEnvs()
		await rm(root, { recursive: true, force: true })
	}
})
