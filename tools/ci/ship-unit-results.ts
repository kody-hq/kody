import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isShipTest, stagedScope } from './ship-evidence.ts'

// A worktree-local hint for the unit selector. Never a full-suite result,
// a GitHub credential, or an input to the release verdict.
const runtime = [process.version, process.platform, process.arch].join('/')
function git(cwd: string, ...args: Array<string>) {
	return execFileSync('git', args, {
		cwd,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
	}).trim()
}

function resultFile(cwd: string) {
	return join(
		git(cwd, 'rev-parse', '--absolute-git-dir'),
		'ship-unit-results.json',
	)
}

export function startCheck(cwd: string) {
	const file = resultFile(cwd)
	// A failed or interrupted retry must not leave the previous pass in place.
	writeFileSync(file, '', { mode: 0o600 })
	return ({
		base,
		tree,
		tests,
	}: {
		base: string
		tree: string
		tests: Array<string>
	}) => {
		if (tests.length)
			writeFileSync(file, JSON.stringify({ base, tree, tests, runtime }))
	}
}

export function checkedUnitTests(
	cwd: string,
	pushedTree: string | null,
	env = process.env,
): Set<string> {
	if (
		pushedTree &&
		env.GITHUB_ACTIONS !== 'true' &&
		env.VALIDATE_NO_CACHE !== 'true' &&
		!env.NX_SKIP_NX_CACHE
	) {
		try {
			const result = JSON.parse(readFileSync(resultFile(cwd), 'utf8'))
			if (
				result.runtime === runtime &&
				result.tree === pushedTree &&
				Array.isArray(result.tests) &&
				result.tests.every(
					(value: unknown) =>
						typeof value === 'string' &&
						isShipTest(value) &&
						!value.endsWith('.spec.ts'),
				) &&
				git(cwd, 'rev-parse', 'HEAD^{tree}') === pushedTree &&
				git(cwd, 'rev-parse', '--verify', 'origin/main^{commit}') ===
					result.base
			) {
				const current = stagedScope(cwd, result.base)
				if (current.eligible && current.tree === pushedTree)
					return new Set<string>(result.tests)
			}
		} catch {
			// Missing or invalid results leave every selected file in the run.
		}
	}
	return new Set()
}
