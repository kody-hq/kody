import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	assertPreviewWorkerScriptName,
	previewWorkerLogsNotConfiguredError,
	queryPreviewWorkerLogs,
} from '#worker/admin/preview-worker-logs.ts'
import { auditEventSummaries } from '#worker/test-support/audit-log-spy.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { adminPreviewWorkerLogsQueryCapability } from './admin-preview-worker-logs-query.ts'

function createContext(roles: Array<string>, envOverrides: Partial<Env> = {}) {
	return {
		env: {
			CLOUDFLARE_ACCOUNT_ID: 'cf-account-123',
			CLOUDFLARE_API_TOKEN: 'existing-app-token-must-not-be-used',
			...envOverrides,
		} as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://example.com',
			user: {
				userId: personIdFromStored(
					testStableUserIdFromEmail('admin@example.com'),
				),
				email: 'admin@example.com',
				displayName: 'admin',
				roles,
			},
		}),
	}
}

test('script name guard allows only ^kody-pr-\\d+$ and rejects production/staging workers', async () => {
	expect(assertPreviewWorkerScriptName('kody-pr-5750')).toBe('kody-pr-5750')
	expect(assertPreviewWorkerScriptName('  kody-pr-42  ')).toBe('kody-pr-42')

	const forbiddenNames = [
		'kody-production',
		'kody-platform',
		'kody-runtime',
		'kody-staging',
		'kody-jobs-pr-5750',
		'kody-pr-5750-extra',
		'kody-pr-',
		'kody-pr-abc',
		'../kody-production',
		'',
	]
	for (const scriptName of forbiddenNames) {
		expect(() => assertPreviewWorkerScriptName(scriptName)).toThrow(
			/Invalid preview Worker scriptName/,
		)
		await expect(
			adminPreviewWorkerLogsQueryCapability.handler(
				{ scriptName },
				createContext(['admin'], {
					CLOUDFLARE_OBSERVABILITY_READ_TOKEN: 'obs-token',
				}),
			),
		).rejects.toThrow(/scriptName must match \^kody-pr-\\d\+\$/)
		await expect(
			queryPreviewWorkerLogs({
				env: {
					CLOUDFLARE_ACCOUNT_ID: 'cf-account-123',
					CLOUDFLARE_OBSERVABILITY_READ_TOKEN: 'obs-token',
				},
				scriptName,
			}),
		).rejects.toThrow(/Invalid preview Worker scriptName/)
	}
})

test('fails closed without throwing when CLOUDFLARE_OBSERVABILITY_READ_TOKEN is unset and never falls back to CLOUDFLARE_API_TOKEN', async () => {
	let fetchCalled = false
	const fetcher = {
		fetch: async () => {
			fetchCalled = true
			return Response.json({ success: true, result: { events: [] } })
		},
	} as unknown as Fetcher

	const result = await queryPreviewWorkerLogs({
		env: {
			CLOUDFLARE_ACCOUNT_ID: 'cf-account-123',
			CLOUDFLARE_OBSERVABILITY_READ_TOKEN: undefined,
		},
		scriptName: 'kody-pr-5750',
		now: new Date('2026-12-01T00:00:00.000Z'),
		fetcher,
	})

	expect(fetchCalled).toBe(false)
	expect(result).toEqual({
		ok: false,
		configured: false,
		error: previewWorkerLogsNotConfiguredError,
		scriptName: 'kody-pr-5750',
		window: {
			from: '2026-11-30T23:45:00.000Z',
			to: '2026-12-01T00:00:00.000Z',
		},
		totalReturned: 0,
		truncated: false,
		events: [],
	})

	// Through the admin capability handler with CLOUDFLARE_API_TOKEN present
	// but CLOUDFLARE_OBSERVABILITY_READ_TOKEN unset: still fails closed and audits.
	const capResult = await adminPreviewWorkerLogsQueryCapability.handler(
		{ scriptName: 'kody-pr-5750' },
		createContext(['admin'], {
			CLOUDFLARE_OBSERVABILITY_READ_TOKEN: undefined,
		}),
	)
	expect(capResult.ok).toBe(false)
	expect(capResult.configured).toBe(false)
	expect(capResult.error).toBe(previewWorkerLogsNotConfiguredError)
	expect(auditEventSummaries()).toContain('adminPreviewWorkerLogsQuery:failure')
})

