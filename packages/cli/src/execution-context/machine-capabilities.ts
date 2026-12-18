import { BlockList, isIP } from 'node:net'
import { isAbsolute as isRooted } from 'node:path'
import {
	parseSandboxDeclaration,
	SandboxError,
	type SandboxDeclaration,
} from './command-sandbox.js'

/** One argument of an allowed shape: an exact word, or a pattern the whole argument must match. */
export type MachineArgRule = string | { pattern: string }

/**
 * A named command this machine offers: a fixed executable run without a shell.
 * A call must match one of the `args` shapes exactly.
 */
export type MachineCommandDefinition = {
	name: string
	description: string
	exec: Array<string>
	args: Array<Array<MachineArgRule>>
	cwd?: string
	background: boolean
	timeoutMs: number
	/**
	 * How the command runs for a run that is not the operator's own personal
	 * work (ADR 0108): absent is the default sandbox, an object widens it, and
	 * `false` runs it unsandboxed (logged and audited).
	 */
	sandbox?: SandboxDeclaration | false
}

/** A named set of local network destinations: IP literals or CIDR ranges, plus ports. */
export type MachineLanDefinition = {
	name: string
	description: string
	hosts: Array<string>
	ports: Array<number>
}

export type MachineCapabilitiesPolicy = {
	commands: Array<MachineCommandDefinition>
	lan: Array<MachineLanDefinition>
}

const emptyMachineCapabilities: MachineCapabilitiesPolicy = {
	commands: [],
	lan: [],
}

const namePattern = /^[a-z0-9][a-z0-9_-]{0,62}$/
const defaultTimeoutMs = 120_000
const maxTimeoutMs = 3_600_000
const maxArgLength = 4096
const maxPatternLength = 200
// Kody refuses a report past these, so a definition past them is refused here first.
const maxDefinitions = 100
const maxSummaryJsonLength = 4096
const disallowedControlChars = /[\r\n\0]/
const safeWindowsBatchArg = /^[A-Za-z0-9._/\\:=@+,-]+$/

function isUsableShape(shape: ReadonlyArray<MachineArgRule>) {
	return shape.every(
		(rule) => typeof rule !== 'string' || !disallowedControlChars.test(rule),
	)
}

function commandSummary(command: MachineCommandDefinition) {
	return {
		args: command.args.filter(isUsableShape),
		background: command.background,
		timeoutMs: command.timeoutMs,
	}
}

function lanSummary(entry: MachineLanDefinition) {
	return { hosts: entry.hosts, ports: entry.ports }
}

function withinSummaryLimit<Definition>(
	definition: Definition,
	summary: (definition: Definition) => Record<string, unknown>,
	what: string,
	fields: string,
) {
	if (JSON.stringify(summary(definition)).length > maxSummaryJsonLength) {
		invalid(
			`${what} has too much in ${fields}: together they can be at most ${maxSummaryJsonLength} characters as JSON.`,
		)
	}
	return definition
}

export class MachineCapabilityError extends Error {
	readonly code: 'machine_capability_invalid' | 'machine_command_args_refused'
	constructor(code: MachineCapabilityError['code'], message: string) {
		super(message)
		this.name = 'MachineCapabilityError'
		this.code = code
	}
}

