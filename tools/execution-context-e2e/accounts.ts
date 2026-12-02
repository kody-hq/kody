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

/**
 * Throwaway name for one job attempt: unique per run, attempt, and runner,
 * ending in the start time (base 36 seconds) so a later run can tell when a
 * leftover package is old enough to delete.
 */
export function executionContextE2eName(input: {
	runner: string
	runId: string
	runAttempt: string
	startedAt: number
}) {
	const started = Math.floor(input.startedAt / 1000).toString(36)
	return `e2e-${input.runner}-${input.runId}-${input.runAttempt}-${started}`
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

/** Longer than any e2e job (timeout-minutes in execution-context-e2e.yml). */
export const executionContextE2eStalePackageAgeMs = 2 * 60 * 60 * 1000

/**
 * Whether cleanup should delete a package from this runner account: any
 * attempt of this run, or another run's package older than any job could be
 * (a cancelled run never reaches its own cleanup). A concurrent run's package
 * is too new, so it stays.
 */
export function isStaleExecutionContextE2ePackage(input: {
	packageName: string
	username: string
	runner: string
	runId: string
	now: number
}) {
	const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
	const match = new RegExp(
		`^@${escape(input.username)}/e2e-${escape(input.runner)}-(\\d+)-\\d+-([0-9a-z]+)-wf$`,
	).exec(input.packageName)
	if (!match) return false
	if (match[1] === input.runId) return true
	const startedAt = Number.parseInt(match[2] ?? '', 36) * 1000
	return input.now - startedAt > executionContextE2eStalePackageAgeMs
}
