import { spawnSync } from 'node:child_process'
import { resolvePnpmCommand } from './node-runtime.ts'

// `CI=1 pnpm run ...` breaks under cmd.exe, the default script shell on Windows.
for (const script of ['test:node', 'test:workers']) {
	const result = spawnSync(resolvePnpmCommand(), ['run', script], {
		stdio: 'inherit',
		env: { ...process.env, CI: '1' },
		// Node refuses to spawn a `pnpm.cmd` shim without a shell on Windows.
		shell: process.platform === 'win32',
	})
	if (result.error) throw result.error
	if (result.status !== 0) {
		process.exitCode = result.status ?? 1
		break
	}
}
