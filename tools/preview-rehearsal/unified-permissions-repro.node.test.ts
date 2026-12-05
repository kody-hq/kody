import { expect, test, vi } from 'vitest'
import {
	derivePreviewReproCookieSecret,
	parseReproTarget,
	retryReproPackageSave,
} from './unified-permissions-repro.ts'

const sha = 'a'.repeat(40)

test('package fixture retries with bounded backoff and reports the error body', async () => {
	const log = vi.spyOn(console, 'log').mockImplementation(() => {})
	const wait = vi.fn(async (_ms: number) => {})
	let attempts = 0
	try {
		await expect(
			retryReproPackageSave(
				4,
				async (report) => {
					if (++attempts === 4) return 'saved'
					report({ error: 'internal_error' })
					throw new Error('temporary')
				},
				wait,
			),
		).resolves.toBe('saved')
		expect(wait.mock.calls).toEqual([[1000], [2000], [4000]])
		expect(log).toHaveBeenCalledWith(
			expect.stringContaining('response={"error":"internal_error"}'),
		)
	} finally {
		log.mockRestore()
	}
})

test('reproduction refuses PR and production Workers', () => {
	for (const worker of ['kody-production', 'kody-pr-101']) {
		expect(() =>
			parseReproTarget(['--worker', worker, '--confirm', worker, '--sha', sha]),
		).toThrow('rehearsals run only on branch previews')
	}
})

test('reproduction requires the exact preview name and full expected SHA', () => {
	const worker = 'kody-branch-up-repro'
	expect(() => parseReproTarget(['--worker', worker, '--sha', sha])).toThrow(
		'--confirm',
	)
	expect(() =>
		parseReproTarget(['--worker', worker, '--confirm', worker, '--sha', 'a']),
	).toThrow('full diagnostic commit SHA')
	expect(
		parseReproTarget([
			'--worker',
			worker,
			'--confirm',
			worker,
			'--sha',
			sha,
			'--scale',
			'0.01',
		]),
	).toEqual({ worker, sha, scale: 0.01, ci: false })
})

test('derives matching CI cookie secrets only for the dedicated preview and SHA', () => {
	const worker = 'kody-branch-up-repro'
	const key = 'synthetic-test-key'
	const secret = derivePreviewReproCookieSecret(worker, sha, key)
	expect(secret).toMatch(/^[0-9a-f]{64}$/)
	expect(derivePreviewReproCookieSecret(worker, sha, key)).toBe(secret)
	expect(derivePreviewReproCookieSecret(worker, 'b'.repeat(40), key)).not.toBe(
		secret,
	)
	expect(() =>
		derivePreviewReproCookieSecret('kody-branch-other', sha, key),
	).toThrow('dedicated repro preview')
	expect(() => derivePreviewReproCookieSecret(worker, sha, '')).toThrow(
		'CI key',
	)
})
