import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'

export async function canApplyDependencyPatch(
	patchPath: string,
	{ cwd, reverse }: { cwd?: string; reverse: boolean },
) {
	const patch = (await readFile(patchPath, 'utf8')).replaceAll('\r\n', '\n')
	const result = spawnSync(
		'git',
		['apply', '--check', ...(reverse ? ['--reverse'] : []), '-'],
		{ cwd, input: patch, encoding: 'utf8' },
	)
	if (result.error) throw result.error
	if (result.status === 0) return true
	if (result.status === 1) return false
	throw new Error(`Could not check ${patchPath}: ${result.stderr.trim()}`)
}
