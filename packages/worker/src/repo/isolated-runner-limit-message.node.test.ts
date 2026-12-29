import { expect, test } from 'vitest'
import {
	artifactBuildFailureMessage,
	externalPublishResourceLimitMessage,
	isolatedCheckRunnerLimitMessage,
	isolatedRebuildRunnerLimitMessage,
	isPublishComputeLimitMessage,
	isPublishUserComputeLimitFailure,
	isRepoCheckResourceLimitMessage,
	publishComputeLimitMessage,
	repoCheckStepResourceLimitAdvice,
	uploadedBuildPersistLimitMessage,
} from './isolated-runner-limit-message.ts'
import { authoringChecksResourceLimitMessage } from './isolated-check-phases.ts'

test('source limits do not suggest switching builders', () => {
	for (const step of [
		'clone',
		'lint',
		'source-walk',
		'package-checks',
	] as const)
		expect(repoCheckStepResourceLimitAdvice(step)).not.toContain(
			'--build local',
		)
})
test('clone advice distinguishes Git-only pack limits from source limits', () => {
	const message = repoCheckStepResourceLimitAdvice('clone')
	expect(message).toContain('.kodyignore')
	expect(message).toContain(
		'Git-only remotes transfer the pack before filtering',
	)
	expect(message).toContain('remove unnecessary files from the Git tip')
})

test('bundle and typecheck limits name the local and execution-context publish path', () => {
	for (const message of [
		repoCheckStepResourceLimitAdvice(null),
		repoCheckStepResourceLimitAdvice('bundle'),
		publishComputeLimitMessage('typecheck'),
		externalPublishResourceLimitMessage('rebuild'),
		authoringChecksResourceLimitMessage('bundle'),
	]) {
		expect(message).toContain(
			'npx -y @kodycodes/cli@latest package publish <package> --build local',
		)
		expect(message).toContain(
			'`kody package publish --build context --context <name>`',
		)
		expect(message).toContain('https://kody.codes/docs/execution-contexts')
		expect(message).toContain('https://kody.codes/docs/publish-large-packages')
	}
})

test('only bundling steps name npm dependencies in compute-limit hints', () => {
	const hints = {
		runtime: {
			fileCount: 1,
			bytes: 2048,
			largest: [{ path: 'src/index.ts', bytes: 2048 }],
		},
		npmDependencies: ['example-heavy-lib'],
		ignorable: [],
	}
	for (const step of ['credentials', 'lint', 'package-checks'] as const) {
		expect(publishComputeLimitMessage(step, hints)).not.toContain(
			'example-heavy-lib',
		)
	}
	expect(publishComputeLimitMessage('typecheck', hints)).toContain(
		'Runtime code reachable',
	)
	expect(publishComputeLimitMessage('typecheck', hints)).not.toContain(
		'example-heavy-lib',
	)
	expect(publishComputeLimitMessage('rebuild', hints)).toContain(
		'example-heavy-lib',
	)
})

test('an in-isolate memory error from an artifact build names the kody:@ cost and the fix', () => {
	const platform = 'Dynamic import exceeded memory limits'
	const check = artifactBuildFailureMessage(platform, 'check')
	const rebuild = artifactBuildFailureMessage(platform, 'rebuild')
	expect(check).toContain(platform)
	expect(check).toContain('kody:@')
	expect(check).toContain(
		'npx -y @kodycodes/cli@latest package publish <package> --build local',
	)
	expect(check).toMatch(/isolated check runner/)
	expect(rebuild).toMatch(/isolated rebuild runner/)
	expect(rebuild).not.toBe(check)
	expect(artifactBuildFailureMessage('Unexpected token', 'rebuild')).toBe(
		'Unexpected token',
	)
	expect(
		artifactBuildFailureMessage('Unexpected token', 'check'),
	).not.toContain('kody:@')
})

