/**
 * Local `npm run validate` check list and how many legs may run at once.
 *
 * GitHub Actions runs the same checks as separate jobs, each on its own
 * runner. This module is the local gate. Suite legs are sized like those
 * jobs (node unit uses 3 workers when `CI=1`). Starting every suite and
 * every worker dry-run together fills a 4-core machine and exhausts a 16GB
 * VM (#3147). An 8-core 31GB VM fails the same way (#4987). Larger machines
 * can run everything together except the two Vite builds.
 */

type ValidateLegWeight = 'suite' | 'build' | 'check' | 'vite'

export type ValidateLeg = {
	name: string
	command: string
	weight: ValidateLegWeight
}

/**
 * One suite leg saturates a machine this small. CI node unit uses 3 workers.
 * An 8-core 31GB VM still starved the e2e webServer with two suite legs at
 * once (#4987).
 */
const saturatedSuiteParallelism = 8

/**
 * RAM below this cannot hold several suite legs plus worker dry-runs.
 * Cloud Agent VMs with 16GB (#3147) and 31GB (#4987) both failed.
 */
const saturatedSuiteMemoryBytes = 48 * 1024 * 1024 * 1024

/**
 * Runs before the pools: the cli leg's tests launch Chromium too, and
 * would race the e2e leg's first-run browser download on a fresh machine.
 */
export const prepareValidateCommand = 'npm run test:e2e:ensure'

const parallelValidateLegs = [
	{ name: 'format', command: 'npm run format:check', weight: 'check' },
	{ name: 'lint', command: 'npm run lint', weight: 'check' },
	{ name: 'typecheck', command: 'npm run typecheck', weight: 'suite' },
	{
		name: 'worker-types',
		command: 'npm run generate-types:check',
		weight: 'check',
	},
	{
		name: 'start-routes',
		command: 'npm run routes:generate:check',
		weight: 'check',
	},
	{
		name: 'test-node',
		command: 'node tools/ci/validation-suite.ts node',
		weight: 'suite',
	},
	{
		name: 'test-workers',
		command: 'KODY_VALIDATE_LOAD=1 node tools/ci/validation-suite.ts workers',
		weight: 'suite',
	},
	// Locally the desktop smoke runs after e2e so it reuses the
	// browser e2e installs and catches fixture drift locally.
	{
		name: 'e2e',
		command:
			'node tools/ci/validation-suite.ts e2e && npm run test:execution-ui --workspace @kodycodes/desktop',
		weight: 'suite',
	},
	{ name: 'mcp', command: 'CI=1 npm run test:mcp', weight: 'vite' },
	{ name: 'backup-build', command: 'npm run backup:build', weight: 'build' },
	{ name: 'status-build', command: 'npm run status:build', weight: 'build' },
	{
		name: 'nx-cache-build',
		command: 'npm run nx-cache:build',
		weight: 'build',
	},
	{ name: 'jobs-build', command: 'npm run jobs:build', weight: 'build' },
	{
		name: 'highlight-build',
		command: 'npm run highlight:build',
		weight: 'build',
	},
	{
		name: 'push-queue-build',
		command: 'npm run push-queue:build',
		weight: 'build',
	},
	{ name: 'api-build', command: 'npm run api:build', weight: 'build' },
	{
		name: 'api-docs-build',
		command: 'npm run api-docs:build',
		weight: 'build',
	},
	{
		name: 'runtime-build',
		command: 'npm run runtime:build',
		weight: 'build',
	},
	{
		name: 'platform-build',
		command: 'npm run platform:build',
		weight: 'build',
	},
	{
		name: 'startup',
		command: 'npm run worker-startup-bundles:check',
		weight: 'vite',
	},
	{
		name: 'primitives',
		command: 'npm run primitives:check',
		weight: 'check',
	},
	{
		name: 'feature-map',
		command: 'npm run feature-map:check',
		weight: 'check',
	},
	{
		name: 'migrations',
		command: 'npm run migrations:check',
		weight: 'check',
	},
	{
		name: 'deploy-guardrails',
		command: 'npm run deploy-guardrails:check',
		weight: 'check',
	},
	{ name: 'workflows', command: 'npm run workflows:check', weight: 'check' },
	{
		name: 'origin-production-exports',
		command: 'npm run origin-production-exports:check',
		weight: 'check',
	},
	{
		name: 'cross-script-rpc',
		command: 'npm run cross-script-rpc:check',
		weight: 'check',
	},
	{
		name: 'queue-consumers',
		command: 'npm run queue-consumers:check',
		weight: 'check',
	},
	{
		name: 'docs',
		command: 'npm run docs:check',
		weight: 'check',
	},
	{
		name: 'deps',
		command: 'npm run deps:check',
		weight: 'check',
	},
	{
		name: 'soft-delete-filter',
		command: 'npm run soft-delete-read-filter:check',
		weight: 'check',
	},
	{
		name: 'raw-role-comparison',
		command: 'npm run raw-role-comparison:check',
		weight: 'check',
	},
	{
		name: 'error-agent-prompt',
		command: 'npm run error-agent-prompt:check',
		weight: 'check',
	},
	{
		name: 'slop-ratchet',
		command: 'npm run slop-ratchet:check',
		weight: 'check',
	},
	{ name: 'knip', command: 'npm run knip', weight: 'build' },
	{
		name: 'cli',
		// Node otherwise starts one process per spare core. Several CLI files
		// also boot workerd, competing with the other local validation pools.
		command:
			'KODY_VALIDATE_LOAD=1 npm run cli:validate && npm run desktop:validate',
		weight: 'build',
	},
	{
		name: 'state-machines',
		command: 'npm run state-machines:check',
		weight: 'check',
	},
	{ name: 'audit', command: 'npm run audit:prod', weight: 'check' },
] as const satisfies ReadonlyArray<ValidateLeg>

