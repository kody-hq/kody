import * as Effect from 'effect/Effect'
import { expect, test, vi } from 'vitest'
import type { RunRecord } from '#worker/run-records/types.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { scanWebhookVerification as scanWebhookVerificationEffect } from './verification-scan.ts'

const scanWebhookVerification = (
	...args: Parameters<typeof scanWebhookVerificationEffect>
) => Effect.runPromise(scanWebhookVerificationEffect(...args))

const mocks = vi.hoisted(() => ({
	listRunRecords: vi.fn(),
	loadPackageManifestBySourceId: vi.fn(),
}))

vi.mock('#worker/run-records/service.ts', () => ({
	listRunRecords: mocks.listRunRecords,
}))

vi.mock('#worker/package-registry/source.ts', () => ({
	loadPackageManifestBySourceId: mocks.loadPackageManifestBySourceId,
}))

function manifest(webhooks: Array<Record<string, unknown>>) {
	return { manifest: { name: '@x/pkg', kody: { webhooks } } }
}

function delivery(input: {
	endpointId: string
	startedAt: string
	status: 'success' | 'error'
}): RunRecord {
	return {
		id: crypto.randomUUID(),
		surface: 'webhook',
		status: input.status,
		name: null,
		packageId: null,
		kodyId: null,
		sourceId: null,
		publishedCommit: null,
		storageId: null,
		jobId: null,
		workflowId: null,
		invocationId: null,
		sessionId: null,
		idempotencyKey: null,
		parentRunId: null,
		startedAt: input.startedAt,
		finishedAt: null,
		durationMs: null,
		errorName: null,
		errorMessage: null,
		errorTriage: null,
		triageNote: null,
		triagedAt: null,
		triagedBy: null,
		startedBy: null,
		metadata: { endpointId: input.endpointId, httpStatus: 202 },
		logCount: 0,
	}
}

