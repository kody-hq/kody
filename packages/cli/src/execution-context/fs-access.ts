import {
	lstat,
	mkdir,
	readFile,
	readlink,
	realpath,
	rename,
	writeFile,
} from 'node:fs/promises'
import {
	basename,
	dirname,
	isAbsolute as isRooted,
	join,
	normalize,
	posix,
	win32,
} from 'node:path'
import { homedir } from 'node:os'
import { createHash } from 'node:crypto'
import { normalizeServiceEnv } from './service-env-keys.js'
import {
	parseMachineCapabilities,
	type MachineCapabilitiesPolicy,
	type MachineCommandDefinition,
	type MachineLanDefinition,
} from './machine-capabilities.js'
import { cliConfigDir } from '../store.js'

export type FsMode = 'ro' | 'rw'
/** `name` is what Kody knows the folder by, kept once `policy allow` assigns it. */
export type FsRule = { path: string; mode: FsMode; name?: string }
type FsLayer = 'server_grant' | 'local_policy' | 'credential_denylist'
/** Host commands opt-in on this machine (ADR 0093). Absent means off. */
type LocalCommandsPolicy = { enabled: boolean; changedAt?: string }
export type LocalFsPolicy = {
	version: 1
	fs: Array<FsRule>
	commands?: LocalCommandsPolicy
	/** Daemon auto-update on this machine. Absent means on. */
	autoUpdate?: LocalCommandsPolicy
	/** Extra environment for the daemon service (`kody daemon env`). */
	serviceEnv?: Record<string, string>
	/** Named commands and local network destinations this machine offers. */
	capabilities?: MachineCapabilitiesPolicy
}
/** `name` is the allowed folder's name in Kody (see `folderCapabilityNames`). */
export type FsMount = { path: string; mode: FsMode; name: string }
type FsRefusal = { path: string; layer: FsLayer; reason: string }
/**
 * Host folders one run may touch: the server grant intersected with this
 * machine's local policy, plus the grant roots so refusals can name the layer.
 */
export type EffectiveFs = {
	mounts: Array<FsMount>
	refused: Array<FsRefusal>
	grantRoots: Array<string>
	/** Credential paths runs never touch, even inside a mount. */
	denied: Array<string>
	/** Asks Kody before a run's call uses a mount; a throw refuses the call. */
	authorize?: (mount: FsMount) => Promise<void>
}

export const emptyEffectiveFs: EffectiveFs = {
	mounts: [],
	refused: [],
	grantRoots: [],
	denied: [],
}

/**
 * Credential stores a run never reads or writes through host folders or uses
 * as a command's cwd, even inside a mounted folder: the Kody CLI config dir
 * (login tokens, context keys and wrapping keys, this policy), SSH, GPG, git,
 * cloud CLI and package-manager credentials, and OS keyring files. Defense in
 * depth only: unsandboxed host commands run as the same OS user and can still
 * read them.
 */
export function credentialDenylist(
	home: string = homedir(),
	platform: NodeJS.Platform = process.platform,
	env: NodeJS.ProcessEnv = process.env,
): Array<string> {
	const xdgConfig = env.XDG_CONFIG_HOME || join(home, '.config')
	const paths = [
		cliConfigDir(home),
		join(home, '.ssh'),
		join(home, '.gnupg'),
		join(home, '.git-credentials'),
		join(xdgConfig, 'git', 'credentials'),
		join(home, '.netrc'),
		join(home, '_netrc'),
		join(home, '.aws'),
		join(home, '.azure'),
		join(xdgConfig, 'gcloud'),
		join(xdgConfig, 'gh'),
		join(home, '.kube'),
		join(home, '.docker', 'config.json'),
		join(home, '.npmrc'),
		join(home, '.yarnrc.yml'),
		join(home, '.pypirc'),
		join(home, '.cargo', 'credentials'),
		join(home, '.cargo', 'credentials.toml'),
		join(home, '.password-store'),
		join(home, '.local', 'share', 'keyrings'),
	]
	if (platform === 'darwin') paths.push(join(home, 'Library', 'Keychains'))
	if (platform === 'win32') {
		const appData = env.APPDATA || join(home, 'AppData', 'Roaming')
		const localAppData = env.LOCALAPPDATA || join(home, 'AppData', 'Local')
		paths.push(
			join(appData, 'Microsoft', 'Credentials'),
			join(appData, 'Microsoft', 'Protect'),
			join(localAppData, 'Microsoft', 'Credentials'),
			join(appData, 'gcloud'),
			join(appData, 'GitHub CLI'),
		)
	}
	return [...new Set(paths.map((path) => normalize(path)))]
}

