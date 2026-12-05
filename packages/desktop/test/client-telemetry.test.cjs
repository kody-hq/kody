const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const {
	attachDesktopClientHeaders,
	desktopClientHeaders,
} = require('../client-telemetry.cjs')

test('desktop sends a stable random ID only to its own origin, and honors opt-out', () => {
	const dir = mkdtempSync(join(tmpdir(), 'kody-desktop-client-'))
	try {
		const header = 'x-kody-client-install-id'
		const headers = desktopClientHeaders('1.2.3', dir, {})
		assert.match(headers[header], /^[\w-]{36}$/)
		assert.deepEqual(desktopClientHeaders('1.2.3', dir, {}), headers)
		for (const env of [{ KODY_TELEMETRY: '0' }, { DO_NOT_TRACK: '1' }]) {
			const optedOut = desktopClientHeaders('1.2.3', dir, env)
			assert.equal(optedOut[header], undefined)
			assert.equal(optedOut['x-kody-client-version'], '1.2.3')
			assert.ok(optedOut['x-kody-client-platform'])
		}
		let intercept
		attachDesktopClientHeaders(
			{
				webRequest: {
					onBeforeSendHeaders: (_filter, listener) => {
						intercept = listener
					},
				},
			},
			'https://kody.codes',
			headers,
		)
		const request = (url, requestHeaders = {}) => {
			let result
			intercept({ url, requestHeaders }, (reply) => {
				result = reply.requestHeaders
			})
			return result
		}
		assert.equal(request('https://kody.codes/account')[header], headers[header])
		assert.deepEqual(
			request('https://kody.codes.example.com/redirect', { ...headers }),
			{},
		)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})