const legNames = new Set<string>()
for (const leg of parallelValidateLegs) {
	if (legNames.has(leg.name)) {
		throw new Error(`Duplicate validate leg: ${leg.name}`)
	}
	legNames.add(leg.name)
	if (leg.command.trim() === '') {
		throw new Error(`Empty validate command: ${leg.name}`)
	}
}

export type ValidateSlots = {
	/** `undefined` starts every leg in that weight together. */
	suite: number | undefined
	build: number | undefined
	check: number | undefined
}

export function validateConcurrency(input: {
	availableParallelism: number
	totalMemoryBytes: number
}): ValidateSlots {
	const smallMachine =
		input.availableParallelism <= saturatedSuiteParallelism ||
		input.totalMemoryBytes < saturatedSuiteMemoryBytes
	if (smallMachine) {
		return {
			suite: 1,
			build: 1,
			check: Math.max(1, input.availableParallelism),
		}
	}
	return {
		suite: Math.max(1, Math.min(2, Math.floor(input.availableParallelism / 8))),
		build: Math.max(1, Math.min(4, Math.floor(input.availableParallelism / 4))),
		check: Math.max(1, Math.floor(input.availableParallelism / 2)),
	}
}

export function validatePlan(slots: ValidateSlots, bundleDirectory: string) {
	// Vite locks builds by project, even with different output directories.
	// Share the existing single suite slot on smaller machines.
	const groups: Record<ValidateLegWeight, Array<ValidateLeg>> = {
		suite: [],
		build: [],
		check: [],
		vite: [],
	}
	for (const leg of parallelValidateLegs) {
		const group =
			leg.weight === 'vite' && slots.suite === 1 ? 'suite' : leg.weight
		const command =
			leg.name === 'startup'
				? `${leg.command} -- --keep-outdir ${bundleDirectory}`
				: leg.command
		groups[group].push({ ...leg, command })
	}
	return {
		pools: [
			{ legs: groups.suite, maxProcesses: slots.suite },
			{ legs: groups.build, maxProcesses: slots.build },
			{ legs: groups.check, maxProcesses: slots.check },
			{ legs: groups.vite, maxProcesses: 1 },
		].filter(({ legs }) => legs.length > 0),
		startupTime: `npm run worker-startup-time:check -- --origin-build-dir ${bundleDirectory}/origin`,
	}
}

export function formatValidatePlan(input: {
	availableParallelism: number
	totalMemoryBytes: number
	slots: ValidateSlots
}) {
	const memoryMb = Math.round(input.totalMemoryBytes / (1024 * 1024))
	const slot = (value: number | undefined) =>
		value === undefined ? 'unbounded' : String(value)
	const vite = input.slots.suite === 1 ? 'shared with suites' : '1'
	return `validate: ${input.availableParallelism} cores, ${memoryMb}MB RAM; suite slots ${slot(input.slots.suite)}, build slots ${slot(input.slots.build)}, check slots ${slot(input.slots.check)}, Vite builds ${vite}`
}
