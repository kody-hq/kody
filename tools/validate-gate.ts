/**
 * Local `pnpm run validate` check list and how many legs may run at once.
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
export const prepareValidateCommand = 'pnpm run test:e2e:ensure'

const parallelValidateLegs = [
	{ name: 'format', command: 'pnpm run format:check', weight: 'check' },
	{ name: 'lint', command: 'pnpm run lint', weight: 'check' },
	{ name: 'typecheck', command: 'pnpm run typecheck', weight: 'suite' },
	{
		name: 'worker-types',
		command: 'pnpm run generate-types:check',
		weight: 'check',
	},
	{
		name: 'start-routes',
		command: 'pnpm run routes:generate:check',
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
			'node tools/ci/validation-suite.ts e2e && pnpm --filter @kodycodes/desktop run test:execution-ui',
		weight: 'suite',
	},
	{ name: 'mcp', command: 'CI=1 pnpm run test:mcp', weight: 'vite' },
	{ name: 'backup-build', command: 'pnpm run backup:build', weight: 'build' },
	{ name: 'status-build', command: 'pnpm run status:build', weight: 'build' },
	{
		name: 'nx-cache-build',
		command: 'pnpm run nx-cache:build',
		weight: 'build',
	},
	{ name: 'jobs-build', command: 'pnpm run jobs:build', weight: 'build' },
	{
		name: 'highlight-build',
		command: 'pnpm run highlight:build',
		weight: 'build',
	},
	{
		name: 'push-queue-build',
		command: 'pnpm run push-queue:build',
		weight: 'build',
	},
	{ name: 'api-build', command: 'pnpm run api:build', weight: 'build' },
	{
		name: 'api-docs-build',
		command: 'pnpm run api-docs:build',
		weight: 'build',
	},
	{
		name: 'runtime-build',
		command: 'pnpm run runtime:build',
		weight: 'build',
	},
	{
		name: 'platform-build',
		command: 'pnpm run platform:build',
		weight: 'build',
	},
	{
		name: 'startup',
		command: 'pnpm run worker-startup-bundles:check',
		weight: 'vite',
	},
	{
		name: 'primitives',
		command: 'pnpm run primitives:check',
		weight: 'check',
	},
	{
		name: 'feature-map',
		command: 'pnpm run feature-map:check',
		weight: 'check',
	},
	{
		name: 'migrations',
		command: 'pnpm run migrations:check',
		weight: 'check',
	},
	{
		name: 'deploy-guardrails',
		command: 'pnpm run deploy-guardrails:check',
		weight: 'check',
	},
	{ name: 'workflows', command: 'pnpm run workflows:check', weight: 'check' },
	{
		name: 'origin-production-exports',
		command: 'pnpm run origin-production-exports:check',
		weight: 'check',
	},
	{
		name: 'cross-script-rpc',
		command: 'pnpm run cross-script-rpc:check',
		weight: 'check',
	},
	{
		name: 'queue-consumers',
		command: 'pnpm run queue-consumers:check',
		weight: 'check',
	},
	{
		name: 'docs',
		command: 'pnpm run docs:check',
		weight: 'check',
	},
	{
		name: 'deps',
		command: 'pnpm run deps:check',
		weight: 'check',
	},
	{
		name: 'soft-delete-filter',
		command: 'pnpm run soft-delete-read-filter:check',
		weight: 'check',
	},
	{
		name: 'raw-role-comparison',
		command: 'pnpm run raw-role-comparison:check',
		weight: 'check',
	},
	{
		name: 'error-agent-prompt',
		command: 'pnpm run error-agent-prompt:check',
		weight: 'check',
	},
	{
		name: 'slop-ratchet',
		command: 'pnpm run slop-ratchet:check',
		weight: 'check',
	},
	{ name: 'knip', command: 'pnpm run knip', weight: 'build' },
	{
		name: 'cli',
		// Node otherwise starts one process per spare core. Several CLI files
		// also boot workerd, competing with the other local validation pools.
		command:
			'KODY_VALIDATE_LOAD=1 pnpm run cli:validate && pnpm run desktop:validate',
		weight: 'build',
	},
	{
		name: 'state-machines',
		command: 'pnpm run state-machines:check',
		weight: 'check',
	},
	{ name: 'audit', command: 'pnpm run audit:prod', weight: 'check' },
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
		startupTime: `pnpm run worker-startup-time:check --origin-build-dir ${bundleDirectory}/origin`,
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
