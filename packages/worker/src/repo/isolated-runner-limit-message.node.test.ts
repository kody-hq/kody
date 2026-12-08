import { expect, test } from 'vitest'
import {
	artifactBuildFailureMessage,
	externalPublishResourceLimitMessage,
	isPublishUserComputeLimitFailure,
	publishComputeLimitMessage,
	repoCheckStepResourceLimitAdvice,
	uploadedBuildPersistLimitMessage,
} from './isolated-runner-limit-message.ts'
import {
	authoringChecksResourceLimitMessage,
	createIsolatedCheckPhaseRunner,
} from './isolated-check-phases.ts'

test('every compute-limit message names the local and execution-context publish path', () => {
	for (const message of [
		repoCheckStepResourceLimitAdvice(null),
		repoCheckStepResourceLimitAdvice('lint'),
		repoCheckStepResourceLimitAdvice('bundle'),
		publishComputeLimitMessage('typecheck'),
		externalPublishResourceLimitMessage('rebuild'),
		authoringChecksResourceLimitMessage('bundle'),
	]) {
		expect(message).toContain(
			'npx -y @kodycodes/cli@latest package publish <package> --build local',
		)
		expect(message).toContain('`--context <name>`')
		expect(message).toContain('https://kody.codes/docs/execution-contexts')
		expect(message).toContain('https://kody.codes/docs/publish-large-packages')
	}
})

test('credential limit advice keeps app assets and does not suggest offloading the build', () => {
	const message = authoringChecksResourceLimitMessage('credentials')
	expect(message).toContain(
		'Keep the declared app assets in the published tree',
	)
	expect(message).toContain('remove unused bundled code and dependencies')
	expect(message).not.toContain('.kodyignore')
	expect(message).not.toContain('--build local')
})

test('a credential scan reset on one module recommends splitting the server bundle, not ignoring assets', async () => {
	const env = {
		REPO_SESSION: {
			idFromName: (name: string) => name,
			get: () => ({
				runIsolatedCheckPhase: async () => {
					throw new Error(
						'Durable Object exceeded its CPU time limit and was reset.',
					)
				},
			}),
		},
		BUNDLE_ARTIFACTS_KV: {},
	} as unknown as Env
	const result = await createIsolatedCheckPhaseRunner(env)!.run({
		phase: 'credentials-chunk',
		stagingKey: 'staged',
		userId: 'user-123',
		chunk: {
			view: 'stamp',
			modulePaths: ['app.js'],
			serverPaths: ['app.js'],
			visit: [{ path: 'app.js', astNodes: 70_000, constants: [] }],
			fetchBodies: false,
		},
	})

	expect(result.ok).toBe(false)
	expect(result.message).toContain(
		'The credential stamp scan of the executable module "app.js" exceeded the isolated check runner\'s memory or CPU limits even on its own.',
	)
	expect(result.message).toContain(
		'Split the server bundle into smaller modules (for example, enable code splitting for SSR chunks).',
	)
	expect(result.message).toContain('Keep the declared app assets')
	expect(result.message).not.toContain('.kodyignore')
	expect(result.message).not.toContain('--build local')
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