/** Both the lexical path and, where it exists, where it really points. */
async function deniedRoots(paths: ReadonlyArray<string>) {
	const roots = new Set<string>()
	for (const path of paths) {
		roots.add(normalize(path))
		const real = await realpath(path).catch(() => null)
		if (real) roots.add(real)
	}
	return [...roots].sort()
}

function isDenyCaseInsensitive(platform: NodeJS.Platform) {
	return platform === 'win32' || platform === 'darwin'
}

export function isDeniedPath(
	path: string,
	denied: ReadonlyArray<string>,
	platform: NodeJS.Platform = process.platform,
) {
	const caseInsensitive = isDenyCaseInsensitive(platform)
	return denied.some((root) => isWithin(path, root, platform, caseInsensitive))
}

function containsDeniedPath(
	path: string,
	denied: ReadonlyArray<string>,
	platform: NodeJS.Platform = process.platform,
) {
	const caseInsensitive = isDenyCaseInsensitive(platform)
	return denied.some((root) => isWithin(root, path, platform, caseInsensitive))
}

function isInsideReadOnlyMount(
	path: string,
	mounts: ReadonlyArray<FsMount>,
	platform: NodeJS.Platform = process.platform,
) {
	const caseInsensitive = isDenyCaseInsensitive(platform)
	const deepest = mounts
		.filter((candidate) =>
			isWithin(path, candidate.path, platform, caseInsensitive),
		)
		.sort((a, b) => b.path.length - a.path.length)[0]
	return deepest?.mode === 'ro' ? deepest : undefined
}

function containsReadOnlyMount(
	path: string,
	mounts: ReadonlyArray<FsMount>,
	platform: NodeJS.Platform = process.platform,
) {
	const caseInsensitive = isDenyCaseInsensitive(platform)
	return mounts.find(
		(candidate) =>
			candidate.mode === 'ro' &&
			isWithin(candidate.path, path, platform, caseInsensitive),
	)
}

const deniedMessage = (path: string) =>
	`${path} holds credentials (the Kody CLI login and context keys, SSH, GPG, git, cloud CLI or package-manager logins, or the OS keyring), so runs can never use it, even inside a host folder.`

const containsDeniedMessage = (path: string) =>
	`${path} contains a protected credential path, so runs cannot remove, rename, or replace it.`

export function localPolicyPath(configDir: string = cliConfigDir()) {
	return join(configDir, 'execution-context-policy.json')
}

export class FsAccessError extends Error {
	constructor(
		readonly code: 'EACCES' | 'EROFS' | 'EINVAL' | 'ENOTSUP' | 'EFBIG',
		message: string,
	) {
		super(message)
	}
}

function isFsMode(value: unknown): value is FsMode {
	return value === 'ro' || value === 'rw'
}

function hasDotSegments(path: string) {
	return path.split(/[\\/]+/).some((part) => part === '.' || part === '..')
}

/**
 * Windows spells one folder several ways: drop the `\\?\` long-path prefix
 * (and `\\?\UNC\` for shares) so policy, grant, and run paths compare.
 */
export function plainPath(
	path: string,
	platform: NodeJS.Platform = process.platform,
) {
	if (platform !== 'win32') return path
	if (/^[\\/]{2}\?[\\/]UNC[\\/]/i.test(path)) return `\\\\${path.slice(8)}`
	if (/^[\\/]{2}\?[\\/]/.test(path)) return path.slice(4)
	return path
}

/**
 * POSIX: starts at `/`. Windows: a drive (`C:\`, `C:/`) or a share
 * (`\\server\share`); a drive-relative `\folder` or a device path is not
 * a host folder.
 */
export function isAbsolute(
	path: string,
	platform: NodeJS.Platform = process.platform,
) {
	if (platform !== 'win32') return isRooted(path)
	return /^[A-Za-z]:[\\/]/.test(path) || /^[\\/]{2}[^\\/?.]/.test(path)
}

