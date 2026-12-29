import { expect, test, vi } from 'vitest'
import { writeLedgerObject } from './dr-worker-release.ts'

test('the DR ledger signs a bucket object PUT and fails on denied writes', async () => {
	const account = 'a'.repeat(32)
	const key = 'dr-worker-releases/v1/123.json'
	const body = JSON.stringify({ payload: 'example', signature: 'example' })
	const put = vi.fn(async (request: Request) => {
		expect(request.url).toBe(
			`https://${account}.r2.cloudflarestorage.com/kody-production-backups/${key}`,
		)
		expect(request.method).toBe('PUT')
		expect(request.headers.get('authorization')).toMatch(
			/^AWS4-HMAC-SHA256 Credential=fixture\/\d+\/auto\/s3\/aws4_request/,
		)
		expect(await request.text()).toBe(body)
		return new Response(null, { status: 403 })
	})
	vi.stubGlobal('fetch', put)
	vi.stubEnv('DR_BACKUP_ACCOUNT_ID', account)
	vi.stubEnv('DR_LEDGER_ACCESS_KEY_ID', 'fixture')
	vi.stubEnv('DR_LEDGER_SECRET_ACCESS_KEY', 'fixture')
	try {
		await expect(writeLedgerObject(key, body)).rejects.toThrow('HTTP 403')
		expect(put).toHaveBeenCalledOnce()
	} finally {
		vi.unstubAllGlobals()
		vi.unstubAllEnvs()
	}
})
