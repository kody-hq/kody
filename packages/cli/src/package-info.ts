import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

function packageMetadata(): { version?: string; kodyBuiltAt?: string } {
	try {
		return require('../package.json')
	} catch {
		return {}
	}
}

export function readPackageBuiltAt(): string | undefined {
	const { kodyBuiltAt } = packageMetadata()
	return typeof kodyBuiltAt === 'string' ? kodyBuiltAt : undefined
}

/**
 * Running package version from this package's `package.json` (same source for
 * `kody --version` and the `kody --help` header). Falls back only when the
 * adjacent package.json cannot be read (broken installs).
 */
export function readPackageVersion(): string {
	const { version } = packageMetadata()
	return typeof version === 'string' && version.trim()
		? version.trim()
		: '0.0.0'
}
