import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { test } from 'node:test'
import axe from 'axe-core'
import { chromium } from 'playwright'
import { runAppCheck, runAxe } from '../src/app-check/run-app-check.js'
import { writeDevRegistration } from '../src/dev/dev-registry.js'
import { StructuredCliError } from '../src/structured-error.js'
import { withDevServer } from './dev-server-harness.js'

test('axe runs on a page whose nonce CSP blocks injected script tags', async () => {
	const server: Server = createServer((_req, res) => {
		res.writeHead(200, {
			'content-type': 'text/html; charset=utf-8',
			'content-security-policy': "script-src 'nonce-app'",
		})
		res.end(
			'<!doctype html><html><head><title>t</title><script nonce="app">window.appRan = true</script></head><body><img src="data:,"></body></html>',
		)
	})
	await new Promise<void>((resolveListen) =>
		server.listen(0, '127.0.0.1', resolveListen),
	)
	const browser = await chromium.launch({ headless: true })
	try {
		const page = await browser.newPage()
		await page.goto(
			`http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
		)
		await assert.rejects(
			page.addScriptTag({ content: 'window.injected = true' }),
			'the page CSP must block script tags, or this test proves nothing',
		)
		const result = await runAxe(page as never, axe.source)
		assert.equal(result.error, undefined)
		assert.ok(
			result.violations.some((violation) => violation.id === 'image-alt'),
		)
	} finally {
		await browser.close()
		await new Promise((resolveClose) => server.close(resolveClose))
	}
})

test('app check stops with the build error instead of auditing the kody dev build-error page', async () => {
	// Start with a failed build. Editing a running preview can trigger another
	// rebuild while app check reads the status of the first failure.
	const prepare = (root: string) =>
		writeFile(
			join(root, 'app', 'message.ts'),
			`export const message = = 'broken'\n`,
		)
	await withDevServer(
		async ({ server, root }) => {
			assert.equal(server.status().state, 'build_error')
			const response = await server.fetchPath('/')
			assert.equal(response.status, 500)
			assert.equal(response.headers['x-kody-dev-error'], 'build')
			await writeDevRegistration({
				pid: process.pid,
				origin: server.localUrl,
				port: server.port,
				basePath: server.appBasePath,
				target: 'mock',
				root,
			})
			const stderr: Array<string> = []
			await assert.rejects(
				runAppCheck({
					packageDir: root,
					target: 'mock',
					io: { stdout: () => {}, stderr: (text) => stderr.push(text) },
				}),
				(error: unknown) => {
					assert.ok(error instanceof StructuredCliError)
					assert.equal(error.code, 'app_check_build_error')
					assert.match(error.message, /serves its build-error page/)
					assert.match(error.message, /did not audit it/)
					assert.match(
						error.message,
						/app[\\/]message\.ts:1:24: Unexpected "="/,
					)
					assert.match(error.where ?? '', /app[\\/]message\.ts$/)
					return true
				},
			)
			assert.match(stderr.join(''), /using the running kody dev preview/)
			assert.doesNotMatch(stderr.join(''), /rendering|Lighthouse/)
		},
		{ prepare },
	)
})
