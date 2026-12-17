import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import {
	parseSandboxDeclaration,
	sandboxLaunch,
	type SandboxDeclaration,
} from './command-sandbox.js'
import { readLocalPolicy } from './fs-access.js'

const sandboxUsage =
	'Usage: kody context sandbox exec [--name <command> | --file <sandbox.json>] -- <program> [args...]'

/**
 * `kody context sandbox exec`: runs one program in the same OS sandbox a
 * host command gets (ADR 0108), in the current folder. For an operator's
 * script that keeps a trusted host step (git push, publish) and sandboxes
 * only the untrusted step (install, build). The script's own named command
 * sets `"sandbox": false`, because macOS cannot nest sandboxes.
 */
export async function runSandboxCommand(
	input: {
		values: { name?: string; file?: string }
		/** Writes a line to stderr. */
		warn?: (line: string) => void
	},
	[action, program, ...args]: Array<string>,
): Promise<number> {
	const warn =
		input.warn ?? ((line: string) => process.stderr.write(`${line}\n`))
	if (action !== 'exec' || !program) throw new Error(sandboxUsage)
	if (input.values.name && input.values.file) {
		throw new Error(`Pass --name or --file, not both. ${sandboxUsage}`)
	}
	let declaration: SandboxDeclaration = {}
	if (input.values.file) {
		let parsed: unknown
		try {
			parsed = JSON.parse(readFileSync(input.values.file, 'utf8'))
		} catch (error) {
			throw new Error(
				`Could not read ${input.values.file} as JSON: ${error instanceof Error ? error.message : String(error)}`,
			)
		}
		const result = parseSandboxDeclaration(parsed, input.values.file)
		if (result === false || result === undefined) {
			throw new Error(
				`${input.values.file} must hold a sandbox object like {"write": ["/path"], "network": ["registry.npmjs.org"]}.`,
			)
		}
		declaration = result
	} else if (input.values.name) {
		const command = (await readLocalPolicy()).capabilities?.commands.find(
			(entry) => entry.name === input.values.name,
		)
		if (!command) {
			throw new Error(
				`This machine defines no command named "${input.values.name}" (kody context capability list).`,
			)
		}
		if (command.sandbox === false) {
			throw new Error(
				`Command "${input.values.name}" sets "sandbox": false, so it has no sandbox to borrow. Use --file with a sandbox object.`,
			)
		}
		declaration = command.sandbox ?? {}
	}
	const cwd = process.cwd()
	if (process.env.KODY_SANDBOX && (await insideSeatbelt())) {
		// macOS refuses to apply a sandbox inside one (sandbox_apply: Operation
		// not permitted), so run under the sandbox already in force.
		warn(
			`[kody sandbox] Already inside a Kody sandbox (${process.env.KODY_SANDBOX}); running ${program} under it, without this command's sandbox.`,
		)
		return await runChild(program, args, { cwd, env: process.env })
	}
	const launch = await sandboxLaunch({
		declaration,
		file: program,
		argv: args,
		cwd,
		baseEnv: process.env,
		what: 'kody context sandbox exec',
	})
	try {
		return await runChild(launch.file, launch.argv, {
			cwd: launch.cwd,
			env: launch.env,
		})
	} finally {
		const { refusedHosts } = await launch.dispose()
		if (refusedHosts.length > 0) {
			warn(
				`[kody sandbox] refused network access to ${refusedHosts.join(', ')}. Allow hosts in "network".`,
			)
		}
	}
}

/** macOS: a sandboxed process cannot apply another sandbox; probe for that. */
async function insideSeatbelt() {
	if (process.platform !== 'darwin') return false
	return await new Promise<boolean>((resolve) => {
		const probe = spawn(
			'/usr/bin/sandbox-exec',
			['-p', '(version 1)(allow default)', '/usr/bin/true'],
			{ stdio: 'ignore' },
		)
		probe.once('error', () => resolve(false))
		probe.once('close', (code) => resolve(code === 71))
	})
}

async function runChild(
	file: string,
	args: Array<string>,
	options: { cwd: string; env: NodeJS.ProcessEnv },
) {
	const child = spawn(file, args, { ...options, stdio: 'inherit' })
	const forward = (signal: NodeJS.Signals) => () => child.kill(signal)
	const onInt = forward('SIGINT')
	const onTerm = forward('SIGTERM')
	process.on('SIGINT', onInt)
	process.on('SIGTERM', onTerm)
	try {
		return await new Promise<number>((resolve, reject) => {
			child.once('error', reject)
			child.once('close', (code, signal) =>
				resolve(code ?? (signal ? 128 + signalNumber(signal) : 1)),
			)
		})
	} finally {
		process.off('SIGINT', onInt)
		process.off('SIGTERM', onTerm)
	}
}

function signalNumber(signal: NodeJS.Signals) {
	return signal === 'SIGINT' ? 2 : signal === 'SIGKILL' ? 9 : 15
}
