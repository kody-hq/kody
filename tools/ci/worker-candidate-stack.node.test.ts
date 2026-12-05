import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, test, vi } from 'vitest'
import { planPreviewOriginQueues } from './preview-queue-plan.ts'
import {
	assertPreviewResourceName,
	isPreviewProvisioningName,
} from './preview-resources.ts'
import {
	assertCandidateBindings,
	candidateAccount,
	candidateArtifactsToken,
	candidateStack,
	candidateWorkerName,
	rehearsalProbeStack,
	rehearsalStack,
	runCandidateCommand,
} from './worker-candidate-stack.ts'
import { releaseWorkerNames, releaseWorkers } from './worker-release-bundles.ts'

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