test('queries Cloudflare Workers Observability with CLOUDFLARE_OBSERVABILITY_READ_TOKEN and normalizes events', async () => {
	let capturedUrl = ''
	let capturedAuth = ''
	let capturedBody: Record<string, unknown> | null = null

	const fetcher = {
		fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
			capturedUrl = typeof input === 'string' ? input : input.toString()
			capturedAuth = new Headers(init?.headers).get('authorization') ?? ''
			capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<
				string,
				unknown
			>
			return Response.json({
				success: true,
				result: {
					events: {
						events: [
							{
								timestamp: 1_764_547_100_000,
								$metadata: {
									level: 'error',
									message:
										'{"event":"handled_error","label":"test-label","error":"Boom"}',
									requestId: 'req-1',
								},
								$workers: {
									outcome: 'ok',
									event: { response: { status: 200 } },
								},
							},
						],
					},
				},
			})
		},
	} as unknown as Fetcher

	const result = await queryPreviewWorkerLogs({
		env: {
			CLOUDFLARE_ACCOUNT_ID: 'cf-account-123',
			CLOUDFLARE_OBSERVABILITY_READ_TOKEN: 'obs-read-only-token',
		},
		scriptName: 'kody-pr-5750',
		windowMinutes: 30,
		limit: 50,
		messageContains: 'handled_error',
		level: 'error',
		now: new Date('2026-12-01T00:00:00.000Z'),
		fetcher,
	})

	expect(capturedUrl).toBe(
		'https://api.cloudflare.com/client/v4/accounts/cf-account-123/workers/observability/telemetry/query',
	)
	expect(capturedAuth).toBe('Bearer obs-read-only-token')
	expect(capturedBody).toMatchObject({
		view: 'events',
		dry: true,
		limit: 51,
		parameters: {
			datasets: ['cloudflare-workers'],
			filters: [
				{
					key: '$metadata.service',
					operation: 'eq',
					type: 'string',
					value: 'kody-pr-5750',
				},
				{
					key: '$metadata.level',
					operation: 'eq',
					type: 'string',
					value: 'error',
				},
				{
					key: '$metadata.message',
					operation: 'includes',
					type: 'string',
					value: 'handled_error',
				},
			],
		},
	})
	expect(result).toEqual({
		ok: true,
		configured: true,
		error: null,
		scriptName: 'kody-pr-5750',
		window: {
			from: '2026-11-30T23:30:00.000Z',
			to: '2026-12-01T00:00:00.000Z',
		},
		totalReturned: 1,
		truncated: false,
		events: [
			{
				timestamp: '2025-11-30T23:58:20.000Z',
				level: 'error',
				message:
					'{"event":"handled_error","label":"test-label","error":"Boom"}',
				requestId: 'req-1',
				outcome: 'ok',
				statusCode: 200,
			},
		],
	})
})

test('marks truncated only when more than limit events are returned', async () => {
	const makeEvent = (n: number) => ({
		timestamp: 1_764_547_100_000 + n,
		$metadata: { level: 'info', message: `event-${n}` },
	})
	const fetcherWith = (count: number) =>
		({
			fetch: async () =>
				Response.json({
					success: true,
					result: {
						events: {
							events: Array.from({ length: count }, (_, i) => makeEvent(i)),
						},
					},
				}),
		}) as unknown as Fetcher

	const exact = await queryPreviewWorkerLogs({
		env: {
			CLOUDFLARE_ACCOUNT_ID: 'cf-account-123',
			CLOUDFLARE_OBSERVABILITY_READ_TOKEN: 'obs-token',
		},
		scriptName: 'kody-pr-5750',
		limit: 2,
		fetcher: fetcherWith(2),
	})
	expect(exact.ok).toBe(true)
	expect(exact.totalReturned).toBe(2)
	expect(exact.truncated).toBe(false)

	const overflow = await queryPreviewWorkerLogs({
		env: {
			CLOUDFLARE_ACCOUNT_ID: 'cf-account-123',
			CLOUDFLARE_OBSERVABILITY_READ_TOKEN: 'obs-token',
		},
		scriptName: 'kody-pr-5750',
		limit: 2,
		fetcher: fetcherWith(3),
	})
	expect(overflow.ok).toBe(true)
	expect(overflow.totalReturned).toBe(2)
	expect(overflow.truncated).toBe(true)
})

test('adminPreviewWorkerLogsQuery enforces admin role', async () => {
	await expect(
		adminPreviewWorkerLogsQueryCapability.handler(
			{ scriptName: 'kody-pr-5750' },
			createContext([]),
		),
	).rejects.toThrow('lacks required role "admin"')
})
