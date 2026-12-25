/**
 * Keep the supported Node and pnpm versions honest.
 *
 * Two guards:
 * - Runtime: root `package.json` declares the Node floor in
 *   `devEngines.runtime` (node, `onFail: "error"`) and `engines.node` with the
 *   same range, so pnpm stops on an older Node (for example Node 22 or 24
 *   ahead of Node 26 on `PATH`). The Node running this check, `.nvmrc`, and
 *   every `actions/setup-node` `node-version` in `.github` must satisfy that
 *   range.
 * - Package manager: root `package.json` pins an exact pnpm in
 *   `packageManager` inside the `devEngines.packageManager` range (pnpm,
 *   `onFail: "error"`), and the env document at the top of `pnpm-lock.yaml`
 *   records the same version. pnpm switches to the version the lockfile pins,
 *   so a stale pin there would install with a different pnpm than CI.
 *
 * Usage: node tools/check-package-manager-floor.ts
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import semver from 'semver'
import { parseAllDocuments } from 'yaml'
import { isExecutedDirectly } from './node-runtime.ts'

type RootPackageJson = {
	packageManager?: unknown
	engines?: {
		node?: unknown
	}
	devEngines?: {
		runtime?: unknown
		packageManager?: unknown
	}
}

export type PnpmPin = {
	/** `devEngines.packageManager.version`, for example `>=12.30.1`. */
	range: string
	/** Version from `packageManager` (`pnpm@<version>`). */
	pinned: string
}

export type PnpmPinResult =
	| { ok: true; pnpm: PnpmPin }
	| { ok: false; errors: Array<string> }

const fixHint =
	'Declare it in root package.json as "devEngines": { "packageManager": { "name": "pnpm", "version": ">=<floor>", "onFail": "error" } }.'

export type NodeFloorInput = {
	/** `process.version` of the Node running the check. */
	currentNode: string
	/** Contents of `.nvmrc`, or `null` when the file is absent. */
	nvmrc: string | null
	/** `node-version` values from `actions/setup-node` steps in `.github`. */
	setupNodeVersions: Array<{ file: string; version: string }>
}

export type NodeFloorResult =
	| { ok: true; range: string }
	| { ok: false; errors: Array<string> }

const runtimeFixHint =
	'Declare it in root package.json as "devEngines": { "runtime": { "name": "node", "version": ">=<floor>", "onFail": "error" } }.'

const nodePathHint =
	'Put Node 26 first on PATH (for nvm: `nvm install 26 && nvm use 26`, or `export PATH="$NVM_DIR/versions/node/$(nvm version 26)/bin:$PATH"`) and rerun.'

function satisfiesNodeRange(version: string, range: string) {
	const coerced = semver.coerce(version.trim())
	return coerced ? semver.satisfies(coerced, range) : false
}

export function readNodeFloor(
	pkg: RootPackageJson,
	input: NodeFloorInput,
): NodeFloorResult {
	const errors: Array<string> = []
	const declared = pkg.devEngines?.runtime
	let range: string | undefined
	if (!declared || typeof declared !== 'object' || Array.isArray(declared)) {
		errors.push(
			`devEngines.runtime is missing or not a single object. ${runtimeFixHint}`,
		)
	} else {
		const entry = declared as Record<string, unknown>
		if (entry.name !== 'node') {
			errors.push(
				`devEngines.runtime.name must be "node" (found ${JSON.stringify(entry.name)}).`,
			)
		}
		if (entry.onFail !== 'error') {
			errors.push(
				`devEngines.runtime.onFail must be "error" so an unsupported Node stops before it runs repo scripts (found ${JSON.stringify(entry.onFail)}).`,
			)
		}
		if (
			typeof entry.version !== 'string' ||
			!semver.validRange(entry.version) ||
			!semver.minVersion(entry.version)
		) {
			errors.push(
				`devEngines.runtime.version must be a semver range with a minimum (found ${JSON.stringify(entry.version)}).`,
			)
		} else {
			range = entry.version
		}
	}

	if (range && pkg.engines?.node !== range) {
		errors.push(
			`engines.node must match devEngines.runtime.version ${range} (found ${JSON.stringify(pkg.engines?.node)}). Move them together.`,
		)
	}
	if (!range) return { ok: false, errors }

	if (!satisfiesNodeRange(input.currentNode, range)) {
		errors.push(
			`This check ran on Node ${input.currentNode}, outside devEngines.runtime.version ${range}. ${nodePathHint}`,
		)
	}
	if (input.nvmrc !== null && !satisfiesNodeRange(input.nvmrc, range)) {
		errors.push(
			`.nvmrc (${JSON.stringify(input.nvmrc.trim())}) is outside devEngines.runtime.version ${range}.`,
		)
	}
	for (const { file, version } of input.setupNodeVersions) {
		if (!satisfiesNodeRange(version, range)) {
			errors.push(
				`${file} sets up Node ${version}, outside devEngines.runtime.version ${range}.`,
			)
		}
	}

	return errors.length > 0 ? { ok: false, errors } : { ok: true, range }
}

/**
 * `node-version:` values in workflow and composite action YAML. Expressions
 * (`${{ ... }}`) are skipped since they are only known at run time.
 */
