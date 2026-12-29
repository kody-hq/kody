import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import {
	d1OverloadHeaderValue,
	transientOverloadHeader,
} from '@kody-internal/shared/d1-retry.ts'
import {
	deploymentProbeResult,
	runPackageProbes,
} from './deploy-package-probe.ts'
import type { runRegionalHealthCheck } from './regional-health-check.ts'
import {
	oauthDeliveryRollbackRunbookUrl,
	runWorkerPromotion,
	type PromotionOperations,
} from './worker-promotion.ts'
import { createWorkerReleaseHealthCheck } from './worker-release-health.ts'

function fixture(overrides: Partial<PromotionOperations> = {}) {
	const events: Array<string> = []
	let attempts = 0
	const starting = { platform: 'p1', runtime: 'r1', origin: 'o1' }
	const operations: PromotionOperations = {
		canRestoreOrigin: true,
		async readLive() {
			events.push('starting tuple')
			return starting
		},
		async upload(worker, version) {
			events.push(`upload ${worker}`)
			await Promise.resolve()
			expect(events).toContain('upload origin')
			return worker === 'runtime' ? version : version.replace('1', '2')
		},
		async probe(phase, tuple) {
			events.push(phase)
			expect(tuple).toEqual({ platform: 'p2', runtime: 'r1', origin: 'o2' })
			if (phase === 'after' && ++attempts === 1) throw new Error('transient')
		},
		async promote(worker, version) {
			events.push(`promote ${worker} ${version}`)
		},
		async pause() {
			events.push('pause')
		},
		async freeze() {
			events.push('freeze')
		},
		async record() {
			events.push('record')
		},
		summaryPath: '',
		...overrides,
	}
	return { operations, events }
}

test('runs inert uploads in parallel, promotes in order and tolerates one failed live probe', async () => {
	const { operations, events } = fixture()
	await runWorkerPromotion(operations)
	expect(events).toEqual([
		'starting tuple',
		'upload platform',
		'upload runtime',
		'upload origin',
		'before',
		'promote platform p2',
		'pause',
		'promote origin o2',
		'after',
		'pause',
		'after',
		'record',
	])
})

test('a failed upload waits for its siblings and prevents all promotion', async () => {
	const { operations, events } = fixture({
		async upload(worker) {
			if (worker === 'runtime') throw new Error('upload failed')
			await new Promise<void>((resolve) => setImmediate(resolve))
			events.push(`finished ${worker}`)
			return 'uploaded'
		},
	})
	await expect(runWorkerPromotion(operations)).rejects.toThrow(
		'Could not prepare candidate Worker: runtime',
	)
	expect(events).toEqual([
		'starting tuple',
		'finished platform',
		'finished origin',
	])
})

test('a broken candidate does not promote, freeze, or log a successful tuple', async () => {
	const { operations, events } = fixture({
		async probe() {
			throw new Error('broken package')
		},
	})
	await expect(runWorkerPromotion(operations)).rejects.toThrow('broken package')
	expect(events).toEqual([
		'starting tuple',
		'upload platform',
		'upload runtime',
		'upload origin',
	])
})

test('two failed live attempts freeze and only re-promote versions read at the start', async () => {
	const { operations, events } = fixture({
		async probe(phase) {
			events.push(phase)
			if (phase === 'after') throw new Error('broken package')
		},
	})
	await expect(runWorkerPromotion(operations)).rejects.toThrow(
		'freeze and rollback attempted',
	)
	expect(events.slice(-9)).toEqual([
		'pause',
		'promote origin o2',
		'after',
		'pause',
		'after',
		'freeze',
		'promote platform p1',
		'pause',
		'promote origin o1',
	])
})

test.each(['promote', 'probe'] as const)(
	'freezes without restoring a pre-visit origin after a failed %s',
	async (failure) => {
		const { operations, events } = fixture({ canRestoreOrigin: false })
		operations.promote = async (worker, version) => {
			events.push(`promote ${worker} ${version}`)
			if (worker === 'origin' && failure === 'promote')
				throw new Error('origin may already be live')
		}
		operations.probe = async (phase) => {
			if (phase === 'after') throw new Error('failed health check')
		}
		await expect(runWorkerPromotion(operations)).rejects.toThrow(
			'browser visits',
		)
		expect(events.filter((event) => event.startsWith('promote'))).toEqual([
			'promote platform p2',
			'promote origin o2',
		])
		expect(events.at(-1)).toBe('freeze')
		expect(events).not.toContain('record')
	},
)

test('a failure before origin promotion still restores the attempted Workers', async () => {
	const { operations, events } = fixture({ canRestoreOrigin: false })
	operations.promote = async (worker, version) => {
		events.push(`promote ${worker} ${version}`)
		if (version === 'p2') throw new Error('platform failed')
	}
	await expect(runWorkerPromotion(operations)).rejects.toThrow(
		'rollback attempted',
	)
	expect(events.slice(-3)).toEqual([
		'promote platform p2',
		'freeze',
		'promote platform p1',
	])
})

