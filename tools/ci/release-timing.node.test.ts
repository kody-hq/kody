import { expect, test, vi } from 'vitest'
import { uploadSentryDirectories } from '../sentry-upload-sourcemaps.ts'
import { measureRelease } from './release-timing.ts'

test('simulated probe failures in an Actions test job do not count as release failures', async () => {
	vi.stubEnv('GITHUB_ACTIONS', 'true')
	vi.stubEnv('KODY_RELEASE_TIMING', undefined)
	const log = vi.spyOn(console, 'log').mockImplementation(() => {})
	try {
		await measureRelease(
			'probe-api',
			() => false,
			(ok) => ok,
		)
		expect(log).not.toHaveBeenCalled()
	} finally {
		log.mockRestore()
		vi.unstubAllEnvs()
	}
})

test('phase evidence reports thrown errors and wrong responses without leaking input, output or credentials', async () => {
	vi.stubEnv('KODY_RELEASE_TIMING', '1')
	const log = vi.spyOn(console, 'log').mockImplementation(() => {})
	try {
		await expect(
			measureRelease('mint', () => Promise.resolve('credential')),
		).resolves.toBe('credential')
		await measureRelease(
			'probe-mcp',
			() => 42,
			(answer) => answer === 1,
		)
		await expect(
			measureRelease('sign-in', () => {
				throw new Error('sensitive failure')
			}),
		).rejects.toThrow('sensitive failure')
		const rows = log.mock.calls.map(([line]) =>
			JSON.parse(String(line).split('KODY_RELEASE_PHASE ')[1]!),
		)
		expect(rows).toEqual([
			{ phase: 'mint', ms: expect.any(Number), ok: true },
			{ phase: 'probe-mcp', ms: expect.any(Number), ok: false },
			{ phase: 'sign-in', ms: expect.any(Number), ok: false },
		])
	} finally {
		log.mockRestore()
		vi.unstubAllEnvs()
	}
})

test('source map uploads are bounded and finish before a hard error reaches Deploy', async () => {
	const all = Array.from({ length: 8 }, (_, index) => ({
		dir: String(index),
		label: String(index),
	}))
	let active = 0,
		peak = 0
	const finished = new Set<string>()
	await expect(
		uploadSentryDirectories(all, async ({ label }) => {
			peak = Math.max(++active, peak)
			await Promise.resolve()
			active--
			finished.add(label)
			if (label === '1') throw new Error('upload failed')
		}),
	).rejects.toThrow('Sentry')
	expect(peak).toBe(3)
	expect(finished.size).toBe(8)
	expect(active).toBe(0)
})