function invalid(message: string): never {
	throw new MachineCapabilityError('machine_capability_invalid', message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseName(value: unknown, what: string) {
	if (typeof value !== 'string' || !namePattern.test(value)) {
		invalid(
			`${what} needs a "name" of lowercase letters, digits, "-" or "_", starting with a letter or digit (at most 63 characters).`,
		)
	}
	return value
}

function parseDescription(value: unknown, what: string) {
	if (value === undefined) return ''
	if (typeof value !== 'string' || value.length > 500) {
		invalid(`${what} "description" must be text of at most 500 characters.`)
	}
	return value
}

/** A pattern always has to match the whole argument, whatever anchors it has. */
function wholeArgument(pattern: string) {
	// Throws unless the pattern is valid on its own, so it cannot close the group below.
	new RegExp(pattern, 'u')
	return new RegExp(`^(?:${pattern})$`, 'u')
}

function parseArgRule(rule: unknown, what: string): MachineArgRule {
	if (typeof rule === 'string') {
		if (rule.length > maxArgLength) {
			invalid(`${what} has an argument word that is too long.`)
		}
		return rule
	}
	const pattern = isRecord(rule) ? rule.pattern : undefined
	if (
		!isRecord(rule) ||
		Object.keys(rule).length !== 1 ||
		typeof pattern !== 'string'
	) {
		invalid(
			`${what} "args" entries are lists of exact words or {"pattern": "..."}.`,
		)
	}
	if (pattern.length === 0 || pattern.length > maxPatternLength) {
		invalid(
			`${what} pattern ${JSON.stringify(pattern)} must be 1 to ${maxPatternLength} characters.`,
		)
	}
	try {
		wholeArgument(pattern)
	} catch {
		invalid(
			`${what} pattern ${JSON.stringify(pattern)} is not a valid regular expression.`,
		)
	}
	return { pattern }
}

export function parseMachineCommandDefinition(
	value: unknown,
): MachineCommandDefinition {
	if (!isRecord(value)) invalid('A command definition must be a JSON object.')
	const name = parseName(value.name, 'A command definition')
	const what = `Command "${name}"`
	const exec = value.exec
	if (
		!Array.isArray(exec) ||
		exec.length === 0 ||
		!exec.every(
			(part) =>
				typeof part === 'string' &&
				part.length > 0 &&
				part.length <= maxArgLength,
		)
	) {
		invalid(
			`${what} needs "exec": the executable and its fixed leading arguments, for example ["node", "/path/to/script.mjs"].`,
		)
	}
	const program = exec[0] as string
	if (/[\\/]/.test(program) && !isRooted(program)) {
		invalid(
			`${what} "exec" must start with a program name or an absolute path, not the relative path ${JSON.stringify(program)}.`,
		)
	}
	const args = value.args
	if (
		!Array.isArray(args) ||
		args.length === 0 ||
		!args.every((shape) => Array.isArray(shape))
	) {
		invalid(
			`${what} needs "args": a list of allowed argument shapes, for example [["ps"], ["logs", {"pattern": "^[a-z0-9-]+$"}]]. Use [[]] for a command that takes no arguments.`,
		)
	}
	const cwd = value.cwd
	if (cwd !== undefined && (typeof cwd !== 'string' || !isRooted(cwd))) {
		invalid(`${what} "cwd" must be an absolute path.`)
	}
	const background = value.background ?? false
	if (typeof background !== 'boolean') {
		invalid(`${what} "background" must be true or false.`)
	}
	const timeoutMs = value.timeoutMs ?? defaultTimeoutMs
	if (
		typeof timeoutMs !== 'number' ||
		!Number.isInteger(timeoutMs) ||
		timeoutMs < 1000 ||
		timeoutMs > maxTimeoutMs
	) {
		invalid(
			`${what} "timeoutMs" must be a whole number from 1000 to ${maxTimeoutMs}.`,
		)
	}
	const known = new Set([
		'name',
		'description',
		'exec',
		'args',
		'cwd',
		'background',
		'timeoutMs',
		'sandbox',
	])
	const unknown = Object.keys(value).filter((key) => !known.has(key))
	if (unknown.length > 0) {
		invalid(`${what} has unknown field(s): ${unknown.join(', ')}.`)
	}
	let sandbox: SandboxDeclaration | false | undefined
	try {
		sandbox = parseSandboxDeclaration(value.sandbox, what)
	} catch (error) {
		if (error instanceof SandboxError) invalid(error.message)
		throw error
	}
	return withinSummaryLimit(
		{
			name,
			description: parseDescription(value.description, what),
			exec: [...(exec as Array<string>)],
			args: (args as Array<Array<unknown>>).map((shape) =>
				shape.map((rule) => parseArgRule(rule, what)),
			),
			...(typeof cwd === 'string' ? { cwd } : {}),
			background,
			timeoutMs,
			...(sandbox !== undefined ? { sandbox } : {}),
		},
		commandSummary,
		what,
		'"args"',
	)
}

function isHostRule(host: unknown): host is string {
	if (typeof host !== 'string') return false
	const [address, prefix, ...rest] = host.split('/')
	const family = isIP(address ?? '')
	if (family === 0 || rest.length > 0) return false
	if (prefix === undefined) return true
	if (!/^\d{1,3}$/.test(prefix)) return false
	try {
		new BlockList().addSubnet(
			address as string,
			Number(prefix),
			family === 4 ? 'ipv4' : 'ipv6',
		)
		return true
	} catch {
		return false
	}
}

export function parseMachineLanDefinition(
	value: unknown,
): MachineLanDefinition {
	if (!isRecord(value)) {
		invalid('A local network definition must be a JSON object.')
	}
	const name = parseName(value.name, 'A local network definition')
	const what = `Local network "${name}"`
	const hosts = value.hosts
	if (!Array.isArray(hosts) || hosts.length === 0 || !hosts.every(isHostRule)) {
		invalid(
			`${what} needs "hosts": IP addresses or CIDR ranges, for example ["192.168.1.10", "10.0.0.0/24"]. Host names are not supported.`,
		)
	}
	const ports = value.ports
	if (
		!Array.isArray(ports) ||
		ports.length === 0 ||
		!ports.every((port) => Number.isInteger(port) && port >= 1 && port <= 65535)
	) {
		invalid(`${what} needs "ports": port numbers from 1 to 65535.`)
	}
	const known = new Set(['name', 'description', 'hosts', 'ports'])
	const unknown = Object.keys(value).filter((key) => !known.has(key))
	if (unknown.length > 0) {
		invalid(`${what} has unknown field(s): ${unknown.join(', ')}.`)
	}
	return withinSummaryLimit(
		{
			name,
			description: parseDescription(value.description, what),
			hosts: [...new Set(hosts as Array<string>)],
			ports: [...new Set(ports as Array<number>)].sort((a, b) => a - b),
		},
		lanSummary,
		what,
		'"hosts" and "ports"',
	)
}

/** Parses the `capabilities` entry of the local policy file. Absent means none. */
/** Whether the named local network entry covers this IP address and port. */
export function machineLanCovers(
	lan: ReadonlyArray<MachineLanDefinition>,
	input: { capability: string; host: string; port: number },
) {
	const entry = lan.find((candidate) => candidate.name === input.capability)
	if (!entry || !entry.ports.includes(input.port)) return false
	let address = input.host.replace(/^\[|\]$/g, '')
	const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)
	if (mapped?.[1]) address = mapped[1]
	const family = isIP(address)
	if (family === 0) return false
	const type = family === 4 ? 'ipv4' : 'ipv6'
	const list = new BlockList()
	for (const host of entry.hosts) {
		const [base = '', prefix] = host.split('/')
		const hostType = isIP(base) === 4 ? 'ipv4' : 'ipv6'
		if (prefix === undefined) list.addAddress(base, hostType)
		else list.addSubnet(base, Number(prefix), hostType)
	}
	return list.check(address, type)
}

export function parseMachineCapabilities(
	value: unknown,
): MachineCapabilitiesPolicy {
	if (value === undefined) return emptyMachineCapabilities
	if (!isRecord(value)) invalid('"capabilities" must be a JSON object.')
	const list = (key: 'commands' | 'lan') => {
		const entries = value[key] ?? []
		if (!Array.isArray(entries)) {
			invalid(`"capabilities.${key}" must be a list.`)
		}
		return entries as Array<unknown>
	}
	const commands = list('commands').map(parseMachineCommandDefinition)
	const lan = list('lan').map(parseMachineLanDefinition)
	if (commands.length + lan.length > maxDefinitions) {
		invalid(
			`A machine can define at most ${maxDefinitions} named commands and local network destinations.`,
		)
	}
	for (const [kind, names] of [
		['command', commands.map((entry) => entry.name)],
		['local network', lan.map((entry) => entry.name)],
	] as const) {
		const duplicate = names.find((name, index) => names.indexOf(name) !== index)
		if (duplicate) invalid(`More than one ${kind} is named "${duplicate}".`)
	}
	return { commands, lan }
}

function describeShape(shape: ReadonlyArray<MachineArgRule>) {
	return shape.length === 0
		? '(no arguments)'
		: shape
				.map((rule) => (typeof rule === 'string' ? rule : `<${rule.pattern}>`))
				.join(' ')
}

/** The allowed argument shapes as text, without the executable or any path. */
export function describeMachineCommandArgs(
	definition: Pick<MachineCommandDefinition, 'args'>,
) {
	return definition.args.map(describeShape)
}

function matchesShape(
	shape: ReadonlyArray<MachineArgRule>,
	args: ReadonlyArray<string>,
) {
	return (
		shape.length === args.length &&
		shape.every((rule, index) => {
			const arg = args[index] as string
			return typeof rule === 'string'
				? rule === arg
				: wholeArgument(rule.pattern).test(arg)
		})
	)
}

/**
 * Whether every pattern-matched caller argument consists only of safe batch
 * characters (exact word rules fixed in the definition are always allowed).
 */
export function machineCommandArgsSafeForWindowsBatch(
	definition: MachineCommandDefinition,
	args: ReadonlyArray<string>,
) {
	return definition.args.some(
		(shape) =>
			matchesShape(shape, args) &&
			shape.every(
				(rule, index) =>
					typeof rule === 'string' ||
					safeWindowsBatchArg.test(args[index] as string),
			),
	)
}

/**
 * The `execFile` call for one use of a named command, or a refusal that lists
 * the allowed shapes. Nothing here starts a process.
 */
export function resolveMachineCommand(
	definition: MachineCommandDefinition,
	args: unknown,
) {
	if (definition.exec.some((part) => disallowedControlChars.test(part))) {
		throw new MachineCapabilityError(
			'machine_capability_invalid',
			`Command "${definition.name}" executable and fixed arguments cannot contain CR, LF or NUL characters.`,
		)
	}
	if (
		!Array.isArray(args) ||
		!args.every((arg) => typeof arg === 'string' && arg.length <= maxArgLength)
	) {
		throw new MachineCapabilityError(
			'machine_command_args_refused',
			`Command "${definition.name}" takes a list of text arguments.`,
		)
	}
	if (args.some((arg) => disallowedControlChars.test(arg))) {
		throw new MachineCapabilityError(
			'machine_command_args_refused',
			`Command "${definition.name}" does not allow CR, LF or NUL characters in arguments.`,
		)
	}
	if (!definition.args.some((shape) => matchesShape(shape, args))) {
		throw new MachineCapabilityError(
			'machine_command_args_refused',
			`Command "${definition.name}" does not allow these arguments. Allowed: ${describeMachineCommandArgs(definition).join(' | ')}. The machine's owner changes this with \`kody context capability add command <file>\`.`,
		)
	}
	const [file, ...fixed] = definition.exec
	return {
		file: file as string,
		args: [...fixed, ...(args as Array<string>)],
		...(definition.cwd ? { cwd: definition.cwd } : {}),
		background: definition.background,
		timeoutMs: definition.timeoutMs,
	}
}

/** What this machine tells Kody about one definition. Executable paths and cwd stay here. */
export type AdvertisedMachineCapability = {
	kind: 'command' | 'lan' | 'fs'
	name: string
	description: string
	summary: Record<string, unknown>
}

export function advertisedMachineCapabilities(
	policy: MachineCapabilitiesPolicy | undefined,
	/** The machine's allowed host folders, each with its name. */
	folders: ReadonlyArray<{ name: string; path: string; mode: string }> = [],
): Array<AdvertisedMachineCapability> {
	return [
		...folders.map((folder) => ({
			kind: 'fs' as const,
			name: folder.name,
			description: '',
			summary: { path: folder.path, mode: folder.mode },
		})),
		...(policy?.commands ?? []).map((command) => ({
			kind: 'command' as const,
			name: command.name,
			description: command.description,
			summary: commandSummary(command),
		})),
		...(policy?.lan ?? []).map((entry) => ({
			kind: 'lan' as const,
			name: entry.name,
			description: entry.description,
			summary: lanSummary(entry),
		})),
	]
}