/** Windows file systems compare names case-insensitively. */
export function samePath(
	a: string,
	b: string,
	platform: NodeJS.Platform = process.platform,
	caseInsensitive: boolean = platform === 'win32',
) {
	return caseInsensitive ? a.toLowerCase() === b.toLowerCase() : a === b
}

export function isWithin(
	child: string,
	parent: string,
	platform: NodeJS.Platform = process.platform,
	caseInsensitive: boolean = platform === 'win32',
) {
	if (caseInsensitive) {
		child = child.toLowerCase()
		parent = parent.toLowerCase()
	}
	if (child === parent) return true
	const sep = platform === 'win32' ? win32.sep : posix.sep
	const prefix = parent.endsWith(sep) ? parent : `${parent}${sep}`
	return child.startsWith(prefix)
}

/** An example host folder for this machine, for error messages and help. */
export function examplePath(platform: NodeJS.Platform = process.platform) {
	return platform === 'win32' ? 'C:\\Users\\you\\project' : '/absolute/path'
}

function narrower(a: FsMode, b: FsMode): FsMode {
	return a === 'ro' || b === 'ro' ? 'ro' : 'rw'
}

/** Absolute, free of `.`/`..` segments, and resolved through symlinks. */
async function canonicalize(path: string): Promise<string> {
	path = plainPath(path)
	if (!isAbsolute(path)) {
		throw new FsAccessError('EINVAL', `${path} is not an absolute path.`)
	}
	if (hasDotSegments(path)) {
		throw new FsAccessError(
			'EINVAL',
			`${path} contains "." or ".." segments. Use the plain absolute path.`,
		)
	}
	return await realpath(normalize(path))
}

export async function readLocalPolicy(
	path: string = localPolicyPath(),
): Promise<LocalFsPolicy> {
	let text: string
	try {
		text = await readFile(path, 'utf8')
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			return { version: 1, fs: [] }
		}
		throw error
	}
	let parsed: unknown
	try {
		parsed = JSON.parse(text)
	} catch {
		throw new Error(
			`${path} is not valid JSON. Fix it or recreate it with \`kody context policy allow <path>\`.`,
		)
	}
	const fs = (parsed as { fs?: unknown })?.fs
	if (
		(parsed as { version?: unknown })?.version !== 1 ||
		!Array.isArray(fs) ||
		!fs.every(
			(rule) =>
				typeof rule?.path === 'string' &&
				isAbsolute(rule.path) &&
				isFsMode(rule.mode) &&
				(rule.name === undefined ||
					(typeof rule.name === 'string' && folderNamePattern.test(rule.name))),
		)
	) {
		throw new Error(
			`${path} must look like {"version":1,"fs":[{"path":${JSON.stringify(examplePath())},"mode":"ro"|"rw"}]}.`,
		)
	}
	const commands = (parsed as { commands?: unknown }).commands as
		| { enabled?: unknown; changedAt?: unknown }
		| undefined
	if (commands !== undefined && typeof commands?.enabled !== 'boolean') {
		throw new Error(
			`${path} has an invalid "commands" entry. Use \`kody context commands on|off\` to fix it.`,
		)
	}
	const autoUpdate = (parsed as { autoUpdate?: unknown }).autoUpdate as
		| { enabled?: unknown; changedAt?: unknown }
		| undefined
	if (autoUpdate !== undefined && typeof autoUpdate?.enabled !== 'boolean') {
		throw new Error(
			`${path} has an invalid "autoUpdate" entry. Use \`kody daemon auto-update on|off\` to fix it.`,
		)
	}
	const serviceEnv = normalizeServiceEnv(
		(parsed as { serviceEnv?: unknown }).serviceEnv,
	)
	if (serviceEnv === null) {
		throw new Error(
			`${path} has an invalid "serviceEnv" entry. Use \`kody daemon env set|unset\` to fix it.`,
		)
	}
	let capabilities: MachineCapabilitiesPolicy
	try {
		capabilities = parseMachineCapabilities(
			(parsed as { capabilities?: unknown }).capabilities,
		)
	} catch (error) {
		throw new Error(
			`${path} has an invalid "capabilities" entry: ${error instanceof Error ? error.message : String(error)}`,
		)
	}
	const hasCapabilities =
		capabilities.commands.length > 0 || capabilities.lan.length > 0
	const toggle = (value: { enabled?: unknown; changedAt?: unknown }) => ({
		enabled: value.enabled as boolean,
		...(typeof value.changedAt === 'string'
			? { changedAt: value.changedAt }
			: {}),
	})
	return {
		version: 1,
		fs: (fs as Array<FsRule>).map(({ path, mode, name }) => ({
			path,
			mode,
			...(name ? { name } : {}),
		})),
		...(commands ? { commands: toggle(commands) } : {}),
		...(autoUpdate ? { autoUpdate: toggle(autoUpdate) } : {}),
		...(serviceEnv ? { serviceEnv } : {}),
		...(hasCapabilities ? { capabilities } : {}),
	}
}

