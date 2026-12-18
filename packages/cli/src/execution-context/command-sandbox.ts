import {
	accessSync,
	constants,
	existsSync,
	statSync,
	realpathSync,
} from 'node:fs'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import {
	basename,
	delimiter,
	dirname,
	isAbsolute,
	join,
	normalize,
	resolve,
} from 'node:path'
import { which } from '../which.js'
import { credentialDenylist, isWithin } from './fs-access.js'
import {
	startSandboxProxy,
	type SandboxProxy,
	type SandboxProxyRule,
} from './sandbox-proxy.js'

/**
 * OS sandbox for host commands (ADR 0108). A run that is not the operator's
 * own personal work runs its commands under Seatbelt (`sandbox-exec`) on
 * macOS or bubblewrap (`bwrap`) on Linux: writes only to the command's own
 * folders, no reads of credential locations, no network unless the operator
 * allows domains, and a clean environment. Nothing runs while idle: the
 * profile is a string and the domain proxy lives only as long as its command.
 */

/** What a named command's `sandbox` field says, as the operator wrote it. */
export type SandboxDeclaration = {
	/** Extra folders or files the command may write (absolute or `~/`). */
	write?: Array<string>
	/** Credential locations the command may read anyway (absolute or `~/`). */
	read?: Array<string>
	/** `none` (default), `all`, or the host names it may reach over HTTP(S). */
	network?: 'none' | 'all' | Array<string>
	/** May listen on and connect to localhost (a dev server, a prerender). */
	localhost?: boolean
	/** Fixed environment variables to set (values may start with `~/`). */
	env?: Record<string, string>
	/** May write `.git` inside its writable folders (off: a later host step runs git there). */
	writeGit?: boolean
}

export type SandboxKind = 'seatbelt' | 'bubblewrap'

export class SandboxError extends Error {
	constructor(
		readonly code: 'sandbox_unavailable' | 'sandbox_invalid',
		message: string,
	) {
		super(message)
		this.name = 'SandboxError'
	}
}

const hostRulePattern =
	/^(\*\.)?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*(:\d{1,5})?$/i
const envNamePattern = /^[A-Za-z_][A-Za-z0-9_]*$/
const maxEntries = 64

