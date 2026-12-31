/**
 * `pnpm run ui:verify`: render the component gallery and key pages headlessly
 * in light and dark, desktop and mobile; run axe, a keyboard focus sweep, and
 * visual diffs against committed baselines. Writes screenshots and a report
 * under .tmp/ui-verify. See docs/contributing/ui-verify.md.
 *
 *   pnpm run ui:verify                 # verify
 *   pnpm run ui:verify --update     # accept current rendering as the baseline
 *   pnpm run ui:verify -g gallery   # only targets whose title matches
 *   pnpm run ui:verify --require-docker  # fail instead of skipping visual diffs
 *
 * Without Docker (outside CI and without --require-docker or --update) visual
 * diffs are skipped and everything else runs. Never install Docker or a VM to
 * get them; CI enforces the baselines.
 */
import { spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { ensurePlaywrightChromium } from './ensure-playwright-browser.ts'
import { uiVerifyPaths } from '../e2e/ui-verify/paths.ts'
import {
	pinnedBrowserEndpointEnv,
	pinnedBrowserImage,
	pinnedBrowserMissingMessage,
	pinnedBrowserRequired,
	pinnedBrowserRunArgs,
	requireDockerFlag,
	visualChecksSkippedNote,
} from '../e2e/ui-verify/pinned-browser.ts'

const args = process.argv.slice(2)
const update = args.includes('--update')
const requireDocker = args.includes(requireDockerFlag)
const passthrough = args.filter(
	(arg) => arg !== '--update' && arg !== requireDockerFlag,
)

function freePort() {
	return new Promise<number>((resolve, reject) => {
		const server = createServer()
		server.once('error', reject)
		server.listen(0, '127.0.0.1', () => {
			const address = server.address()
			server.close(() =>
				typeof address === 'object' && address
					? resolve(address.port)
					: reject(new Error('no port')),
			)
		})
	})
}

// Docker starts accepting TCP connections before the Playwright process
// inside the container is ready. Wait for run-server to answer over HTTP.
async function browserReady(port: number) {
	try {
		const response = await fetch(`http://127.0.0.1:${port}/`, {
			signal: AbortSignal.timeout(1000),
		})
		return response.ok && (await response.text()) === 'Running'
	} catch {
		return false
	}
}

async function startPinnedBrowser() {
	if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0)
		return null
	// Registry pulls on CI runners sometimes drop mid-transfer.
	let pull = spawnSync('docker', ['pull', '--quiet', pinnedBrowserImage], {
		stdio: 'inherit',
	})
	for (let attempt = 1; pull.status !== 0 && attempt < 3; attempt++) {
		console.warn(`docker pull ${pinnedBrowserImage} failed; retrying.`)
		await delay(5000 * attempt)
		pull = spawnSync('docker', ['pull', '--quiet', pinnedBrowserImage], {
			stdio: 'inherit',
		})
	}
	// Offline with the image cached still renders in the pinned browser.
	const cached = () =>
		spawnSync('docker', ['image', 'inspect', pinnedBrowserImage], {
			stdio: 'ignore',
		}).status === 0
	if (pull.status !== 0 && !cached()) return null
	const port = await freePort()
	const name = `kody-ui-verify-${process.pid}`
	const run = spawnSync('docker', pinnedBrowserRunArgs({ name, port }), {
		stdio: ['ignore', 'ignore', 'inherit'],
	})
	if (run.status !== 0) return null
	const stop = () =>
		spawnSync('docker', ['rm', '--force', name], { stdio: 'ignore' })
	// `--rm` only removes a stopped container, so an interrupted run stops it.
	process.once('exit', stop)
	process.once('SIGINT', () => process.exit(130))
	process.once('SIGTERM', () => process.exit(143))
	const deadline = Date.now() + 120_000
	while (Date.now() < deadline) {
		if (await browserReady(port)) return { endpoint: `ws://127.0.0.1:${port}/` }
		await delay(500)
	}
	spawnSync('docker', ['logs', name], { stdio: 'inherit' })
	stop()
	throw new Error(
		`${pinnedBrowserImage} run-server did not start within 2 minutes`,
	)
}

rmSync(uiVerifyPaths.output, { recursive: true, force: true })

const setup = spawnSync(process.execPath, ['tools/prepare-e2e-env.ts'], {
	stdio: 'inherit',
})
if (setup.status !== 0) process.exit(setup.status ?? 1)

const browser = await startPinnedBrowser()
if (!browser) {
	if (pinnedBrowserRequired({ update, requireDocker, env: process.env })) {
		console.error(pinnedBrowserMissingMessage({ update }))
		process.exit(1)
	}
	console.warn(`\n${visualChecksSkippedNote}\n`)
	const status = ensurePlaywrightChromium()
	if (status !== 0) process.exit(status)
}

const run = spawnSync(
	'pnpm',
	[
		'exec',
		'playwright',
		'test',
		'--config',
		'playwright.ui-verify.config.ts',
		...(update ? ['--update-snapshots=changed'] : []),
		...passthrough,
	],
	{
		stdio: 'inherit',
		// pnpm may be a `pnpm.cmd` shim on Windows, which needs a shell.
		shell: process.platform === 'win32',
		env: browser
			? { ...process.env, [pinnedBrowserEndpointEnv]: browser.endpoint }
			: process.env,
	},
)
if (run.status === 0 && update)
	console.log(
		`\nBaselines updated under ${uiVerifyPaths.baselines}/. Review them with git diff and commit them with the UI change.`,
	)
process.exit(run.status ?? 1)
