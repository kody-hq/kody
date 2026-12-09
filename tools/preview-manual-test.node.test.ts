import { expect, test } from 'vitest'
import {
	previewUrlMarker,
	writePreviewDispatchRun,
	writePreviewRequest,
} from './ci/preview-request.ts'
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

test('PR discovery waits for the manual preview deploy even if it ran from main', async () => {
	const head = 'a'.repeat(40)
	const origin = 'https://kody-pr-42.example.test'
	const prUrl = 'https://github.example.test/example/project/pull/42'
	const workflowUrl =
		'https://github.example.test/example/project/actions/runs/1234'
	const body = writePreviewDispatchRun(
		writePreviewRequest(`${previewUrlMarker}\n🔎 Preview deployed: ${origin}`, {
			head,
			mode: 'dispatch',
			requestedAt: Date.UTC(2026, 11, 9),
		}),
		'1234',
	)
	const deps: PreviewManualTestDeps = {
		execGh: async ([command, subcommand, id]) => {
			const json =
				command === 'pr'
					? { number: 42, url: prUrl, headRefOid: head, isDraft: false }
					: command === 'repo'
						? { nameWithOwner: 'example/project' }
						: command === 'api'
							? [[{ body, user: { login: 'github-actions[bot]' } }]]
							: command === 'run' && subcommand === 'view' && id === '1234'
								? {
										url: workflowUrl,
										status: 'completed',
										conclusion: 'success',
										headSha: 'b'.repeat(40),
									}
								: null
			return { status: json ? 0 : 1, stdout: JSON.stringify(json), stderr: '' }
		},
		fetch: async () => Response.json({ ok: true, commitSha: head }),
		sleep: async () => {
			throw new Error('The successful dispatch should be ready')
		},
		now: () => 0,
		log: () => {},
		error: () => {},
		print: () => {},
		writeFile: async () => {},
	}
	const { result } = await runPreviewManualTest(
		['--pr', '42', '--skip-login'],
		deps,
	)
	expect(result?.snapshot).toMatchObject({ previewUrl: origin, workflowUrl })
})