function sandboxInvalid(message: string): never {
	throw new SandboxError('sandbox_invalid', message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parsePaths(value: unknown, what: string, field: string) {
	if (value === undefined) return undefined
	if (
		!Array.isArray(value) ||
		value.length > maxEntries ||
		!value.every(
			(path) =>
				typeof path === 'string' &&
				(isAbsolute(path) || path.startsWith('~/')) &&
				!path.split('/').some((part) => part === '..'),
		)
	) {
		sandboxInvalid(
			`${what} "sandbox.${field}" must be a list of absolute paths or paths starting with "~/" (no "..").`,
		)
	}
	return [...(value as Array<string>)]
}

/**
 * Parses a named command's `sandbox` field: `false` (the operator's explicit
 * escape hatch) or the object above. Absent means the default sandbox.
 */
export function parseSandboxDeclaration(
	value: unknown,
	what: string,
): SandboxDeclaration | false | undefined {
	if (value === undefined) return undefined
	if (value === false) return false
	if (!isRecord(value)) {
		sandboxInvalid(
			`${what} "sandbox" must be false or an object like {"write": [...], "network": ["registry.npmjs.org"]}.`,
		)
	}
	const known = new Set([
		'write',
		'read',
		'network',
		'localhost',
		'env',
		'writeGit',
	])
	const unknown = Object.keys(value).filter((key) => !known.has(key))
	if (unknown.length > 0) {
		sandboxInvalid(
			`${what} "sandbox" has unknown field(s): ${unknown.join(', ')}.`,
		)
	}
	const network = value.network
	if (
		network !== undefined &&
		network !== 'none' &&
		network !== 'all' &&
		!(
			Array.isArray(network) &&
			network.length > 0 &&
			network.length <= maxEntries &&
			network.every(
				(host) => typeof host === 'string' && hostRulePattern.test(host),
			)
		)
	) {
		sandboxInvalid(
			`${what} "sandbox.network" is "none", "all", or host names like ["registry.npmjs.org", "*.kody.codes", "example.com:8443"].`,
		)
	}
	for (const flag of ['localhost', 'writeGit'] as const) {
		if (value[flag] !== undefined && typeof value[flag] !== 'boolean') {
			sandboxInvalid(`${what} "sandbox.${flag}" must be true or false.`)
		}
	}
	const env = value.env
	if (
		env !== undefined &&
		(!isRecord(env) ||
			Object.keys(env).length > maxEntries ||
			!Object.entries(env).every(
				([key, entry]) => envNamePattern.test(key) && typeof entry === 'string',
			))
	) {
		sandboxInvalid(`${what} "sandbox.env" must map variable names to text.`)
	}
	const write = parsePaths(value.write, what, 'write')
	const read = parsePaths(value.read, what, 'read')
	return {
		...(write ? { write } : {}),
		...(read ? { read } : {}),
		...(network !== undefined
			? {
					network: Array.isArray(network)
						? (network as Array<string>).map((host) => host.toLowerCase())
						: (network as 'none' | 'all'),
				}
			: {}),
		...(value.localhost !== undefined
			? { localhost: value.localhost as boolean }
			: {}),
		...(env !== undefined
			? { env: { ...(env as Record<string, string>) } }
			: {}),
		...(value.writeGit !== undefined
			? { writeGit: value.writeGit as boolean }
			: {}),
	}
}

/** Which sandbox this machine can apply, or null. */
export function availableSandbox(
	platform: NodeJS.Platform = process.platform,
	env: NodeJS.ProcessEnv = process.env,
): { kind: SandboxKind; program: string } | null {
	if (platform === 'darwin') {
		return existsSync('/usr/bin/sandbox-exec')
			? { kind: 'seatbelt', program: '/usr/bin/sandbox-exec' }
			: null
	}
	if (platform === 'linux') {
		for (const dir of (env.PATH ?? '/usr/bin:/bin').split(delimiter)) {
			if (!dir) continue
			const candidate = join(dir, 'bwrap')
			try {
				if (statSync(candidate).isFile()) {
					accessSync(candidate, constants.X_OK)
					return { kind: 'bubblewrap', program: candidate }
				}
			} catch {
				// Not here.
			}
		}
	}
	return null
}

export function sandboxUnavailableMessage(platform: NodeJS.Platform) {
	return platform === 'linux'
		? 'This run is not your own personal work, so its commands run in a sandbox, and this machine has no bubblewrap. Install it (`apt install bubblewrap`, `dnf install bubblewrap`) or, for a named command you trust, set "sandbox": false in its definition.'
		: `This run is not your own personal work, so its commands run in a sandbox, and Kody has no sandbox for ${platform}. For a named command you trust, set "sandbox": false in its definition.`
}

/**
 * Places a sandboxed command can never read or write, on top of the
 * credential denylist: browser profiles and the Kody desktop app's data.
 */
function sandboxPrivateDataPaths(
	home: string = homedir(),
	platform: NodeJS.Platform = process.platform,
) {
	if (platform === 'darwin') {
		const support = join(home, 'Library', 'Application Support')
		return [
			join(support, 'Google', 'Chrome'),
			join(support, 'Chromium'),
			join(support, 'BraveSoftware'),
			join(support, 'Microsoft Edge'),
			join(support, 'Arc'),
			join(support, 'Firefox'),
			join(support, 'com.operasoftware.Opera'),
			join(support, 'Vivaldi'),
			join(support, '@kodycodes'),
			join(home, 'Library', 'Safari'),
			join(home, 'Library', 'Cookies'),
			join(home, 'Library', 'Messages'),
			join(home, 'Library', 'Mail'),
		]
	}
	return [
		join(home, '.config', 'google-chrome'),
		join(home, '.config', 'chromium'),
		join(home, '.config', 'BraveSoftware'),
		join(home, '.config', 'microsoft-edge'),
		join(home, '.mozilla'),
		join(home, '.config', '@kodycodes'),
	]
}

/** Writing here would run code outside the sandbox later (login items, user services). */
function persistencePaths(home: string, platform: NodeJS.Platform) {
	return platform === 'darwin'
		? [join(home, 'Library', 'LaunchAgents')]
		: [join(home, '.config', 'autostart'), join(home, '.config', 'systemd')]
}

export type SandboxPlan = {
	kind: SandboxKind
	/** Real paths the command may write (its folders and its own temp folder). */
	writable: Array<string>
	/** The command's own temp folder (TMPDIR), always writable. */
	tmp: string
	/** Parent of every command's temp folder; hidden except for `tmp`. */
	tmpRoot: string
	/** Never readable or writable: credentials and private app data. */
	denied: Array<string>
	/** Denied locations the operator opened for reading. */
	readable: Array<string>
	/** Inside writable folders, still read-only: the command's own program, `.git`, login items. */
	readOnly: Array<string>
	/** `.git` stays read-only under these writable folders. */
	gitReadOnlyUnder: Array<string>
	network:
		| { mode: 'none' }
		| { mode: 'all' }
		| { mode: 'allowlist'; hosts: Array<string> }
	localhost: boolean
	env: Record<string, string>
}

function expandHome(path: string, home: string) {
	return path.startsWith('~/') ? join(home, path.slice(2)) : path
}

/** The real path when it exists, else the normalized one. */
async function real(path: string) {
	return await realpath(path).catch(() => normalize(path))
}

// Resolve each launcher separately. A bare executable uses PATH, while a
// script operand (including one with no slash) is relative to the cwd.
function fixedPrograms(
	exec: ReadonlyArray<string>,
	cwd: string,
	path: string | undefined,
) {
	const paths: Array<string> = []
	let i = 0
	while (i < exec.length) {
		const command = exec[i++]!
		const binary = command.includes('/')
			? resolve(cwd, command)
			: which(command, { PATH: envPath(path, cwd) })
		if (binary) paths.push(binary)
		const name = basename(command)
		if (!['env', 'nice', 'nohup', 'time', 'timeout'].includes(name)) {
			for (const script of fixedScripts(name, exec.slice(i)))
				paths.push(resolve(cwd, script))
			break
		}
		while (i < exec.length && exec[i]!.startsWith('-')) {
			const flag = exec[i++]!
			if (flag === '--') break
			if (name === 'env') {
				if (flag === '-i' || flag === '-' || flag === '--ignore-environment')
					path = undefined
				else if (flag === '-u' || flag === '--unset') {
					if (exec[i++] === 'PATH') path = undefined
				} else
					sandboxInvalid(
						'Use a direct command instead of unsupported env options in sandboxed exec.',
					)
			} else if (
				(name === 'nice' && flag === '-n') ||
				(name === 'time' &&
					['-f', '-o', '--format', '--output'].includes(flag)) ||
				(name === 'timeout' &&
					['-k', '-s', '--kill-after', '--signal'].includes(flag))
			)
				i++
		}
		if (name === 'env') {
			while (i < exec.length && /^[a-zA-Z_][a-zA-Z0-9_]*=/.test(exec[i]!)) {
				const assignment = exec[i++]!
				if (assignment.startsWith('PATH=')) path = assignment.slice(5)
			}
		}
		if (name === 'timeout') i++
	}
	return paths
}

// Stop at the script. Later operands can be writable data files.
function fixedScripts(name: string, args: ReadonlyArray<string>) {
	const paths: Array<string> = []
	if (
		!/^(?:node(?:js)?|tsx|ts-node|deno|bun|python(?:[0-9.]+)?|ruby|perl|php|lua|bash|dash|sh|zsh|ksh|fish)$/.test(
			name,
		)
	)
		return paths
	const shell = /^(?:bash|dash|sh|zsh|ksh|fish)$/.test(name)
	const node = /^(?:node(?:js)?|tsx|ts-node|bun|deno)$/.test(name)
	let options = true
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!
		if (options && arg === '--') {
			options = false
			continue
		}
		if (
			options &&
			(arg === '-' ||
				(shell && /^-[a-zA-Z]*c/.test(arg)) ||
				(name.startsWith('python') && (arg === '-c' || arg === '-m')) ||
				(node && ['-e', '-p', '--eval', '--print'].includes(arg)) ||
				(!shell && arg === '-e'))
		)
			break
		if (
			options &&
			node &&
			[
				'-r',
				'--require',
				'--loader',
				'--import',
				'--experimental-loader',
			].includes(arg)
		) {
			const preload = args[++i]
			if (preload) paths.push(preload)
			continue
		}
		if (
			options &&
			((name.startsWith('python') &&
				['-W', '-X', '--check-hash-based-pycs'].includes(arg)) ||
				(shell &&
					['-o', '+o', '-O', '+O', '--rcfile', '--init-file'].includes(arg)) ||
				(node &&
					[
						'--conditions',
						'-C',
						'--env-file',
						'--env-file-if-exists',
						'--title',
						'--icu-data-dir',
						'--openssl-config',
						'--tsconfig',
						'--config',
					].includes(arg)) ||
				(['ruby', 'perl'].includes(name) && arg === '-I'))
		) {
			i++
			continue
		}
		if (options && arg.startsWith('-')) continue
		if (options && (name === 'deno' || name === 'bun') && arg === 'run')
			continue
		paths.push(arg)
		break
	}
	return paths
}

function envPath(path: string | undefined, cwd: string) {
	return (path ?? '/usr/bin:/bin')
		.split(delimiter)
		.map((dir) => resolve(cwd, dir))
		.join(delimiter)
}
async function bothSpellings(paths: ReadonlyArray<string>) {
	const out = new Set<string>()
	for (const path of paths) {
		out.add(normalize(path))
		out.add(await real(path))
	}
	return [...out]
}

/**
 * Turns a declaration (or the default) into concrete paths. Refuses writable
 * roots that would cover the home folder or a credential location.
 */
export async function planSandbox(input: {
	kind: SandboxKind
	declaration: SandboxDeclaration
	/** The command's working folder; writable unless it is the home folder or above it. */
	cwd: string | null
	/** The operator's fixed exec arguments. Never include caller arguments. */
	programPaths?: ReadonlyArray<string>
	readOnlyFolders?: ReadonlyArray<string>
	tmp: string
	tmpRoot: string
	home?: string
	platform?: NodeJS.Platform
	/** Overrides the credential denylist (tests). */
	denylist?: ReadonlyArray<string>
	/** What `kody context sandbox exec` or the command names it in errors. */
	what?: string
}): Promise<SandboxPlan> {
	const home = input.home ?? homedir()
	const platform = input.platform ?? process.platform
	const what = input.what ?? 'The sandbox'
	const realHome = await real(home)
	const denied = await bothSpellings([
		...(input.denylist ?? credentialDenylist(home, platform)),
		...sandboxPrivateDataPaths(home, platform),
	])
	const tooWide = (path: string) =>
		path === '/' ||
		isWithin(home, path, platform) ||
		isWithin(realHome, path, platform)
	const isDenied = (path: string) =>
		denied.some(
			(root) =>
				isWithin(path, root, platform) || isWithin(root, path, platform),
		)
	const writable: Array<string> = [input.tmp]
	if (input.cwd) {
		const cwd = await real(input.cwd)
		if (!tooWide(cwd) && !isDenied(cwd)) writable.push(cwd)
	}
	for (const raw of input.declaration.write ?? []) {
		const path = await real(expandHome(raw, home))
		if (tooWide(path)) {
			throw new SandboxError(
				'sandbox_invalid',
				`${what} cannot write ${raw}: it is your home folder or contains it. Name the project folder instead.`,
			)
		}
		if (isDenied(path)) {
			throw new SandboxError(
				'sandbox_invalid',
				`${what} cannot write ${raw}: it holds or contains credentials or private app data.`,
			)
		}
		writable.push(path)
	}
	const readable = await bothSpellings(
		(input.declaration.read ?? []).map((path) => expandHome(path, home)),
	)
	const programs = fixedPrograms(
		input.programPaths ?? [],
		input.cwd ?? input.tmp,
		input.declaration.env?.PATH ?? process.env.PATH,
	)
	const readOnly = await bothSpellings([
		...persistencePaths(home, platform),
		...(input.readOnlyFolders ?? []),
		...programs,
	])
	const network = input.declaration.network
	const env: Record<string, string> = {}
	for (const [key, value] of Object.entries(input.declaration.env ?? {})) {
		env[key] = expandHome(value, home)
	}
	const uniqueWritable = [...new Set(writable)]
	return {
		kind: input.kind,
		writable: uniqueWritable,
		tmp: input.tmp,
		tmpRoot: input.tmpRoot,
		denied,
		readable,
		readOnly,
		gitReadOnlyUnder: input.declaration.writeGit
			? []
			: uniqueWritable.filter((path) => path !== input.tmp),
		network:
			network === 'all'
				? { mode: 'all' }
				: Array.isArray(network)
					? { mode: 'allowlist', hosts: network }
					: { mode: 'none' },
		localhost: input.declaration.localhost === true,
		env,
	}
}

function sbString(path: string) {
	return `"${path.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function sbRegexLiteral(path: string) {
	return path.replace(/[.*+?^${}()|[\]\\/"]/g, (char) =>
		char === '"' ? '\\"' : `\\${char}`,
	)
}

/** A Seatbelt profile (SBPL) for `sandbox-exec -p`. Later rules win. */
export function seatbeltProfile(
	plan: SandboxPlan,
	options: { proxyPort?: number; buildToolRoot?: string } = {},
) {
	const subpaths = (paths: ReadonlyArray<string>) =>
		paths.map((path) => `(subpath ${sbString(path)})`).join(' ')
	const lines = [
		'(version 1)',
		'(allow default)',
		...(options.buildToolRoot
			? [
					'(deny file-read-data (subpath "/Users") (subpath "/private") (subpath "/Volumes") (subpath "/Library") (subpath "/opt"))',
					`(allow file-read-data ${subpaths([...plan.writable, options.buildToolRoot, '/private/etc', '/private/var/db/timezone'])})`,
					'(deny mach-lookup)',
					'(allow mach-lookup (global-name "com.apple.system.logger") (global-name "com.apple.system.notification_center"))',
				]
			: []),
		"; Writes: only the command's folders, its temp folder and terminal devices.",
		'(deny file-write*)',
		`(allow file-write* ${subpaths(plan.writable)} (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper") (regex #"^/dev/fd/") (regex #"^/dev/ttys[0-9]+$"))`,
		'; pnpm 11+ keeps its lock folders in /tmp whatever TMPDIR says.',
		'(allow file-write* (regex #"^/private/tmp/pnpm-[a-z-]+-[0-9]+(/|$)"))',
		"; Other commands' temp folders stay private (the folder itself stays visible: realpath walks it).",
		`(deny file-read* file-write* (regex #"^${sbRegexLiteral(plan.tmpRoot)}/"))`,
		`(allow file-read* file-write* (subpath ${sbString(plan.tmp)}))`,
	]
	if (plan.gitReadOnlyUnder.length > 0) {
		lines.push(
			'; .git stays read-only: a host step may run git here later.',
			`(deny file-write* ${plan.gitReadOnlyUnder
				.map((root) => `(regex #"^${sbRegexLiteral(root)}/(.*/)?\\.git(/|$)")`)
				.join(' ')})`,
		)
	}
	const parents = protectedParents(plan)
	if (parents.length > 0)
		lines.push(
			`(deny file-write-unlink ${parents.map((path) => '(literal ' + sbString(path) + ')').join(' ')})`,
		)
	if (plan.readOnly.length > 0) {
		lines.push(`(deny file-write* ${subpaths(plan.readOnly)})`)
	}
	lines.push(
		'; Credentials and private app data: never read or written.',
		`(deny file-read* file-write* ${subpaths(plan.denied)})`,
	)
	if (plan.readable.length > 0) {
		lines.push(
			'; Opened for reading by the operator.',
			`(allow file-read* ${subpaths(plan.readable)})`,
		)
	}
	lines.push(
		'; The keychain, the clipboard, opening apps, scripting apps.',
		'(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc") (global-name "com.apple.security.agent") (global-name "com.apple.pasteboard.1"))',
		'(deny lsopen)',
		'(deny appleevent-send)',
	)
	if (plan.network.mode !== 'all') {
		lines.push('; Network: none, except what follows.', '(deny network*)')
		if (plan.network.mode === 'allowlist' && options.proxyPort) {
			lines.push(
				`(allow network-outbound (remote ip "localhost:${options.proxyPort}"))`,
			)
		}
		if (plan.localhost) {
			lines.push(
				'(allow network-bind (local ip "localhost:*"))',
				'(allow network-inbound (local ip "localhost:*"))',
				'(allow network-outbound (remote ip "localhost:*"))',
			)
		}
	}
	return `${lines.join('\n')}\n`
}

// An immutable file alone does not stop replacing its parent directory.
function protectedParents(plan: SandboxPlan) {
	const parents = new Set<string>()
	for (const path of plan.readOnly) {
		for (const root of plan.writable) {
			if (!isWithin(path, root) || path === root) continue
			for (
				let parent = dirname(path);
				parent !== root && isWithin(parent, root);
				parent = dirname(parent)
			)
				parents.add(parent)
		}
	}
	return [...parents].sort((a, b) => a.length - b.length)
}

/** bubblewrap arguments up to (not including) `--` and the program. */
export function bubblewrapArgs(
	plan: SandboxPlan,
	options: {
		cwd: string
		resolverPath?: string
		exists?: (path: string) => 'dir' | 'file' | null
	},
) {
	if (plan.network.mode === 'allowlist') {
		throw new SandboxError(
			'sandbox_unavailable',
			'A domain allowlist ("sandbox.network": [...]) is macOS only for now. On Linux use "none" or "all".',
		)
	}
	if (plan.gitReadOnlyUnder.length)
		throw new SandboxError(
			'sandbox_unavailable',
			'Linux cannot protect nested Git metadata in writable folders. Use a read-only working directory or explicitly allow writeGit on a trusted named command.',
		)
	const exists =
		options.exists ??
		((path: string) => {
			try {
				return statSync(path).isDirectory() ? 'dir' : 'file'
			} catch {
				return null
			}
		})
	const args = [
		'--die-with-parent',
		'--new-session',
		'--unshare-pid',
		'--unshare-ipc',
		'--ro-bind',
		'/',
		'/',
		'--dev',
		'/dev',
		'--proc',
		'/proc',
		'--tmpfs',
		'/tmp',
	]
	if (plan.tmpRoot !== '/tmp' && !isWithin(plan.tmpRoot, '/tmp', 'linux')) {
		if (exists(plan.tmpRoot)) args.push('--tmpfs', plan.tmpRoot)
	}
	// Never restore a host mount that would uncover another job's scratch files.
	const restoreCwd =
		isWithin(options.cwd, '/tmp', 'linux') &&
		options.cwd !== '/tmp' &&
		!plan.writable.some((root) => isWithin(options.cwd, root, 'linux'))
	for (const path of [
		...plan.writable,
		...plan.readable,
		...(restoreCwd || isWithin(options.cwd, plan.tmpRoot, 'linux')
			? [options.cwd]
			: []),
	]) {
		if (
			path !== plan.tmp &&
			(isWithin(path, plan.tmpRoot, 'linux') ||
				isWithin(plan.tmpRoot, path, 'linux'))
		)
			throw new SandboxError(
				'sandbox_invalid',
				'Choose a folder outside the private sandbox scratch directory.',
			)
	}
	for (const path of plan.writable) args.push('--bind', path, path)
	if (restoreCwd) args.push('--ro-bind', options.cwd, options.cwd)
	// Each self-bind pins that directory against rename while allowing
	// unrelated siblings to stay writable. Install all pins before leaf masks.
	const pinned = protectedParents(plan)
	const protectedPaths = plan.readOnly.filter((path) =>
		plan.writable.some((root) => isWithin(path, root, 'linux')),
	)
	for (const path of [...pinned, ...protectedPaths]) {
		if (!exists(path) || (!options.exists && realpathSync(path) !== path))
			throw new SandboxError(
				'sandbox_unavailable',
				'Linux cannot protect a missing or symlinked program path inside a writable folder.',
			)
	}
	for (const path of pinned) args.push('--bind', path, path)
	for (const path of protectedPaths) args.push('--ro-bind', path, path)
	for (const path of plan.denied) {
		const kind = exists(path)
		if (kind === 'dir') args.push('--tmpfs', path)
		else if (kind === 'file') args.push('--ro-bind', '/dev/null', path)
	}
	for (const path of plan.readable) {
		if (exists(path)) args.push('--ro-bind', path, path)
	}
	// Read-only filesystem mounts still allow connecting to Unix sockets.
	// Hide both buses and systemd private sockets after all host binds.
	const runtimeDirs = new Set(['/run'])
	for (const path of ['/var/run', process.env.XDG_RUNTIME_DIR]) {
		if (!path || !isAbsolute(path) || !existsSync(path)) continue
		const runtime = realpathSync(path)
		if (!isWithin(runtime, '/run', 'linux')) runtimeDirs.add(runtime)
	}
	for (const dir of runtimeDirs) args.push('--tmpfs', dir)
	// systemd-resolved often keeps resolv.conf under /run. Restore only
	// the regular file, never the directory containing its control sockets.
	if (plan.network.mode === 'all') {
		const resolver = options.resolverPath ?? '/etc/resolv.conf'
		if (existsSync(resolver)) {
			const target = realpathSync(resolver)
			if (
				statSync(target).isFile() &&
				[...runtimeDirs].some((dir) => isWithin(target, dir, 'linux'))
			)
				args.push('--ro-bind', target, target)
		}
	}
	// A new network namespace has its own loopback.
	if (plan.network.mode === 'none') args.push('--unshare-net')
	args.push('--chdir', options.cwd)
	return args
}

/** Variables a sandboxed command keeps from the daemon; everything else (tokens, agent sockets) is dropped. */
const keptEnv = [
	'PATH',
	'HOME',
	'USER',
	'LOGNAME',
	'SHELL',
	'LANG',
	'LC_ALL',
	'LC_CTYPE',
	'LC_MESSAGES',
	'TERM',
	'TZ',
	'SYSTEMROOT',
]

export function sandboxEnv(input: {
	plan: SandboxPlan
	base: NodeJS.ProcessEnv

	proxyUrl?: string
}): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {}
	for (const key of keptEnv) {
		if (input.base[key] !== undefined) env[key] = input.base[key]
	}
	const tmp = input.plan.tmp
	Object.assign(env, {
		TMPDIR: tmp,
		TMP: tmp,
		TEMP: tmp,
		XDG_CACHE_HOME: join(tmp, '.cache'),
		XDG_DATA_HOME: join(tmp, '.local', 'share'),
		XDG_STATE_HOME: join(tmp, '.local', 'state'),
		// Package managers cache in the home folder, which is read-only here.
		npm_config_cache: join(tmp, '.npm'),
		PNPM_HOME: join(tmp, '.pnpm'),
		npm_config_store_dir: join(tmp, '.pnpm', 'store'),
		YARN_CACHE_FOLDER: join(tmp, '.yarn'),
		KODY_SANDBOX: input.plan.kind,
	})
	if (input.proxyUrl) {
		Object.assign(env, {
			HTTP_PROXY: input.proxyUrl,
			HTTPS_PROXY: input.proxyUrl,
			http_proxy: input.proxyUrl,
			https_proxy: input.proxyUrl,
			npm_config_proxy: input.proxyUrl,
			npm_config_https_proxy: input.proxyUrl,
			NODE_USE_ENV_PROXY: '1',
			NO_PROXY: 'localhost,127.0.0.1,::1',
			no_proxy: 'localhost,127.0.0.1,::1',
		})
	}
	Object.assign(env, input.plan.env)
	return env
}

export type SandboxedLaunch = {
	kind: SandboxKind
	file: string
	argv: Array<string>
	env: NodeJS.ProcessEnv
	cwd: string
	/** Stops the proxy, removes the temp folder; returns hosts the proxy refused. */
	dispose: () => Promise<{ refusedHosts: Array<string> }>
}

function sandboxTmpRoot() {
	return join(tmpdir(), 'kody-sandbox')
}

/**
 * Wraps one launch in the machine's sandbox. `cwd: null` runs in the
 * command's own temp folder.
 */
export async function sandboxLaunch(input: {
	declaration: SandboxDeclaration
	buildToolRoot?: string
	file: string
	argv: Array<string>
	cwd: string | null
	/** False keeps `cwd` read-only (a run's shell cwd outside its rw host folders). */
	cwdWritable?: boolean
	readOnlyFolders?: ReadonlyArray<string>
	baseEnv: NodeJS.ProcessEnv
	extraEnv?: Record<string, string>
	programPaths?: ReadonlyArray<string>
	platform?: NodeJS.Platform
	what?: string
	/** Overrides detection (tests). */
	sandbox?: { kind: SandboxKind; program: string } | null
}): Promise<SandboxedLaunch> {
	const platform = input.platform ?? process.platform
	const sandbox =
		input.sandbox === undefined ? availableSandbox(platform) : input.sandbox
	if (!sandbox) {
		throw new SandboxError(
			'sandbox_unavailable',
			sandboxUnavailableMessage(platform),
		)
	}
	const tmpRootPath = sandboxTmpRoot()
	await mkdir(tmpRootPath, { recursive: true, mode: 0o700 })
	const tmpRoot = await realpath(tmpRootPath)
	const tmp = await mkdtemp(join(tmpRoot, 'cmd-'))
	let proxy: SandboxProxy | null = null
	const cleanup = async () => {
		await proxy?.close()
		await rm(tmp, { recursive: true, force: true }).catch((error: unknown) => {
			process.stderr.write(
				'Kody could not remove sandbox scratch files: ' + String(error) + '\n',
			)
		})
	}
	try {
		const plan = await planSandbox({
			kind: sandbox.kind,
			declaration: input.declaration,
			cwd: input.cwdWritable === false ? null : input.cwd,
			readOnlyFolders: input.readOnlyFolders ?? [],
			...(input.programPaths ? { programPaths: input.programPaths } : {}),
			tmp,
			tmpRoot,
			platform,
			...(input.what ? { what: input.what } : {}),
		})
		if (plan.network.mode === 'allowlist' && sandbox.kind === 'bubblewrap') {
			bubblewrapArgs(plan, { cwd: tmp }) // throws the explanation
		}
		if (plan.network.mode === 'allowlist') {
			proxy = await startSandboxProxy({
				rules: plan.network.hosts.map(parseProxyRule),
			})
		}
		const cwd = input.cwd ?? tmp
		const env = sandboxEnv({
			plan,
			base: input.baseEnv,

			...(proxy
				? { proxyUrl: `http://kody:${proxy.password}@127.0.0.1:${proxy.port}` }
				: {}),
		})
		// No run-supplied variables reach the launcher or its dynamic loader.
		const variables = Object.entries(input.extraEnv ?? {}).map(
			([key, value]) => {
				if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
					throw new SandboxError(
						'sandbox_invalid',
						'Invalid command environment name.',
					)
				return key + '=' + value
			},
		)
		const target = [
			...(variables.length ? ['/usr/bin/env', ...variables] : []),
			input.file,
			...input.argv,
		]
		const launched =
			sandbox.kind === 'seatbelt'
				? {
						file: sandbox.program,
						argv: [
							'-p',
							seatbeltProfile(plan, {
								...(proxy ? { proxyPort: proxy.port } : {}),
								...(input.buildToolRoot
									? { buildToolRoot: input.buildToolRoot }
									: {}),
							}),
							...target,
						],
					}
				: {
						file: sandbox.program,
						argv: [...bubblewrapArgs(plan, { cwd }), '--', ...target],
					}
		const activeProxy = proxy as SandboxProxy | null
		let disposed: Promise<{ refusedHosts: Array<string> }> | undefined
		return {
			kind: sandbox.kind,
			...launched,
			env,
			cwd,
			dispose: () =>
				(disposed ??= (async () => {
					const refusedHosts = activeProxy ? [...activeProxy.refused] : []
					await cleanup()
					return { refusedHosts }
				})()),
		}
	} catch (error) {
		await cleanup()
		throw error
	}
}

export function parseProxyRule(rule: string): SandboxProxyRule {
	const match = /^(\*\.)?([^:]+)(?::(\d+))?$/.exec(rule)
	if (!match)
		throw new SandboxError('sandbox_invalid', `Bad host rule ${rule}.`)
	return {
		host: match[2]!.toLowerCase(),
		subdomains: match[1] !== undefined,
		ports: match[3] ? [Number(match[3])] : [80, 443],
	}
}
