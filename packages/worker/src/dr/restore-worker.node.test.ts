import { expect, test, vi } from 'vitest'
import { signedRestoreHeaders } from '@kody-internal/shared/dr-restore-signature.ts'
import worker from './restore-worker.ts'

test('restore-only ingress audits every call, binds method, path and body and consumes a signature once', async () => {
	const audit = vi.spyOn(console, 'log').mockImplementation(() => undefined)
	const url = 'https://restore.example/mailbox'
	const secret = 'example'.repeat(8)
	const body = '{}'
	const headers = await signedRestoreHeaders(secret, url, body)
	const put = vi.fn().mockResolvedValueOnce({}).mockResolvedValue(null)
	const env = {
		RESTORE_SIGNING_KEY: secret,
		RESTORE_AUDIT: { put },
		DR_RESTORE_SECRET: 'cursor-key',
	} as unknown as Parameters<typeof worker.fetch>[1]
	const post = (target = url, content = body) =>
		worker.fetch(
			new Request(target, { method: 'POST', body: content, headers }),
			env,
		)
	try {
		expect((await worker.fetch(new Request(url), env)).status).toBe(404)
		expect((await post('https://restore.example/stores')).status).toBe(403)
		expect((await post(url, '{"owners":[]}')).status).toBe(403)
		expect((await post(url, 'x'.repeat(256 * 1024 + 1))).status).toBe(413)
		expect(put).not.toHaveBeenCalled()
		const response = await post()
		expect(await response.text()).toContain('day must be')
		expect((await post()).status).toBe(409)
		expect(
			audit.mock.calls.filter(([message]) =>
				String(message).includes('dr-restore-result'),
			),
		).toHaveLength(6)
	} finally {
		audit.mockRestore()
	}
})
