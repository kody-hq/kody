import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { cliApiHeaders } from '../src/client-telemetry.js'

test('CLI opt-out sends client metadata but does not create an install ID', () => {
	const dir = mkdtempSync(join(tmpdir(), 'kody-client-'))
	try {
		for (const env of [{ KODY_TELEMETRY: '0' }, { DO_NOT_TRACK: '1' }]) {
			const headers = cliApiHeaders(env, dir)
			assert.equal(headers['x-kody-client'], 'cli')
			assert.ok(headers['x-kody-client-version'])
			assert.match(headers['x-kody-client-platform'] ?? '', /\/node\d+$/)
			assert.equal(headers['x-kody-client-install-id'], undefined)
			assert.throws(() => unlinkSync(join(dir, 'client-install-id')), {
				code: 'ENOENT',
			})
		}
		const installId = () => cliApiHeaders({}, dir)['x-kody-client-install-id']
		const first = installId()
		assert.match(first ?? '', /^[\w-]{36}$/)
		assert.equal(installId(), first)
		unlinkSync(join(dir, 'client-install-id'))
		assert.notEqual(installId(), first)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})
