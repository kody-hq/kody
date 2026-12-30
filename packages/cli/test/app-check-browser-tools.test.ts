import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { ensureChromium } from '../src/app-check/browser-tools.js'
import { StructuredCliError } from '../src/structured-error.js'

// pnpm installs playwright-core next to its direct dependent, Playwright.
const playwrightRoot = dirname(
	fileURLToPath(import.meta.resolve('playwright/package.json')),
)

test('a failed Chromium download reports Playwright errors, not its last stderr line', async () => {
	const browsers = await mkdtemp(join(tmpdir(), 'kody-app-check-browsers-'))
	try {
		await assert.rejects(
			ensureChromium({
				chromium: {
					executablePath: () => join(browsers, 'missing-chrome'),
				} as never,
				root: playwrightRoot,
				env: {
					...process.env,
					PLAYWRIGHT_BROWSERS_PATH: browsers,
					PLAYWRIGHT_DOWNLOAD_HOST: 'http://127.0.0.1:9',
				},
				onStatus: () => {},
			}),
			(error: unknown) => {
				assert.ok(error instanceof StructuredCliError)
				assert.equal(error.code, 'browser_download_failed')
				assert.match(error.message, /playwright install exited 1: /)
				assert.match(error.message, /connect ECONNREFUSED 127\.0\.0\.1:9/)
				assert.match(error.message, /Failed to download Chrome/)
				assert.doesNotMatch(error.message, /\(\}\)|at TCPConnectWrap/)
				return true
			},
		)
	} finally {
		await rm(browsers, { recursive: true, force: true })
	}
})