test.each([
	'healthy',
	'stale commit',
	'missing cookie secret',
	'regional failure',
	'regional failure then inconclusive',
	'regional failure then recovery',
	'initially inconclusive',
] as const)(
	'production health is checked before recording the release: %s',
	async (outcome) => {
		const { operations, events } = fixture()
		const targets = {
			origin: { url: 'https://origin.example.test', expectedCommit: 'next' },
			platform: {
				url: 'https://platform.example.test',
				expectedCommit: 'next',
			},
			runtime: {
				url: 'https://runtime.example.test',
				expectedCommit: 'current',
			},
		}
		const healthUrls = new Set<string>()
		const checkRegions = vi.fn<typeof runRegionalHealthCheck>()
		checkRegions.mockResolvedValue({
			status: outcome === 'regional failure' ? 'failed' : 'healthy',
			lines: [],
			pendingRecovery: outcome === 'regional failure' ? ['Paris, FR'] : [],
		})
		if (outcome.startsWith('regional failure then '))
			checkRegions.mockResolvedValueOnce({
				status: 'failed',
				lines: [],
				pendingRecovery: ['Paris, FR'],
			})
		if (
			outcome === 'initially inconclusive' ||
			outcome === 'regional failure then inconclusive'
		)
			checkRegions.mockImplementation(async ({ pendingRecovery = [] }) => ({
				status: 'inconclusive',
				lines: [],
				pendingRecovery: [...pendingRecovery],
			}))
		const checkWorkerReleaseHealth = createWorkerReleaseHealthCheck({
			fetchImpl: async (url) => {
				const endpoint = new URL(String(url)).pathname
				healthUrls.add(endpoint)
				return Response.json({
					ok: true,
					status: 'ok',
					cookieSecretConfigured:
						endpoint !== '/__platform/health' ||
						outcome !== 'missing cookie secret',
					commitSha:
						endpoint === '/__runtime/health' || outcome === 'stale commit'
							? 'current'
							: 'next',
				})
			},
			pause: async () => {},
			checkRegions,
			summaryPath: '',
		})
		operations.probe = async (phase) => {
			events.push(phase)
			if (phase === 'before') return
			expect(events).toContain('promote origin o2')
			await checkWorkerReleaseHealth(targets)
		}
		if (
			[
				'healthy',
				'initially inconclusive',
				'regional failure then recovery',
			].includes(outcome)
		) {
			await runWorkerPromotion(operations)
			expect(events.at(-1)).toBe('record')
			expect(events).not.toContain('freeze')
		} else {
			await expect(runWorkerPromotion(operations)).rejects.toThrow(
				'freeze and rollback attempted',
			)
			expect(events.filter((event) => event === 'after')).toHaveLength(2)
			expect(events.slice(-4)).toEqual([
				'freeze',
				'promote platform p1',
				'pause',
				'promote origin o1',
			])
			expect(events).not.toContain('record')
		}
		expect(healthUrls).toEqual(
			new Set(['/health', '/__platform/health', '/__runtime/health']),
		)
		expect(checkRegions).toHaveBeenCalledTimes(
			outcome.startsWith('regional failure')
				? 2
				: outcome === 'healthy' || outcome === 'initially inconclusive'
					? 1
					: 0,
		)
		if (outcome.startsWith('regional failure'))
			expect(checkRegions).toHaveBeenNthCalledWith(
				2,
				expect.objectContaining({ pendingRecovery: ['Paris, FR'] }),
			)
	},
)

