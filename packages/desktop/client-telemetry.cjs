const { randomUUID } = require('node:crypto')
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { kodyBuiltAt } = require('./package.json')

function desktopClientHeaders(version, userData, env = process.env) {
	const headers = {
		'x-kody-client': 'desktop',
		'x-kody-client-version': version,
		'x-kody-client-platform': `${process.platform}/${process.arch}`,
	}
	if (kodyBuiltAt) headers['x-kody-client-built-at'] = kodyBuiltAt
	if (env.KODY_TELEMETRY === '0' || env.DO_NOT_TRACK === '1') return headers
	const path = join(userData, 'client-install-id')
	try {
		mkdirSync(userData, { recursive: true })
		writeFileSync(path, randomUUID(), { flag: 'wx', mode: 0o600 })
	} catch {
		// The ID may already exist or the profile may not be writable.
	}
	try {
		const id = readFileSync(path, 'utf8')
		if (
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
				id,
			)
		)
			headers['x-kody-client-install-id'] = id
	} catch {
		// A missing or unreadable ID must not prevent a request.
	}
	return headers
}

function attachDesktopClientHeaders(session, origin, headers) {
	session.webRequest.onBeforeSendHeaders(
		{ urls: ['<all_urls>'] },
		(details, done) => {
			const requestHeaders = details.requestHeaders
			for (const name of Object.keys(requestHeaders)) {
				if (
					Object.hasOwn(headers, name.toLowerCase()) ||
					name.toLowerCase() === 'x-kody-client-install-id'
				)
					delete requestHeaders[name]
			}
			if (new URL(details.url).origin === origin) {
				Object.assign(requestHeaders, headers)
			}
			done({ requestHeaders })
		},
	)
}

module.exports = { attachDesktopClientHeaders, desktopClientHeaders }
