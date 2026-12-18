import { spawn, spawnSync } from 'node:child_process'
import { mkdir, mkdtempDisposable } from 'node:fs/promises'
import { availableParallelism, totalmem } from 'node:os'
import concurrently from 'concurrently'
import {
	recordValidateTreeProvenance,
	treeShaForWorktree,
} from './git-hook-provenance.ts'
import { isExecutedDirectly } from './node-runtime.ts'
import {
	formatValidatePlan,
	prepareValidateCommand,
	type ValidateLeg,
	validateConcurrency,
	validatePlan,
} from './validate-gate.ts'

export type ValidatePoolResult = {
	ok: boolean
	failed: Array<string>
}

export function failedValidateLegNames(events: unknown): Array<string> {
	if (!Array.isArray(events)) {
		throw new Error('validate pool failed without a close-event list')
	}
	const names: Array<string> = []
	for (const event of events) {
		if (!event || typeof event !== 'object') continue
		const exitCode = 'exitCode' in event ? event.exitCode : undefined
		const command = 'command' in event ? event.command : undefined
		const name =
			command && typeof command === 'object' && 'name' in command
				? command.name
				: undefined
		if (typeof name !== 'string') continue
		// A leg killed by a signal reports the signal name as its exit code.
		if (exitCode === 0) continue
		names.push(`${name} (exit ${String(exitCode)})`)
	}
	if (names.length === 0) {
		return ['validate-pool']
	}
	return names
}

export async function runValidatePool(input: {
	legs: ReadonlyArray<ValidateLeg>
	maxProcesses: number | undefined
}): Promise<ValidatePoolResult> {
	if (input.legs.length === 0) return { ok: true, failed: [] }
	const { result } = concurrently(
		input.legs.map((leg) => ({ command: leg.command, name: leg.name })),
		{
			maxProcesses: input.maxProcesses,
			prefix: 'name',
			padPrefix: true,
		},
	)
	try {
		// concurrently reports Ctrl+C as exit 0 and omits queued commands.
		// Only a complete run may certify the tree for pre-push.
		const completed = new Set(
			(await result)
				.filter((event) => !event.killed && event.exitCode === 0)
				.map((event) => event.command.name),
		)
		const failed = input.legs
			.filter(({ name }) => !completed.has(name))
			.map(({ name }) => `${name} (interrupted)`)
		return { ok: failed.length === 0, failed }
	} catch (events: unknown) {
		return { ok: false, failed: failedValidateLegNames(events) }
	}
}

export function runShellCommand(command: string): Promise<number> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, { shell: true, stdio: 'inherit' })
		child.once('error', reject)
		child.once('close', (code) => {
			resolve(code ?? 1)
		})
	})
}

export async function runValidate(
	options: {
		availableParallelism?: number
		totalMemoryBytes?: number
		log?: (line: string) => void
		runPool?: (input: {
			legs: ReadonlyArray<ValidateLeg>
			maxProcesses: number | undefined
		}) => Promise<ValidatePoolResult>
		runSerial?: (command: string) => Promise<number>
	} = {},
): Promise<number> {
	const cores = options.availableParallelism ?? availableParallelism()
	const totalMemoryBytes = options.totalMemoryBytes ?? totalmem()
	const slots = validateConcurrency({
		availableParallelism: cores,
		totalMemoryBytes,
	})
	const log =
		options.log ??
		((line: string) => {
			console.log(line)
		})
	log(
		formatValidatePlan({
			availableParallelism: cores,
			totalMemoryBytes,
			slots,
		}),
	)
	const git = (args: ReadonlyArray<string>) => {
		const result = spawnSync('git', [...args], { encoding: 'utf8' })
		return {
			status: result.status ?? 1,
			stdout: result.stdout ?? '',
			stderr: result.stderr ?? '',
		}
	}
	// Fingerprint before suites so a mid-run edit cannot be certified (#3745).
	const treeShaBefore = treeShaForWorktree(git)
	const runSerial = options.runSerial ?? runShellCommand
	const prepareStatus = await runSerial(prepareValidateCommand)
	if (prepareStatus !== 0) {
		log(`validate: ${prepareValidateCommand} failed`)
		return prepareStatus
	}
	await mkdir('.tmp', { recursive: true })
	await using bundles = await mkdtempDisposable('.tmp/validate-')
	const plan = validatePlan(slots, bundles.path)
	const runPool = options.runPool ?? runValidatePool
	const results = await Promise.all(plan.pools.map((pool) => runPool(pool)))
	const failed = results.flatMap((result) => result.failed)
	if (failed.length > 0) {
		log(`validate: failed legs: ${failed.join(', ')}`)
		return 1
	}
	const status = await runSerial(plan.startupTime)
	if (status !== 0) return status
	// Same tree already proven green: pre-push can skip knip + test:push (#3653).
	const treeSha = recordValidateTreeProvenance(git, undefined, treeShaBefore)
	if (treeSha) {
		log(
			`validate: recorded knip and test:push provenance for tree ${treeSha.slice(0, 12)}`,
		)
	} else if (treeShaBefore) {
		log(
			'validate: skipped knip/test:push provenance (worktree changed during validate, or untracked files present)',
		)
	}
	return 0
}

if (isExecutedDirectly(import.meta.url)) {
	const status = await runValidate()
	process.exit(status)
}