export async function setLocalAutoUpdateEnabled(input: {
	enabled: boolean
	policyPath?: string
}) {
	const policyPath = input.policyPath ?? localPolicyPath()
	const current = await readLocalPolicy(policyPath)
	const next: LocalFsPolicy = {
		...current,
		autoUpdate: { enabled: input.enabled, changedAt: new Date().toISOString() },
	}
	await writeLocalPolicy(policyPath, next)
	return next
}

/** Whether this machine's owner turned host commands on locally. */
export async function readLocalCommandsEnabled(
	path: string = localPolicyPath(),
) {
	return (await readLocalPolicy(path)).commands?.enabled === true
}

export async function setLocalCommandsEnabled(input: {
	enabled: boolean
	policyPath?: string
}) {
	const policyPath = input.policyPath ?? localPolicyPath()
	const current = await readLocalPolicy(policyPath)
	const next: LocalFsPolicy = {
		...current,
		commands: { enabled: input.enabled, changedAt: new Date().toISOString() },
	}
	await writeLocalPolicy(policyPath, next)
	return next
}

type CapabilityKind = 'command' | 'lan'

/** Adds or replaces one named command or local network definition. */
export async function setLocalCapability(input: {
	kind: CapabilityKind
	definition: MachineCommandDefinition | MachineLanDefinition
	policyPath?: string
}) {
	const policyPath = input.policyPath ?? localPolicyPath()
	const current = await readLocalPolicy(policyPath)
	const key = input.kind === 'command' ? 'commands' : 'lan'
	const capabilities = current.capabilities ?? { commands: [], lan: [] }
	const others = capabilities[key].filter(
		(entry) => entry.name !== input.definition.name,
	)
	const replaced = others.length !== capabilities[key].length
	const next: LocalFsPolicy = {
		...current,
		// Parsed as a whole, so a set the next read would refuse is never written.
		capabilities: parseMachineCapabilities({
			...capabilities,
			[key]: [...others, input.definition].sort((a, b) =>
				a.name.localeCompare(b.name),
			),
		}),
	}
	assertReportFits(next)
	await writeLocalPolicy(policyPath, next)
	return { policy: next, replaced }
}

export async function removeLocalCapability(input: {
	kind: CapabilityKind
	name: string
	policyPath?: string
}) {
	const policyPath = input.policyPath ?? localPolicyPath()
	const current = await readLocalPolicy(policyPath)
	const key = input.kind === 'command' ? 'commands' : 'lan'
	const capabilities = current.capabilities ?? { commands: [], lan: [] }
	const kept = capabilities[key].filter((entry) => entry.name !== input.name)
	const removed = kept.length !== capabilities[key].length
	const next: LocalFsPolicy = {
		...current,
		capabilities: { ...capabilities, [key]: kept },
	}
	if (removed) await writeLocalPolicy(policyPath, next)
	return { policy: next, removed }
}

export async function writeLocalPolicy(path: string, policy: LocalFsPolicy) {
	await mkdir(dirname(path), { recursive: true, mode: 0o700 })
	const temp = `${path}.${process.pid}.tmp`
	await writeFile(temp, `${JSON.stringify(policy, null, 2)}\n`, {
		mode: 0o600,
	})
	await rename(temp, path)
}

/** Adds or replaces one rule, stored as its canonical (realpath) form. */
/** The canonical form `kody context policy allow` stores for `path`. */
export async function canonicalHostPath(path: string) {
	return await canonicalize(path).catch((error) => {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			throw new Error(`${path} does not exist on this machine.`)
		}
		throw error
	})
}