export function setupNodeVersionsIn(file: string, yaml: string) {
	const versions: Array<{ file: string; version: string }> = []
	for (const match of yaml.matchAll(
		/^\s*node-version:\s*['"]?([^'"\s#]+)['"]?/gm,
	)) {
		const version = match[1]
		if (!version || version.startsWith('${{')) continue
		versions.push({ file, version })
	}
	return versions
}

function listYamlFiles(dir: string): Array<string> {
	if (!existsSync(dir)) return []
	const files: Array<string> = []
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const entryPath = path.join(dir, entry.name)
		if (entry.isDirectory()) files.push(...listYamlFiles(entryPath))
		else if (/\.ya?ml$/.test(entry.name)) files.push(entryPath)
	}
	return files.toSorted()
}

function readNodeFloorInput(repoRoot: string): NodeFloorInput {
	const nvmrcPath = path.join(repoRoot, '.nvmrc')
	return {
		currentNode: process.version,
		nvmrc: existsSync(nvmrcPath) ? readFileSync(nvmrcPath, 'utf8') : null,
		setupNodeVersions: listYamlFiles(path.join(repoRoot, '.github')).flatMap(
			(file) =>
				setupNodeVersionsIn(
					path.relative(repoRoot, file).split(path.sep).join('/'),
					readFileSync(file, 'utf8'),
				),
		),
	}
}

/** The pnpm version the env document of `pnpm-lock.yaml` pins, if any. */
export function lockfilePnpmVersion(lockfileText: string) {
	const [first] = parseAllDocuments(lockfileText)
	const env = first?.toJS() as
		| {
				importers?: Record<
					string,
					{ packageManagerDependencies?: Record<string, { version?: string }> }
				>
		  }
		| undefined
	return env?.importers?.['.']?.packageManagerDependencies?.pnpm?.version
}

export function readPnpmPin(
	pkg: RootPackageJson,
	lockfileText: string | null,
): PnpmPinResult {
	const errors: Array<string> = []
	const declared = pkg.devEngines?.packageManager
	let range: string | undefined
	if (!declared || typeof declared !== 'object' || Array.isArray(declared)) {
		errors.push(
			`devEngines.packageManager is missing or not a single object. ${fixHint}`,
		)
	} else {
		const entry = declared as Record<string, unknown>
		if (entry.name !== 'pnpm') {
			errors.push(
				`devEngines.packageManager.name must be "pnpm" (found ${JSON.stringify(entry.name)}).`,
			)
		}
		if (entry.onFail !== 'error') {
			errors.push(
				`devEngines.packageManager.onFail must be "error" so another package manager stops before it installs without pnpm-lock.yaml (found ${JSON.stringify(entry.onFail)}).`,
			)
		}
		if (
			typeof entry.version !== 'string' ||
			!semver.validRange(entry.version)
		) {
			errors.push(
				`devEngines.packageManager.version must be a semver range (found ${JSON.stringify(entry.version)}).`,
			)
		} else {
			range = entry.version
		}
	}

	const pinnedMatch =
		typeof pkg.packageManager === 'string'
			? /^pnpm@(\d+\.\d+\.\d+)$/.exec(pkg.packageManager)
			: null
	const pinned = pinnedMatch?.[1]
	if (!pinned) {
		errors.push(
			`packageManager must pin an exact pnpm version like "pnpm@12.30.1" (found ${JSON.stringify(pkg.packageManager)}).`,
		)
	}
	if (range && pinned && !semver.satisfies(pinned, range)) {
		errors.push(
			`packageManager pnpm@${pinned} is outside devEngines.packageManager.version ${range}. Move them together.`,
		)
	}
	if (pinned && lockfileText !== null) {
		const locked = lockfilePnpmVersion(lockfileText)
		if (locked !== pinned) {
			errors.push(
				`pnpm-lock.yaml pins pnpm ${JSON.stringify(locked ?? null)}, not packageManager pnpm@${pinned}. Run \`pnpm install\` with pnpm ${pinned}.`,
			)
		}
	}

	if (errors.length > 0 || !range || !pinned) {
		return { ok: false, errors }
	}
	return { ok: true, pnpm: { range, pinned } }
}

async function main() {
	const pkg = JSON.parse(
		await readFile('package.json', 'utf8'),
	) as RootPackageJson
	const lockfileText = existsSync('pnpm-lock.yaml')
		? await readFile('pnpm-lock.yaml', 'utf8')
		: null
	const nodeResult = readNodeFloor(pkg, readNodeFloorInput(process.cwd()))
	const pnpmResult = readPnpmPin(pkg, lockfileText)
	const errors = [
		...(nodeResult.ok ? [] : nodeResult.errors),
		...(pnpmResult.ok ? [] : pnpmResult.errors),
	]
	if (errors.length > 0 || !nodeResult.ok || !pnpmResult.ok) {
		for (const error of errors) console.error(error)
		process.exitCode = 1
		return
	}
	console.log(
		`node-floor: devEngines node ${nodeResult.range} (running ${process.version}; .nvmrc and setup-node agree).`,
	)
	console.log(
		`package-manager-floor: devEngines pnpm ${pnpmResult.pnpm.range}, pinned pnpm@${pnpmResult.pnpm.pinned} (pnpm-lock.yaml agrees).`,
	)
}

if (isExecutedDirectly(import.meta.url)) {
	await main()
}
