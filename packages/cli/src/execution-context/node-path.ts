import { execFile } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import { promisify } from 'node:util'

/**
 * Which `node` a background service starts. `process.execPath` is the resolved
 * binary, and version managers put that in a folder named after the version
 * (Homebrew's Cellar, fnm, mise), which their next upgrade deletes. Each keeps
 * a stable alias that follows the upgrade, so the service starts that instead.
 */

export type NodePathOptions = {
	env?: NodeJS.ProcessEnv
	platform?: NodeJS.Platform
	exists?: (path: string) => boolean
	realpath?: (path: string) => string | null
}

function realpathOrNull(path: string) {
	try {
		return realpathSync(path)
	} catch {
		return null
	}
}

/** Aliases a version manager keeps pointing at its current `node`. */
export function stableNodeAliases(nodePath: string) {
	const brew = /^(.*)\/Cellar\/([^/]+)\/[^/]+\/bin\/(node)$/.exec(nodePath)
	if (brew) {
		// The formula's opt link keeps node@22 on 22; <prefix>/bin is the linked formula.
		return [
			`${brew[1]}/opt/${brew[2]}/bin/${brew[3]}`,
			`${brew[1]}/bin/${brew[3]}`,
		]
	}
	const fnm = /^(.*)\/node-versions\/[^/]+\/installation\/bin\/node$/.exec(
		nodePath,
	)
	if (fnm) return [`${fnm[1]}/aliases/default/bin/node`]
	const mise = /^(.*\/installs\/node)\/(\d+)\.\d+\.\d+\/bin\/node$/.exec(
		nodePath,
	)
	if (mise) return [`${mise[1]}/${mise[2]}/bin/node`]
	return []
}

function usualNodePaths(platform: NodeJS.Platform) {
	return platform === 'win32'
		? []
		: ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node']
}

function pathNodes(options: NodePathOptions) {
	const platform = options.platform ?? process.platform
	const env = options.env ?? process.env
	const path = platform === 'win32' ? win32 : posix
	const bin = platform === 'win32' ? 'node.exe' : 'node'
	return (env.PATH ?? env.Path ?? '')
		.split(path.delimiter)
		.filter((dir) => dir && path.isAbsolute(dir))
		.map((dir) => path.join(dir, bin))
}

/**
 * The path a service should start for the `node` at `nodePath`: a stable
 * alias that resolves to the same binary, else `nodePath` (nvm, volta and
 * asdf have no such alias: their shims pick a version per folder; nvm-windows
 * runs through its stable symlink folder already). PATH is not searched, and
 * fnm's per-shell links resolve to the install: both are gone after a reboot.
 */
export function stableNodePath(
	nodePath: string,
	options: NodePathOptions = {},
) {
	const exists = options.exists ?? existsSync
	const realpath = options.realpath ?? realpathOrNull
	const real = realpath(nodePath)
	if (!real) return nodePath
	const candidates = [
		...stableNodeAliases(nodePath),
		...(real === nodePath ? [] : stableNodeAliases(real)),
		...usualNodePaths(options.platform ?? process.platform),
	]
	for (const candidate of candidates) {
		if (exists(candidate) && realpath(candidate) === real) return candidate
	}
	return nodePath.split(/[\\/]/).includes('fnm_multishells') ? real : nodePath
}

/**
 * A `node` that still exists: `nodePath`, then its stable aliases, PATH, and
 * the usual install folders. The one that answers may be another Node.js
 * version, so callers check it against the CLI's supported range.
 */
export function workingNodePath(
	nodePath: string = process.execPath,
	options: NodePathOptions = {},
) {
	const exists = options.exists ?? existsSync
	const candidates = [
		nodePath,
		...stableNodeAliases(nodePath),
		...pathNodes(options),
		...usualNodePaths(options.platform ?? process.platform),
	]
	return candidates.find((candidate) => exists(candidate)) ?? null
}

/**
 * `node --version` without the `v`, or null when it does not run. Asked even
 * for this process's own path: a link there may point at another version now.
 */
export async function nodeVersionOf(nodePath: string) {
	try {
		const { stdout } = await promisify(execFile)(nodePath, ['--version'], {
			timeout: 15_000,
			windowsHide: true,
		})
		return /^v?(\d+\.\d+\.\d+\S*)/.exec(stdout.trim())?.[1] ?? null
	} catch {
		return null
	}
}

export const nodeUpgradeHint =
	'a Node.js upgrade removes the old version folder'