export async function allowLocalPath(input: {
	path: string
	mode: FsMode
	policyPath?: string
}) {
	const policyPath = input.policyPath ?? localPolicyPath()
	const canonical = await canonicalHostPath(input.path)
	const policy = await readLocalPolicy(policyPath)
	// Names are saved before the new folder joins, so it cannot change them.
	const names = folderCapabilityNames(policy.fs)
	const named = policy.fs.map((rule, index) => ({
		...rule,
		name: names[index] as string,
	}))
	const previous = named.find((rule) => samePath(rule.path, canonical))
	const kept = named.filter((rule) => rule !== previous)
	const added = {
		path: canonical,
		mode: input.mode,
		name:
			previous?.name ??
			(folderCapabilityNames([
				...kept,
				{ path: canonical, mode: input.mode },
			]).at(-1) as string),
	}
	const fs = [...kept, added].sort((a, b) => a.path.localeCompare(b.path))
	const next: LocalFsPolicy = { ...policy, fs }
	assertReportFits(next)
	await writeLocalPolicy(policyPath, next)
	return { policy: next, added }
}

export async function removeLocalPath(input: {
	path: string
	policyPath?: string
}) {
	const policyPath = input.policyPath ?? localPolicyPath()
	const policy = await readLocalPolicy(policyPath)
	const canonical = await canonicalize(input.path).catch(() => input.path)
	const fs = policy.fs.filter(
		(rule) =>
			!samePath(rule.path, canonical) && !samePath(rule.path, input.path),
	)
	const removed = fs.length !== policy.fs.length
	const next: LocalFsPolicy = { ...policy, fs }
	if (removed) await writeLocalPolicy(policyPath, next)
	return { policy: next, removed }
}

const folderNamePattern = /^[a-z0-9][a-z0-9_-]{0,62}$/

function folderSlug(path: string) {
	const slug = basename(plainPath(path))
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, '-')
		.replace(/^[-_]+/, '')
		.slice(0, 50)
		.replace(/-+$/, '')
	return slug || 'folder'
}

/**
 * The name Kody knows each allowed folder by: the one saved with the rule,
 * else the folder's own name in lowercase, with a hash of the path added when
 * another folder has that name. It never depends on the order of the rules,
 * and `policy allow` saves every name, so a later folder cannot take one over.
 */
export function folderCapabilityNames(
	policy: ReadonlyArray<FsRule>,
): Array<string> {
	const names = policy.map((rule, index) =>
		rule.name && policy.findIndex((other) => other.name === rule.name) === index
			? rule.name
			: null,
	)
	const taken = new Set(names.filter((name) => name !== null))
	const slugs = policy.map((rule) => folderSlug(rule.path))
	const unnamed = policy
		.map((_, index) => index)
		.filter((index) => names[index] === null)
		.sort((a, b) =>
			(policy[a] as FsRule).path < (policy[b] as FsRule).path ? -1 : 1,
		)
	for (const index of unnamed) {
		const slug = slugs[index] as string
		const shared = unnamed.some(
			(other) => other !== index && slugs[other] === slug,
		)
		let name = slug
		// A hashed name can equal another folder's own name, so hash again.
		for (let attempt = 0; shared || taken.has(name); attempt += 1) {
			name = `${slug}-${createHash('sha256')
				.update(
					`${(policy[index] as FsRule).path}${attempt ? `\0${attempt}` : ''}`,
				)
				.digest('hex')
				.slice(0, 8)}`
			if (!taken.has(name)) break
		}
		taken.add(name)
		names[index] = name
	}
	return names as Array<string>
}

// Kody refuses a report of more entries than this (folders count too).
const maxReportedEntries = 100

function assertReportFits(policy: LocalFsPolicy) {
	const count =
		policy.fs.length +
		(policy.capabilities?.commands.length ?? 0) +
		(policy.capabilities?.lan.length ?? 0)
	if (count > maxReportedEntries) {
		throw new Error(
			`A machine can have at most ${maxReportedEntries} host folders, named commands and local network destinations together. Remove one first.`,
		)
	}
}

/**
 * A folder is mounted only where both layers allow it, at the narrower mode.
 * Both sides are canonicalized, so a symlinked grant path is judged by where
 * it really points.
 */