test('the uploaded-build limit message does not send a local builder back to build locally', () => {
	const message = uploadedBuildPersistLimitMessage({
		distinctBuilds: 2,
		batch: [
			{ path: 'src/small.ts (module)', bytes: 2_048 },
			{ path: 'src/large.ts (module)', bytes: 600_000 },
		],
	})
	expect(message).toContain('Your build was not rebuilt')
	expect(message).toContain('processed together in one batch')
	expect(message).not.toContain('hit the limit on its own')
	expect(message).toMatch(
		/`src\/large\.ts \(module\)` \(586 KiB\), `src\/small\.ts/,
	)
	expect(message).not.toContain('--build local')
	expect(message).not.toContain('--context')
})

test('the uploaded-build limit message identifies a single target that ran alone', () => {
	const message = uploadedBuildPersistLimitMessage({
		distinctBuilds: 1,
		batch: [{ path: 'src/large.ts (module)', bytes: 600_000 }],
	})
	expect(message).toContain('This target hit the limit on its own')
	expect(message).toContain('`src/large.ts (module)` (586 KiB)')
	expect(message).not.toContain('processed together')
})

test('snapshot limit advice explains how to shrink the tree without blaming checks or the build', () => {
	for (const offloadedBuild of [false, true]) {
		const message = publishComputeLimitMessage(
			'source-snapshot',
			null,
			offloadedBuild,
		)
		expect(message).toContain('saving the published source snapshot')
		expect(message).toContain('.kodyignore')
		expect(message).toContain('--build local')
		expect(message).toContain('execution context')
		expect(message).toContain('Kody still processes the published source files')
		expect(message).toContain('https://kody.codes/docs/publish-large-packages')
		expect(message).not.toMatch(/typecheck|bundle|dev check/i)
		const staging = publishComputeLimitMessage('staging', null, offloadedBuild)
		expect(staging).toContain('staging the package files')
		expect(staging).toContain('.kodyignore')
		expect(staging).not.toMatch(/typecheck|bundle|dev check/i)
	}
})

test('every publish phase that runs out of compute on the package is one user failure, and platform failures are not', () => {
	const persist = uploadedBuildPersistLimitMessage({
		batch: [{ path: 'app', bytes: 1024 }],
		distinctBuilds: 1,
	})
	for (const message of [
		publishComputeLimitMessage('staging'),
		publishComputeLimitMessage('package-checks'),
		publishComputeLimitMessage('bundle'),
		publishComputeLimitMessage('source-snapshot'),
		publishComputeLimitMessage('finalize'),
		externalPublishResourceLimitMessage('rebuild'),
		persist,
	]) {
		// What a RepoSession RPC hands back: a plain Error, class lost.
		expect(isPublishUserComputeLimitFailure(new Error(message))).toBe(true)
		expect(
			isPublishUserComputeLimitFailure(new Error(`Error: ${message}`)),
		).toBe(true)
		expect(
			isPublishUserComputeLimitFailure(
				new Error(`Error: Failed while storing the uploaded build: ${message}`),
			),
		).toBe(true)
		expect(
			isPublishUserComputeLimitFailure(
				new Error('Publish invocation failed', { cause: new Error(message) }),
			),
		).toBe(true)
	}
	for (const error of [
		new Error(
			"Durable Object's isolate exceeded its memory limit and was reset.",
		),
		// The clone refuses oversized repos first, so its reset is Kody's.
		new Error(publishComputeLimitMessage('clone')),
		new Error('KV PUT failed: 500 Internal Server Error'),
		new Error('Network connection lost.'),
		new Error(
			`Failed while rebuilding artifacts: Package source publish succeeded, but bundle artifact rebuild failed. Failed: { app }: ${persist}; { module }: KV PUT failed: 500.`,
		),
		// A rebuild wave that also failed in storage keeps that platform cause.
		new Error(
			`Package source publish succeeded, but bundle artifact rebuild failed. Failed: { app }: ${persist}; { module }: KV PUT failed: 500.`,
		),
		new Error(
			`Package source publish succeeded, but bundle artifact rebuild failed. Failed: { app }: ${artifactBuildFailureMessage('Worker exceeded its memory limit', 'rebuild')}.`,
		),
	]) {
		expect(isPublishUserComputeLimitFailure(error)).toBe(false)
	}
})

test('external publish resource-limit fallback names the last observed step when the exact step is unavailable', () => {
	const fallback = externalPublishResourceLimitMessage(
		null,
		false,
		'checking and recording the source commit',
	)
	expect(fallback).toContain(
		'packagePublishExternalPush hit the Durable Object isolate memory or CPU limit while cloning, checking, or rebuilding this package',
	)
	expect(fallback).toContain(
		'Last observed step before the limit: checking and recording the source commit (the exact failing step could not be confirmed).',
	)
	expect(fallback).toContain('Memory and CPU use vary between runs')
	expect(fallback).toContain('`kody dev check` runs the same checks')
	expect(isPublishUserComputeLimitFailure(new Error(fallback))).toBe(true)

	const exact = externalPublishResourceLimitMessage(
		'lint',
		false,
		'checking and recording the source commit',
	)
	expect(exact).toContain('during the lint check')
	expect(exact).not.toContain('Last observed step before the limit')
})

test('isolated runner limit messages distinguish memory vs CPU time, note missing numeric metrics, and suppress --build local advice when offloaded', () => {
	const memoryRebuild = isolatedRebuildRunnerLimitMessage('memory')
	expect(memoryRebuild).toContain('memory limit')
	expect(memoryRebuild).toContain(
		'without reporting peak memory usage or the numeric limit',
	)
	expect(isRepoCheckResourceLimitMessage(memoryRebuild)).toBe(true)

	const cpuRebuild = isolatedRebuildRunnerLimitMessage('cpu')
	expect(cpuRebuild).toContain('CPU time limit')
	expect(cpuRebuild).toContain(
		'without reporting CPU time used or the numeric limit',
	)
	expect(isRepoCheckResourceLimitMessage(cpuRebuild)).toBe(true)

	const cpuCheck = isolatedCheckRunnerLimitMessage(
		'The TypeScript typecheck',
		'cpu',
	)
	expect(cpuCheck).toContain('CPU time limit')
	expect(isRepoCheckResourceLimitMessage(cpuCheck)).toBe(true)

	const offloadedCheckLimit = authoringChecksResourceLimitMessage(
		'typecheck',
		null,
		true,
		'memory',
	)
	expect(offloadedCheckLimit).toContain('ran out of memory in the check runner')
	expect(offloadedCheckLimit).toContain(
		'without reporting peak memory usage or the numeric limit',
	)
	expect(offloadedCheckLimit).not.toContain('--build local')
	expect(isRepoCheckResourceLimitMessage(offloadedCheckLimit)).toBe(true)
})

test('uploadedBuildPersistLimitMessage distinguishes memory vs CPU time and remains classified as a user compute limit', () => {
	const base = {
		distinctBuilds: 1,
		batch: [{ path: 'kody/worker.ts (app)', bytes: 2_175_868 }],
	}
	const memoryMsg = uploadedBuildPersistLimitMessage({
		...base,
		kind: 'memory',
	})
	expect(memoryMsg).toContain(
		'Kody ran out of memory while storing this uploaded build',
	)
	expect(memoryMsg).toContain(
		'without reporting peak memory usage or the numeric limit',
	)
	expect(isPublishComputeLimitMessage(memoryMsg)).toBe(true)
	expect(isPublishUserComputeLimitFailure(new Error(memoryMsg))).toBe(true)

	const cpuMsg = uploadedBuildPersistLimitMessage({ ...base, kind: 'cpu' })
	expect(cpuMsg).toContain(
		'Kody ran out of CPU time while storing this uploaded build',
	)
	expect(cpuMsg).toContain(
		'without reporting CPU time used or the numeric limit',
	)
	expect(isPublishComputeLimitMessage(cpuMsg)).toBe(true)
	expect(isPublishUserComputeLimitFailure(new Error(cpuMsg))).toBe(true)

	const unknownMsg = uploadedBuildPersistLimitMessage(base)
	expect(unknownMsg).toContain(
		'Kody ran out of CPU time or memory while storing this uploaded build',
	)
	expect(unknownMsg).toContain(
		'without reporting resource usage or the numeric limit',
	)
	expect(isPublishComputeLimitMessage(unknownMsg)).toBe(true)
	expect(isPublishUserComputeLimitFailure(new Error(unknownMsg))).toBe(true)
})
