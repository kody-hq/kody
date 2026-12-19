const assert = require('node:assert/strict')
const { join, resolve } = require('node:path')
const { mkdtempSync, rmSync, realpathSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { _electron } = require('@playwright/test')

// The screenshot is a CI artifact, not an assertion. Linux CI sometimes fails
// Page.captureScreenshot on a window that already passed every check.
async function captureScreenshot(page, path) {
	rmSync(path, { force: true })
	for (let attempt = 1; attempt <= 3; attempt++) {
		try {
			// A loaded AppImage on a slow arm64 runner has needed more than the
			// default 30s to paint.
			await page.screenshot({ path, timeout: 90_000 })
			return
		} catch (error) {
			if (attempt === 3) {
				console.warn(`desktop smoke: screenshot skipped (${error.message})`)
				return
			}
			await new Promise((done) => setTimeout(done, 500))
		}
	}
}

async function smoke() {
	const env = { ...process.env }
	delete env.ELECTRON_RUN_AS_NODE
	const executablePath = process.argv[2]
	const profile = realpathSync(
		mkdtempSync(join(tmpdir(), 'kody-desktop-smoke-')),
	)
	env.KODY_DESKTOP_TEST_PROFILE = profile
	const preload = ['-r', join(__dirname, 'profile.fixture.cjs')]
	const app = await _electron.launch({
		...(executablePath
			? {
					executablePath: resolve(executablePath),
					args: [`--user-data-dir=${profile}`],
				}
			: { args: [...preload, join(__dirname, '..')] }),
		env,
	})
	try {
		assert.equal(
			await app.evaluate(({ app }) => app.getPath('userData')),
			profile,
		)
		// The Intel macOS runner can spend most of the default 30s on a cold
		// Electron start before the first window opens.
		const page = await app.firstWindow({ timeout: 120_000 })
		const consoleErrors = []
		const pageErrors = []
		const failedRequests = []
		const pushBounded = (list, item, max = 20) => {
			if (list.length >= max) list.shift()
			list.push(item)
		}
		page.on('console', (msg) => {
			if (msg.type() === 'error' || msg.type() === 'warning') {
				pushBounded(consoleErrors, `${msg.type()}: ${msg.text()}`)
			}
		})
		page.on('pageerror', (err) => {
			pushBounded(pageErrors, err instanceof Error ? err.message : String(err))
		})
		page.on('requestfailed', (req) => {
			pushBounded(
				failedRequests,
				`${req.method()} ${req.url()} (${req.failure()?.errorText ?? 'failed'})`,
			)
		})
		// A slow asset can hold the window load event after the app is usable.
		try {
			await page.waitForURL('https://kody.codes/**', {
				waitUntil: 'domcontentloaded',
			})
			await page
				.locator('html[data-hydrated="true"]')
				.waitFor({ state: 'attached' })
		} catch (error) {
			let pageState = { url: page.url(), closed: page.isClosed() }
			if (!page.isClosed()) {
				let evalTimer
				try {
					pageState = await Promise.race([
						page.evaluate(() => ({
							url: location.href,
							readyState: document.readyState,
							title: document.title,
							hydrated: document.documentElement?.getAttribute('data-hydrated'),
							dataset: { ...document.documentElement?.dataset },
							bodySnippet: (document.body?.innerText ?? '').slice(0, 300),
						})),
						new Promise((_, reject) => {
							evalTimer = setTimeout(
								() => reject(new Error('diagnostic page.evaluate timed out')),
								5_000,
							)
						}),
					])
				} catch (evalError) {
					pageState.evalError =
						evalError instanceof Error ? evalError.message : String(evalError)
				} finally {
					clearTimeout(evalTimer)
				}
			}
			const detail = JSON.stringify(
				{
					pageState,
					consoleErrors,
					pageErrors,
					failedRequests,
				},
				null,
				2,
			)
			throw new Error(
				`desktop smoke: startup wait failed before hydration: ${error instanceof Error ? error.message : String(error)}\nDiagnostics:\n${detail}`,
				{ cause: error },
			)
		}
		const result = await app.evaluate(
			async ({ app: electronApp, BrowserWindow, Menu }) => {
				const window = BrowserWindow.getAllWindows()[0]
				const load = process
					.getBuiltinModule('module')
					.createRequire(joinPath(electronApp.getAppPath(), 'package.json'))
				function joinPath(base, file) {
					return `${base}/${file}`
				}
				const { Runner } = load('./runner.cjs')
				const runner = new Runner()
				try {
					return {
						url: window.webContents.getURL(),
						preferences: window.webContents.getLastWebPreferences(),
						menus: Menu.getApplicationMenu().items.map((item) => item.label),
						productionBuild:
							electronApp.isPackaged &&
							load('node:fs').existsSync(
								`${process.resourcesPath}/app-update.yml`,
							),
						version: await runner.command(['version']),
					}
				} finally {
					await runner.close()
				}
			},
		)
		assert.equal(new URL(result.url).origin, 'https://kody.codes')
		assert.equal(result.preferences.nodeIntegration, false)
		assert.equal(result.preferences.contextIsolation, true)
		assert.equal(result.preferences.sandbox, true)
		assert.equal(result.preferences.webviewTag, false)
		assert.equal(result.menus.includes('Machine'), false)
		assert.equal(result.menus.includes('Updates'), result.productionBuild)
		assert.match(result.version, /\d+\.\d+\.\d+/)
		const workflow = await page.evaluate(() =>
			window.kodyDesktop.execution.getState(),
		)
		assert.equal(workflow.signedIn, false)
		assert.equal(workflow.running, false)
		assert.equal(workflow.contextId, null)

		await captureScreenshot(page, 'artifacts/desktop-live.png')
		console.log(JSON.stringify({ ...result, workflow }, null, 2))
	} finally {
		await app.close()
		rmSync(profile, { recursive: true, force: true })
	}
}
smoke().catch((error) => {
	console.error(error)
	process.exitCode = 1
})
