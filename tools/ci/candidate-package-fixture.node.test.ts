import * as childProcess from 'node:child_process'
import { afterEach, expect, test, vi } from 'vitest'
import { validateRequiredPackageDocs } from '../../packages/worker/src/repo/required-package-docs.ts'
import { loginToApp } from '../mcp-oauth-client.ts'
import { openRehearsalSession } from '../preview-rehearsal/kody-session.ts'
import {
	candidatePackageFiles,
	seedCandidateProbe,
} from './candidate-package-fixture.ts'
import { waitForCandidateOrigin } from './worker-release-health.ts'

vi.mock('node:child_process', async (importOriginal) => ({
	...(await importOriginal<typeof childProcess>()),
	execFileSync: vi.fn(),
}))
vi.mock('../mcp-oauth-client.ts', () => ({ loginToApp: vi.fn() }))
vi.mock('../preview-rehearsal/kody-session.ts', () => ({
	openRehearsalSession: vi.fn(),
}))

afterEach(() => {
	vi.restoreAllMocks()
	vi.clearAllMocks()
	vi.unstubAllGlobals()
	vi.unstubAllEnvs()
})

const origin = 'https://candidate.example.test'
const expectedCommit = 'a'.repeat(40)
const target = { url: origin, expectedCommit }
const input = {
	origin,
	expectedCommit,
	api: 'https://api.example.test',
	config: 'test',
	broken: false,
}
const ready = () => Response.json({ ok: true, commitSha: expectedCommit })

test('waits for the intended origin and its storage bindings with only public reads', async () => {
	const fetchImpl = vi
		.fn<typeof fetch>()
		.mockRejectedValueOnce(new Error('network'))
		.mockResolvedValueOnce(new Response(null, { status: 503 }))
		.mockResolvedValueOnce(Response.json({ ok: true, commitSha: 'old' }))
		.mockResolvedValueOnce(
			Response.json({ ok: false, commitSha: expectedCommit }),
		)
		.mockResolvedValueOnce(ready())
	const pause = vi.fn(async () => {})
	await waitForCandidateOrigin(target, fetchImpl, pause)
	expect(pause).toHaveBeenCalledTimes(4)
	for (const [url, options] of fetchImpl.mock.calls) {
		expect(String(url)).toBe(origin + '/health/components')
		expect(options).toEqual({
			headers: { accept: 'application/json' },
			cache: 'no-store',
			redirect: 'error',
			signal: expect.any(AbortSignal),
		})
	}
})

test('a stale origin times out and an access denial stops before seeding or login', async () => {
	const stale = vi.fn(async () => Response.json({ ok: true, commitSha: 'old' }))
	await expect(
		waitForCandidateOrigin(target, stale, async () => {}),
	).rejects.toThrow('wrong commit')
	expect(stale).toHaveBeenCalledTimes(6)
	const denied = vi.fn(
		async () => new Response('sensitive upstream body', { status: 403 }),
	)
	vi.stubGlobal('fetch', denied)
	await expect(seedCandidateProbe(input)).rejects.toThrow(
		/^Candidate origin was not ready \(HTTP 403\)\.$/,
	)
	expect(denied).toHaveBeenCalledTimes(1)
	expect(childProcess.execFileSync).not.toHaveBeenCalled()
	expect(loginToApp).not.toHaveBeenCalled()
})

test.each(['fixture', 'sign-in', 'connect-mcp', 'save-importer'])(
	'isolates a %s failure without replaying credentials or logging them',
	async (phase) => {
		vi.stubEnv('KODY_RELEASE_TIMING', '1')
		vi.stubGlobal('fetch', ready)
		const log = vi.spyOn(console, 'log').mockImplementation(() => {})
		const error = new Error('sensitive response')
		const close = vi.fn().mockResolvedValue(undefined)
		if (phase === 'fixture') {
			vi.mocked(childProcess.execFileSync).mockImplementationOnce(() => {
				throw new Error('Command failed: --password sensitive-fixture-value')
			})
		} else if (phase === 'sign-in')
			vi.mocked(loginToApp).mockRejectedValueOnce(error)
		else {
			vi.mocked(loginToApp).mockResolvedValueOnce('sensitive cookie')
			if (phase === 'connect-mcp') {
				vi.mocked(openRehearsalSession).mockRejectedValueOnce(error)
			} else {
				vi.mocked(openRehearsalSession).mockResolvedValueOnce({
					email: 'test@example.com',
					cookieHeader: 'sensitive cookie',
					accessToken: 'sensitive token',
					request: vi.fn(),
					execute: vi.fn(),
					api: vi
						.fn()
						.mockResolvedValueOnce({ packages: [] })
						.mockResolvedValueOnce({ package_id: 'dependency' })
						.mockRejectedValueOnce(error),
					close,
				})
			}
		}
		await expect(seedCandidateProbe(input)).rejects.toThrow(
			/^Could not seed isolated deployment probe fixtures\.$/,
		)
		expect(childProcess.execFileSync).toHaveBeenCalledTimes(1)
		expect(loginToApp).toHaveBeenCalledTimes(phase === 'fixture' ? 0 : 1)
		expect(openRehearsalSession).toHaveBeenCalledTimes(
			phase === 'fixture' || phase === 'sign-in' ? 0 : 1,
		)
		if (phase === 'connect-mcp')
			expect(openRehearsalSession).toHaveBeenCalledWith(
				origin,
				expect.anything(),
				{
					cookieHeader: 'sensitive cookie',
					orgSlug: 'deploy-probe',
				},
			)
		expect(JSON.stringify(log.mock.calls)).not.toContain('sensitive')
		const failures = log.mock.calls.filter(([line]) =>
			line.includes('"ok":false'),
		)
		expect(failures).toHaveLength(1)
		expect(failures[0]?.[0]).toContain(`"phase":"${phase}"`)
		if (phase === 'save-importer') expect(close).toHaveBeenCalledOnce()
	},
)

test('candidate fixtures satisfy the saved-package publishing docs check', () => {
	const files = candidatePackageFiles('test', 'export default () => true')
	expect(
		validateRequiredPackageDocs(
			Object.fromEntries(files.map(({ path, content }) => [path, content])),
		),
	).toMatchObject({ ok: true })
})

test('candidate importer declares its saved-package dependency', () => {
	const manifest = candidatePackageFiles('probe-importer', '').find(
		({ path }) => path === 'package.json',
	)!
	expect(JSON.parse(manifest.content)).toMatchObject({
		kody: { dependencies: { '@deploy-probe/probe-dependency': '*' } },
	})
})
