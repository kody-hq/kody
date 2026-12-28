import { expect, test } from 'vitest'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { createIsolatedCheckPhaseRunner } from './isolated-check-phases.ts'

test('a generic Worker memory limit during an isolated typecheck is a failed check', async () => {
	const { kv } = createMemoryKvNamespace()
	const env = {
		BUNDLE_ARTIFACTS_KV: kv,
		REPO_SESSION: {
			idFromName: (name: string) => ({ name }),
			get: () => ({
				async runIsolatedCheckPhase() {
					throw new Error('Worker has exceeded memory limit.')
				},
			}),
		},
	} as unknown as Env
	const runner = createIsolatedCheckPhaseRunner(env)!
	const userId = 'user-123'
	const stagingKey = await runner.stage({
		userId,
		sourceFiles: { 'src/index.ts': 'export default async function main() {}' },
	})

	await expect(
		runner.run({
			phase: 'typecheck',
			userId,
			stagingKey,
			typecheckTargets: [
				{ path: 'src/index.ts', kind: 'callable', emittedEventTopics: [] },
			],
		}),
	).resolves.toMatchObject({
		ok: false,
		message: expect.stringContaining(
			"The TypeScript typecheck exceeded the isolated check runner's memory limit even on its own (Cloudflare resets the isolate without reporting peak memory usage or the numeric limit).",
		),
	})
})

test('a Durable Object CPU time reset during an isolated typecheck names CPU time and missing metrics', async () => {
	const { kv } = createMemoryKvNamespace()
	const env = {
		BUNDLE_ARTIFACTS_KV: kv,
		REPO_SESSION: {
			idFromName: (name: string) => ({ name }),
			get: () => ({
				async runIsolatedCheckPhase() {
					throw new Error(
						'Durable Object exceeded its CPU time limit and was reset.',
					)
				},
			}),
		},
	} as unknown as Env
	const runner = createIsolatedCheckPhaseRunner(env)!
	const userId = 'user-123'
	const stagingKey = await runner.stage({
		userId,
		sourceFiles: { 'src/index.ts': 'export default async function main() {}' },
	})

	await expect(
		runner.run({
			phase: 'typecheck',
			userId,
			stagingKey,
			typecheckTargets: [
				{ path: 'src/index.ts', kind: 'callable', emittedEventTopics: [] },
			],
		}),
	).resolves.toMatchObject({
		ok: false,
		message: expect.stringContaining(
			"The TypeScript typecheck exceeded the isolated check runner's CPU time limit even on its own (Cloudflare resets the isolate without reporting CPU time used or the numeric limit).",
		),
	})
})
