/**
 * Preview seed accounts for the execution context e2e matrix, one per runner.
 * Each account has its own free personal org, so parallel jobs never share a
 * plan limit such as concurrent workflows. Keep in sync with the matrix in
 * .github/workflows/execution-context-e2e.yml.
 */
export const executionContextE2eRunners = [
	'ubuntu-latest',
	'macos-latest',
	'windows-latest',
	'windows-11-arm',
] as const

export function executionContextE2eEmail(runner: string) {
	if (!(executionContextE2eRunners as ReadonlyArray<string>).includes(runner))
		throw new Error(
			`No execution context e2e account for runner ${JSON.stringify(runner)}. Use one of: ${executionContextE2eRunners.join(', ')}.`,
		)
	return `ec-e2e-${runner}@example.com`
}

/** Throwaway name for one job attempt: unique per run, attempt, and runner. */
export function executionContextE2eName(input: {
	runner: string
	runId: string
	runAttempt: string
}) {
	return `e2e-${input.runner}-${input.runId}-${input.runAttempt}`
		.toLowerCase()
		.replace(/[^a-z0-9-]/g, '-')
		.slice(0, 63)
}

/** Workflow package for one run attempt, under the runner account's scope. */
export function executionContextE2ePackageName(input: {
	username: string
	name: string
}) {
	return `@${input.username}/${input.name.slice(0, 50)}-wf`
}

/** Scope prefix of every attempt of one run, so a rerun can clear earlier attempts. */
export function executionContextE2eRunPackagePrefix(input: {
	username: string
	runner: string
	runId: string
}) {
	return `@${input.username}/${executionContextE2eName({ ...input, runAttempt: '' })}`
}