export async function effectiveFs(
	grant: ReadonlyArray<{ path: string; mode: string }>,
	policy: ReadonlyArray<FsRule>,
	denylist: ReadonlyArray<string> = credentialDenylist(),
): Promise<EffectiveFs> {
	const denied = await deniedRoots(denylist)
	const names = folderCapabilityNames(policy)
	// A missing read-only rule can narrow an existing writable mount, but
	// must never create a new mount or grant access on its own.
	const missingReadOnly = new Set<string>()
	async function rememberRestriction(path: string) {
		const plain = plainPath(path)
		if (isAbsolute(plain) && !hasDotSegments(plain)) {
			missingReadOnly.add(await resolveExisting(normalize(plain), true))
		}
	}
	const rules: Array<FsMount> = []
	for (const [index, rule] of policy.entries()) {
		const path = await canonicalize(rule.path).catch(() => null)
		if (path)
			rules.push({ path, mode: rule.mode, name: names[index] as string })
		else if (rule.mode === 'ro') await rememberRestriction(rule.path)
	}
	const mounts = new Map<string, FsMode>()
	const refused: Array<FsRefusal> = []
	const grantRoots = new Set<string>()
	for (const entry of grant) {
		const mode: FsMode = entry.mode === 'rw' ? 'rw' : 'ro'
		const grantPath = plainPath(entry.path)
		if (!isAbsolute(grantPath) || hasDotSegments(grantPath)) {
			refused.push({
				path: entry.path,
				layer: 'server_grant',
				reason: 'grant paths must be plain absolute paths',
			})
			continue
		}
		grantRoots.add(normalize(grantPath))
		const path = await realpath(grantPath).catch(() => null)
		if (!path) {
			if (mode === 'ro') await rememberRestriction(grantPath)
			refused.push({
				path: entry.path,
				layer: 'local_policy',
				reason: 'it does not exist on this machine',
			})
			continue
		}
		grantRoots.add(path)
		let matched = false
		for (const rule of rules) {
			const overlap = isWithin(path, rule.path)
				? path
				: isWithin(rule.path, path)
					? rule.path
					: null
			if (!overlap) continue
			matched = true
			const next = narrower(mode, rule.mode)
			const current = mounts.get(overlap)
			mounts.set(overlap, current === 'rw' ? 'rw' : next)
		}
		if (!matched) {
			refused.push({
				path: entry.path,
				layer: 'local_policy',
				reason: "this machine's local policy does not allow it",
			})
		}
	}
	for (const restriction of missingReadOnly) {
		if ([...mounts.keys()].some((root) => isWithin(restriction, root)))
			mounts.set(restriction, 'ro')
	}
	for (const path of mounts.keys()) {
		if (!isDeniedPath(path, denied)) continue
		mounts.delete(path)
		refused.push({
			path,
			layer: 'credential_denylist',
			reason: 'it holds credentials and is never shared with runs',
		})
	}
	return {
		mounts: [...mounts]
			.map(([path, mode]) => ({
				path,
				mode,
				// The deepest allowed folder the mount sits in.
				name: rules
					.filter((rule) => isWithin(path, rule.path))
					.sort((a, b) => b.path.length - a.path.length)[0]?.name as string,
			}))
			.sort((a, b) => a.path.localeCompare(b.path)),
		refused,
		grantRoots: [...grantRoots].sort(),
		denied,
	}
}

/** Resolves through symlinks for the deepest existing ancestor of `path`. */
async function resolveExisting(
	path: string,
	followFinal: boolean,
	depth = 0,
): Promise<string> {
	if (!followFinal) {
		const parent = dirname(path)
		if (parent === path) return path
		return join(await resolveExisting(parent, true), basename(path))
	}
	try {
		return await realpath(path)
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code
		if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
		const parent = dirname(path)
		if (parent === path) return path
		const resolvedParent = await resolveExisting(parent, true)
		const entry = join(resolvedParent, basename(path))
		// A dangling symlink: writes would follow it, so resolve where it points.
		const link = await lstat(entry).catch(() => null)
		if (link?.isSymbolicLink()) {
			if (depth >= 40) {
				throw new FsAccessError('EACCES', `Too many symlinks at ${path}.`)
			}
			const target = plainPath(await readlink(entry))
			return await resolveExisting(
				isAbsolute(target) ? target : join(resolvedParent, target),
				true,
				depth + 1,
			)
		}
		return entry
	}
}

