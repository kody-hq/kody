import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cliName } from './defaults.js'
import { readPackageVersion } from './package-info.js'
import { cliConfigDir } from './store.js'

declare const KODY_CLI_BUILT_AT: string | undefined

function readInstallId(dir: string) {
	const path = join(dir, 'client-install-id')
	try {
		mkdirSync(dir, { recursive: true, mode: 0o700 })
		writeFileSync(path, randomUUID(), { flag: 'wx', mode: 0o600 })
	} catch {
		// Another process may already have created it, or storage is unavailable.
	}
	try {
		const id = readFileSync(path, 'utf8')
		if (
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
				id,
			)
		)
			return id
	} catch {
		// A missing or unreadable ID must not prevent a request.
	}
}

export function cliApiHeaders(
	env = process.env,
	configDir?: string,
): Record<string, string> {
	const version = readPackageVersion()
	const builtAt =
		typeof KODY_CLI_BUILT_AT === 'string' ? KODY_CLI_BUILT_AT : undefined
	const installId =
		env.KODY_TELEMETRY === '0' || env.DO_NOT_TRACK === '1'
			? undefined
			: readInstallId(configDir ?? cliConfigDir())
	return {
		'user-agent': `${cliName}/${version}`,
		'x-kody-client': 'cli',
		'x-kody-client-version': version,
		'x-kody-client-platform': `${process.platform}/${process.arch}/node${process.versions.node.split('.')[0]}`,
		...(builtAt ? { 'x-kody-client-built-at': builtAt } : {}),
		...(installId ? { 'x-kody-client-install-id': installId } : {}),
	}
}