test.each([
	['recovery', 10_000],
	['wrong sentinel', 2_000],
	['generic 500', 2_000],
	['unmarked 503', 2_000],
	['continued overload', 10_000],
] as const)(
	'post-promotion D1 overload with %s waits %ims before checking both lanes again',
	async (scenario, delayMs) => {
		let round = 0
		const laneCalls: Array<string> = []
		const { operations, events } = fixture({
			async pause(ms) {
				events.push(`pause ${ms}`)
			},
			async probe(phase) {
				if (phase !== 'after') return
				events.push(`round ${++round}`)
				await runPackageProbes({
					mcpOrigin: 'https://mcp.example.test',
					apiOrigin: 'https://api.example.test',
					mcpToken: 'fake-mcp-token',
					apiToken: 'fake-api-token',
					packageImport: 'kody:@synthetic/probe',
				})
			},
		})
		const overload = () =>
			new Response(null, {
				status: 503,
				headers: {
					[transientOverloadHeader]: d1OverloadHeaderValue,
					'Retry-After': '5',
				},
			})
		vi.stubGlobal(
			'fetch',
			async (input: RequestInfo | URL, init?: RequestInit) => {
				const path = new URL(String(input)).pathname
				const request = JSON.parse(String(init?.body))
				if (path === '/v1/execute') {
					laneCalls.push(`API ${round}`)
					if (round === 1) {
						if (scenario === 'wrong sentinel')
							return Response.json({ structuredContent: { result: 'wrong' } })
						if (scenario === 'generic 500')
							return new Response(null, { status: 500 })
						if (scenario === 'unmarked 503')
							return new Response(null, {
								status: 503,
								headers: { 'Retry-After': '5' },
							})
						return overload()
					}
					return scenario === 'continued overload'
						? overload()
						: Response.json({
								structuredContent: { result: deploymentProbeResult },
							})
				}
				if (request.method === 'initialize') {
					laneCalls.push(`MCP ${round}`)
					if (round === 1 || scenario === 'continued overload')
						return overload()
					return Response.json({
						jsonrpc: '2.0',
						id: request.id,
						result: {
							protocolVersion: request.params.protocolVersion,
							capabilities: { tools: {} },
							serverInfo: { name: 'probe fixture', version: '1' },
						},
					})
				}
				if (request.method === 'notifications/initialized')
					return new Response(null, { status: 202 })
				expect(request.method).toBe('tools/call')
				expect(request.params.name).toBe('execute')
				return Response.json({
					jsonrpc: '2.0',
					id: request.id,
					result: {
						content: [],
						structuredContent: { result: deploymentProbeResult },
					},
				})
			},
		)
		try {
			if (scenario === 'continued overload') {
				await expect(runWorkerPromotion(operations)).rejects.toThrow(
					'freeze and rollback attempted',
				)
				expect(events.slice(-4)).toEqual([
					'freeze',
					'promote platform p1',
					'pause 2000',
					'promote origin o1',
				])
				expect(events).not.toContain('record')
			} else {
				await expect(runWorkerPromotion(operations)).resolves.toEqual({
					platform: 'p2',
					runtime: 'r1',
					origin: 'o2',
				})
				expect(events).not.toContain('freeze')
				expect(events.at(-1)).toBe('record')
			}
			expect(
				events.slice(events.indexOf('round 1'), events.indexOf('round 2') + 1),
			).toEqual(['round 1', `pause ${delayMs}`, 'round 2'])
			expect(laneCalls.sort()).toEqual(['API 1', 'API 2', 'MCP 1', 'MCP 2'])
		} finally {
			vi.unstubAllGlobals()
		}
	},
)

test('origin rollback surfaces the candidate window, restored version, and OAuth delivery runbook link', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'worker-promotion-summary-'))
	const summaryPath = join(dir, 'summary.md')
	const timestamps = [
		new Date('2026-12-27T12:00:00.000Z'),
		new Date('2026-12-27T12:01:30.000Z'),
	]
	let index = 0
	const { operations } = fixture({
		async probe(phase) {
			if (phase === 'after') throw new Error('broken package')
		},
		now: () => timestamps[index++]!,
		summaryPath,
	})
	try {
		const failure = await runWorkerPromotion(operations).catch(
			(error: unknown) => error,
		)
		expect(failure).toBeInstanceOf(AggregateError)
		const message = (failure as AggregateError).message
		expect(message).toContain('2026-12-27T12:00:00.000Z')
		expect(message).toContain('2026-12-27T12:01:30.000Z')
		expect(message).toContain('o1')
		expect(message).toContain(oauthDeliveryRollbackRunbookUrl)
		const summary = readFileSync(summaryPath, 'utf8')
		expect(summary).toContain('2026-12-27T12:00:00.000Z')
		expect(summary).toContain('2026-12-27T12:01:30.000Z')
		expect(summary).toContain('`o1`')
		expect(summary).toContain(oauthDeliveryRollbackRunbookUrl)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})

test('rollback before origin promotion omits the origin device notification recovery notice', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'worker-promotion-summary-'))
	const summaryPath = join(dir, 'summary.md')
	const { operations } = fixture({
		async promote(worker) {
			if (worker === 'platform') throw new Error('platform promote failed')
		},
		summaryPath,
	})
	try {
		const failure = await runWorkerPromotion(operations).catch(
			(error: unknown) => error,
		)
		expect(failure).toBeInstanceOf(AggregateError)
		expect((failure as AggregateError).message).not.toContain(
			oauthDeliveryRollbackRunbookUrl,
		)
		expect(() => readFileSync(summaryPath, 'utf8')).toThrow(/ENOENT/)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})

test('failed origin rollback reports the failed restore instead of claiming origin was restored', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'worker-promotion-summary-'))
	const summaryPath = join(dir, 'summary.md')
	const timestamps = [
		new Date('2026-12-27T12:00:00.000Z'),
		new Date('2026-12-27T12:01:30.000Z'),
	]
	let index = 0
	const { operations } = fixture({
		async probe(phase) {
			if (phase === 'after') throw new Error('broken package')
		},
		async promote(worker, version) {
			if (worker === 'origin' && version === 'o1') {
				throw new Error('origin restore failed')
			}
		},
		now: () => timestamps[index++]!,
		summaryPath,
	})
	try {
		const failure = await runWorkerPromotion(operations).catch(
			(error: unknown) => error,
		)
		expect(failure).toBeInstanceOf(AggregateError)
		const message = (failure as AggregateError).message
		expect(message).toContain('restore of origin version o1 failed')
		expect(message).not.toContain('restored origin version')
		expect(message).toContain(oauthDeliveryRollbackRunbookUrl)
		const summary = readFileSync(summaryPath, 'utf8')
		expect(summary).toContain('Origin restore attempt failed at')
		expect(summary).not.toContain('Restored origin version')
		expect(summary).toContain(oauthDeliveryRollbackRunbookUrl)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})