export function deepestMount<T extends Pick<FsMount, 'path' | 'mode'>>(
	mounts: ReadonlyArray<T>,
	path: string,
	platform: NodeJS.Platform = process.platform,
) {
	return mounts
		.filter((candidate) => isWithin(path, candidate.path, platform))
		.sort((a, b) => b.path.length - a.path.length)[0]
}

/**
 * Maps a path the run asked for to the host path it may use, or throws an
 * error naming the layer (server grant or local policy) that refused it.
 */
export async function resolveHostPath(
	effective: EffectiveFs,
	path: string,
	access: 'read' | 'write',
	options: { followFinal?: boolean; allowMountRoot?: boolean } = {},
) {
	if (typeof path !== 'string' || !isAbsolute(plainPath(path))) {
		throw new FsAccessError(
			'EINVAL',
			`Execution context host folders need absolute paths like ${examplePath()} (got ${String(path)}).`,
		)
	}
	const lexical = normalize(plainPath(path))
	const real = await resolveExisting(lexical, options.followFinal ?? true)
	if (
		isDeniedPath(lexical, effective.denied) ||
		isDeniedPath(real, effective.denied)
	) {
		throw new FsAccessError('EACCES', deniedMessage(path))
	}
	const mount = deepestMount(effective.mounts, real)
	if (!mount) {
		const granted = effective.grantRoots.some(
			(root) => isWithin(lexical, root) || isWithin(real, root),
		)
		throw new FsAccessError(
			'EACCES',
			granted
				? `${path} is in this execution context's server grant, but this machine's local policy does not allow it. The machine owner can allow it with \`kody context policy allow <folder> --mode ro|rw\`.`
				: `${path} is outside this execution context's server grant (grant.fs). Someone with Contribute or Manage on the context can add the folder with \`kody context grant allow <folder> --mode ro|rw\` (or executionContextUpdate grant.fs); the machine's local policy must also allow it.`,
		)
	}
	if (
		access === 'write' &&
		!options.allowMountRoot &&
		(containsDeniedPath(lexical, effective.denied) ||
			containsDeniedPath(real, effective.denied))
	) {
		throw new FsAccessError('EACCES', containsDeniedMessage(path))
	}
	const denyCaseInsensitive = isDenyCaseInsensitive(process.platform)
	await effective.authorize?.(mount)
	if (access === 'write') {
		// Moving or removing a folder also takes every allowed folder inside it.
		for (const inner of effective.mounts) {
			if (
				inner !== mount &&
				(isWithin(inner.path, lexical, process.platform, denyCaseInsensitive) ||
					isWithin(inner.path, real, process.platform, denyCaseInsensitive))
			) {
				await effective.authorize?.(inner)
			}
		}
	}
	if (access === 'write') {
		const roMount =
			(mount.mode === 'ro' ? mount : undefined) ??
			isInsideReadOnlyMount(lexical, effective.mounts) ??
			isInsideReadOnlyMount(real, effective.mounts)
		if (roMount) {
			throw new FsAccessError(
				'EROFS',
				`${path} is read-only in this execution context: ${roMount.path} is mounted ro (the narrower of the server grant and this machine's local policy).`,
			)
		}
	}
	if (access === 'write' && !options.allowMountRoot) {
		const roChild =
			containsReadOnlyMount(lexical, effective.mounts) ??
			containsReadOnlyMount(real, effective.mounts)
		if (roChild) {
			throw new FsAccessError(
				'EROFS',
				`${path} contains a read-only mount (${roChild.path}), so runs cannot remove, rename, or replace it.`,
			)
		}
	}
	if (
		access === 'write' &&
		!options.allowMountRoot &&
		samePath(real, mount.path, process.platform, denyCaseInsensitive)
	) {
		throw new FsAccessError(
			'EACCES',
			`${path} is the root of a host folder mount and cannot be removed or renamed from a run.`,
		)
	}
	return real
}

export function fsFeatures(effective: EffectiveFs) {
	return effective.mounts.length > 0 ? ['fs'] : []
}
