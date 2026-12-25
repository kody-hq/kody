import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

// Isolate CLI node tests from any real Kody CLI login in the host config dir
// (`~/.config/kody`, `~/Library/Application Support/kody`, or `%APPDATA%/kody`)
// so tests never read or print a developer's stored tokens on failure.
const isolatedConfigDir = mkdtempSync(join(tmpdir(), 'kody-cli-test-config-'))
if (process.platform === 'darwin') {
	// macOS `cliConfigDir` resolves under `$HOME/Library/Application Support/kody`.
	// Preserve Playwright's browser cache path before moving `HOME`.
	if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
		process.env.PLAYWRIGHT_BROWSERS_PATH = join(
			homedir(),
			'Library',
			'Caches',
			'ms-playwright',
		)
	}
	// Share the pinned workerd download. macOS checks each new copy the first
	// time it runs, and many copies at once can pass the 30s start limit.
	const workerdCache = join(homedir(), 'Library', 'Caches', 'kody', 'workerd')
	const isolatedCache = join(isolatedConfigDir, 'Library', 'Caches', 'kody')
	try {
		mkdirSync(workerdCache, { recursive: true })
		mkdirSync(isolatedCache, { recursive: true })
		symlinkSync(workerdCache, join(isolatedCache, 'workerd'))
	} catch (error) {
		console.warn('cli_test_share_workerd_cache_failed', {
			dir: workerdCache,
			impact: 'each test process downloads its own workerd',
			error,
		})
	}
	process.env.HOME = isolatedConfigDir
}
process.env.XDG_CONFIG_HOME = isolatedConfigDir
process.env.APPDATA = isolatedConfigDir
if (process.platform === 'win32') {
	process.env.KODY_CLI_CREDENTIAL_STORE = 'file'
	process.env.KODY_DEV_STUB_RUNTIME = '1'
	process.env.KODY_SKIP_SKILL_REFRESH = '1'
	process.env.KODY_SKIP_GIT_HELPER_REFRESH = '1'
}
delete process.env.KODY_API_TOKEN
delete process.env.KODY_ORG

process.on('exit', () => {
	try {
		rmSync(isolatedConfigDir, { recursive: true, force: true })
	} catch (error) {
		console.warn('cli_test_isolate_config_cleanup_failed', {
			dir: isolatedConfigDir,
			impact: 'temp CLI test config dir left behind',
			error,
		})
	}
})
