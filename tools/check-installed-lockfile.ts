import { readFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { parseAllDocuments } from 'yaml'
import { isExecutedDirectly } from './node-runtime.ts'

const defaultWantedLockfilePath = 'pnpm-lock.yaml'
/** pnpm records the lockfile it last installed here. */
const defaultInstalledLockfilePath = 'node_modules/.pnpm/lock.yaml'

const comparedSections = [
	'lockfileVersion',
	'settings',
	'catalogs',
	'overrides',
	'patchedDependencies',
	'importers',
	'packages',
	'snapshots',
] as const

/**
 * `pnpm-lock.yaml` can start with an env document (the pinned pnpm version)
 * before the dependency lockfile. The dependency lockfile is always last.
 */
export function parseDependencyLockfile(text: string) {
	const documents = parseAllDocuments(text)
	const last = Array.isArray(documents) ? documents.at(-1) : undefined
	const value: unknown = last?.toJS()
	if (!value || typeof value !== 'object') {
		throw new Error('Lockfile has no dependency document.')
	}
	return value as Record<string, unknown>
}

/**
 * Compare the lockfile pnpm installed against `pnpm-lock.yaml`. Patch hashes
 * live in the lockfile, so a new or edited `patches/*.patch` also shows up as
 * a difference until the next install.
 */
export function inspectInstalledLockfile(input: {
	wanted: string
	installed: string | null
}) {
	if (input.installed === null) {
		return {
			ok: false,
			detail:
				'node_modules was not installed by pnpm (no node_modules/.pnpm/lock.yaml). Run `pnpm install`.',
		}
	}
	const wanted = parseDependencyLockfile(input.wanted)
	const installed = parseDependencyLockfile(input.installed)
	const stale = comparedSections.filter(
		(section) => !isDeepStrictEqual(wanted[section], installed[section]),
	)
	if (stale.length === 0) {
		return {
			ok: true,
			detail: 'installed dependencies match pnpm-lock.yaml',
		}
	}
	return {
		ok: false,
		detail: `Installed dependencies do not match pnpm-lock.yaml (${stale.join(', ')} differ). Run \`pnpm install\`.`,
	}
}

export async function checkInstalledLockfile(
	wantedLockfilePath = defaultWantedLockfilePath,
	installedLockfilePath = defaultInstalledLockfilePath,
) {
	const wanted = await readFile(wantedLockfilePath, 'utf8')
	let installed: string | null
	try {
		installed = await readFile(installedLockfilePath, 'utf8')
	} catch {
		installed = null
	}
	return inspectInstalledLockfile({ wanted, installed })
}

if (isExecutedDirectly(import.meta.url)) {
	const result = await checkInstalledLockfile()
	if (!result.ok) {
		console.error(result.detail)
		process.exitCode = 1
	}
}