test('the scan lists live webhooks that rely on the URL secret alone, with their recent deliveries', async () => {
	const endpointRows = [
		{
			id: 'ep-relay',
			enabled: 1,
			user_id: 'org-kent',
			package_id: 'pkg-desk',
			webhook_name: 'relay',
			owner_slug: 'kentcdodds',
			kody_id: 'pr-desk',
			source_id: 'src-desk',
		},
		{
			id: 'ep-stripe',
			enabled: 1,
			user_id: 'org-kent',
			package_id: 'pkg-stripe',
			webhook_name: 'stripe',
			owner_slug: 'kentcdodds',
			kody_id: 'stripe-alerts',
			source_id: 'src-stripe',
		},
		{
			id: 'ep-github',
			enabled: 1,
			user_id: 'org-kent',
			package_id: 'pkg-desk',
			webhook_name: 'github-pr',
			owner_slug: 'kentcdodds',
			kody_id: 'pr-desk',
			source_id: 'src-desk',
		},
		{
			id: 'ep-gone',
			enabled: 1,
			user_id: 'org-kent',
			package_id: 'pkg-desk',
			webhook_name: 'removed',
			owner_slug: 'kentcdodds',
			kody_id: 'pr-desk',
			source_id: 'src-desk',
		},
		{
			id: 'ep-upload',
			enabled: 0,
			user_id: 'org-ada',
			package_id: 'pkg-planner',
			webhook_name: 'upload',
			owner_slug: 'ada',
			kody_id: 'feature-planner',
			source_id: 'src-planner',
		},
		{
			id: 'ep-broken',
			enabled: 1,
			user_id: 'org-ada',
			package_id: 'pkg-broken',
			webhook_name: 'hook',
			owner_slug: 'ada',
			kody_id: 'broken',
			source_id: 'src-broken',
		},
	]
	const prepared: Array<string> = []
	const endpointWhereClause = (sql: string) => {
		const whereIndex = sql.indexOf('WHERE e.id > ?')
		const orderByIndex = sql.indexOf('ORDER BY', whereIndex)
		return sql.slice(whereIndex, orderByIndex)
	}
	const env = {
		APP_DB: {
			prepare(sql: string) {
				prepared.push(sql)
				const statement = {
					bind() {
						return statement
					},
					async all() {
						return { results: endpointRows }
					},
				}
				return statement
			},
		},
	} as unknown as Env
	mocks.loadPackageManifestBySourceId.mockImplementation(
		(input: { sourceId: string }) => {
			switch (input.sourceId) {
				case 'src-stripe':
					return Effect.succeed(
						manifest([{ name: 'stripe', export: './stripe' }]),
					)
				case 'src-desk':
					return Effect.succeed(
						manifest([
							{
								name: 'github-pr',
								export: './github',
								verification: {
									type: 'hmac-sha256',
									header: 'x-hub-signature-256',
									encoding: 'hex',
									prefix: 'sha256=',
								},
							},
							{
								name: 'relay',
								export: './relay',
								verification: { type: 'url-secret' },
							},
						]),
					)
				case 'src-planner':
					return Effect.succeed(
						manifest([{ name: 'upload', export: './upload' }]),
					)
				default:
					return Effect.fail(new Error('manifest unavailable'))
			}
		},
	)
	const runsByOwner: Record<string, Array<RunRecord>> = {
		'org-kent': [
			delivery({
				endpointId: 'ep-stripe',
				startedAt: '2026-10-12T05:10:30.000Z',
				status: 'success',
			}),
			delivery({
				endpointId: 'ep-stripe',
				startedAt: '2026-10-12T04:00:00.000Z',
				status: 'success',
			}),
			delivery({
				endpointId: 'ep-stripe',
				startedAt: '2026-10-12T03:14:00.000Z',
				status: 'error',
			}),
			delivery({
				endpointId: 'ep-github',
				startedAt: '2026-10-12T05:00:00.000Z',
				status: 'success',
			}),
		],
		'org-ada': [],
	}
	mocks.listRunRecords.mockImplementation((input: { userId: string }) =>
		Effect.succeed({
			runs: runsByOwner[input.userId] ?? [],
			nextCursor: null,
		}),
	)
	consoleWarn.mockImplementation(() => {})

	const scan = await scanWebhookVerification({
		env,
		since: '2026-10-11T00:00:00-06:00',
		includeSignature: false,
	})

	const defaultSql = prepared[0] ?? ''
	const defaultWhere = endpointWhereClause(defaultSql)
	expect(defaultWhere).toContain("state <> 'off'")
	expect(defaultSql).toContain('AS enabled')
	expect(defaultSql).toContain('e.deleted_at IS NULL')
	expect(consoleWarn).toHaveBeenCalledWith(
		'webhook-verification-scan-manifest-failed',
		expect.objectContaining({ sourceId: 'src-broken' }),
	)
	expect(scan).toMatchObject({
		since: '2026-10-11T06:00:00.000Z',
		endpointsScanned: 6,
		ownersFailed: [],
		truncated: false,
		totals: {
			implicit_url_secret: 2,
			url_secret: 1,
			signature: 1,
			undeclared: 1,
			manifest_unavailable: 1,
			implicitUrlSecretOwners: 2,
			implicitUrlSecretDelivered: 2,
		},
	})
	expect(
		scan.endpoints.map((row) => [
			row.ownerSlug,
			row.packageKodyId,
			row.webhookName,
			row.status,
			row.delivered,
		]),
	).toEqual([
		['ada', 'broken', 'hook', 'manifest_unavailable', 0],
		['ada', 'feature-planner', 'upload', 'implicit_url_secret', 0],
		['kentcdodds', 'pr-desk', 'relay', 'url_secret', 0],
		['kentcdodds', 'pr-desk', 'removed', 'undeclared', 0],
		['kentcdodds', 'stripe-alerts', 'stripe', 'implicit_url_secret', 2],
	])
	expect(
		scan.endpoints.find((row) => row.endpointId === 'ep-stripe'),
	).toMatchObject({
		verification: null,
		lastDeliveredAt: '2026-10-12T05:10:30.000Z',
	})
	expect(
		scan.endpoints.find((row) => row.endpointId === 'ep-relay')?.verification,
	).toEqual({ type: 'url-secret', header: null, secretName: null })

	expect(
		scan.endpoints.find((row) => row.endpointId === 'ep-upload')?.enabled,
	).toBe(false)

	const withSignature = await scanWebhookVerification({
		env,
		since: '2026-10-11T06:00:00.000Z',
		includeSignature: true,
		includeDisabled: true,
	})
	const includeDisabledSql = prepared.at(-1) ?? ''
	const includeDisabledWhere = endpointWhereClause(includeDisabledSql)
	expect(includeDisabledWhere).not.toContain("state <> 'off'")
	expect(includeDisabledSql).toContain('AS enabled')
	expect(includeDisabledSql).toContain('e.deleted_at IS NULL')
	expect(
		withSignature.endpoints.find((row) => row.endpointId === 'ep-github'),
	).toMatchObject({
		status: 'signature',
		enabled: true,
		verification: {
			type: 'hmac-sha256',
			header: 'x-hub-signature-256',
			secretName: null,
		},
		delivered: 1,
	})
})
