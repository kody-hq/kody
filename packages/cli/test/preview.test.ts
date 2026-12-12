import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runPreview } from '../src/preview.js'

test('preview refuses prod before resolving credentials', async () => {
	await assert.rejects(
		runPreview({
			args: ['create', 'package-id'],
			target: 'prod',
			apiUrl: 'https://api.kody.codes',
			token: () => {
				throw new Error('Unexpected credential lookup')
			},
		}),
		/require explicit owner grant approval/,
	)
})

test('preview lists and revokes against the selected API and organization', async (t) => {
	const id = '1234567890abcdef1234567890abcdef'
	const calls: Array<[string, string | undefined, string | undefined | null]> =
		[]
	t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
		calls.push([
			url.href,
			init.method,
			new Headers(init.headers).get('authorization'),
		])
		return Response.json({ ok: true })
	})
	const input = {
		apiUrl: 'https://api.kody.codes',
		org: 'demo',
		token: async () => 'fixture',
	}
	assert.deepEqual(await runPreview({ ...input, args: ['list'] }), { ok: true })
	assert.deepEqual(await runPreview({ ...input, args: ['delete', id] }), {
		ok: true,
	})
	assert.deepEqual(calls, [
		[
			'https://api.kody.codes/v1/package-previews?org=demo',
			'GET',
			'Bearer fixture',
		],
		[
			`https://api.kody.codes/v1/package-previews/${id}?org=demo`,
			'DELETE',
			'Bearer fixture',
		],
	])
})
