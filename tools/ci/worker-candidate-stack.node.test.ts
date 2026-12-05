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
} from './worker-candidate-stack.ts'
import { releaseWorkerNames, releaseWorkers } from './worker-release-bundles.ts'

test('candidate Artifacts fails closed without a separate runtime token', () => {
	try {
		vi.stubEnv('CLOUDFLARE_RUNTIME_API_TOKEN', '')
		expect(() => candidateArtifactsToken('deploy')).toThrow()
		vi.stubEnv('CLOUDFLARE_RUNTIME_API_TOKEN', 'deploy')
		expect(() => candidateArtifactsToken('deploy')).toThrow()
		vi.stubEnv('CLOUDFLARE_RUNTIME_API_TOKEN', 'runtime')
		expect(candidateArtifactsToken('deploy')).toBe('runtime')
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
