import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { envWithNodeHeapFloor, isExecutedDirectly } from './node-runtime.ts'

export type TscRunResult = {
	status: number
	env: NodeJS.ProcessEnv
}

// Typechecks run on native TypeScript 7 (`typescript-native`). The repo's own
// compiler API users (checks, state machine generator) still import
// `typescript` 6: 7 replaced that API. Both packages ship a `tsc` bin, so
// resolve the package instead of trusting `node_modules/.bin/tsc`. Running the
// JS entry with node also avoids the Windows `tsc.cmd` shim.
function resolveTscEntry() {
	const require = createRequire(import.meta.url)
	const packageJsonPath = require.resolve('typescript-native/package.json')
	const { bin } = require(packageJsonPath) as { bin: { tsc: string } }
	return join(dirname(packageJsonPath), bin.tsc)
}

/**
 * Spawn `tsc` with the same heap floor as `tools/run-nx.ts` and git hooks.
 * `pnpm run typecheck:start` used to inherit Node's ~2GB default and OOM
 * during parallel `validate` on 16GB Cloud Agent VMs.
 */
export function spawnTsc(
	args: ReadonlyArray<string>,
	env: NodeJS.ProcessEnv = process.env,
): Promise<TscRunResult> {
	const childEnv = envWithNodeHeapFloor(env)
	const inherit = isExecutedDirectly(import.meta.url)
	return new Promise((resolve) => {
		const child = spawn(process.execPath, [resolveTscEntry(), ...args], {
			env: childEnv,
			stdio: inherit ? 'inherit' : 'ignore',
		})
		child.once('error', () => {
			resolve({ status: 1, env: childEnv })
		})
		child.once('exit', (code) => {
			resolve({ status: code ?? 1, env: childEnv })
		})
	})
}

if (isExecutedDirectly(import.meta.url)) {
	const result = await spawnTsc(process.argv.slice(2))
	process.exit(result.status)
}
