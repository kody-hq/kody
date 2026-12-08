import { expect, test } from 'vitest'
import {
	parseArgs,
	runPreviewManualTest,
	type PreviewManualTestDeps,
} from './preview-manual-test.ts'

test('--public-check is allowed with --skip-login and --check is not', () => {
	expect(
		parseArgs(['--skip-login', '--public-check', '/login']).publicCheckPaths,
	).toEqual(['/login'])
	expect(() => parseArgs(['--skip-login', '--check', '/login'])).toThrow(
		/--check requires a session cookie/,
	)
})

test('--public-check GETs the path without the session cookie', async () => {
	const requests: Array<{ url: string; cookie: string | null }> = []
	const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input)
		const cookie = new Headers(init?.headers).get('cookie')
		requests.push({ url, cookie })
		if (url.endsWith('/health')) {
			return Response.json({ ok: true, commitSha: 'abc1234' })
		}
		return new Response('ok', { status: 200 })
	}) as typeof globalThis.fetch
	const deps: PreviewManualTestDeps = {
		execGh: async () => ({ status: 1, stdout: '', stderr: 'unused' }),
		fetch,
		sleep: async () => {},
		now: () => 0,
		log: () => {},
		error: () => {},
		print: () => {},
		writeFile: async () => {},
	}

	const { result } = await runPreviewManualTest(
		[
			'--url',
			'https://preview.example.test',
			'--sha',
			'abc1234',
			'--no-wait',
			'--skip-login',
			'--public-check',
			'/login',
		],
		deps,
	)

	const check = result?.smoke?.checks.find(
		(entry) => entry.name === 'GET /login (anonymous)',
	)
	expect(check).toMatchObject({ ok: true, detail: '200' })
	expect(
		requests.filter(
			(entry) => entry.url === 'https://preview.example.test/login',
		),
	).not.toContainEqual(expect.objectContaining({ cookie: expect.any(String) }))
})
