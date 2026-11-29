import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { expect, test, vi } from 'vitest'
import {
	ownerIdFromStored,
	personIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'

const spanCalls = vi.hoisted(() => ({
	spans: [] as Array<{
		name: string
		attributes: Record<string, boolean | number | string | undefined>
	}>,
}))

vi.mock('cloudflare:workers', () => ({
	tracing: {
		enterSpan(
			name: string,
			callback: (span: {
				isTraced: boolean
				setAttribute(key: string, value?: boolean | number | string): void
				end(): void
			}) => unknown,
		) {
			const attributes: Record<string, boolean | number | string | undefined> =
				{}
			spanCalls.spans.push({ name, attributes })
			return callback({
				isTraced: true,
				setAttribute(key, value) {
					attributes[key] = value
				},
				end() {},
			})
		},
	},
}))

const {
	automationSourceForAnalytics,
	recordUsage,
	usageAttributionFieldsFromRequest,
	usageConnectionFieldsFromRequest,
	usageConnectionKey,
	usageEventBlobIndexes,
	usageEventBlobs,
} = await import('./record-usage.ts')

test('recordUsage emits kody.usage spans with attributes and skips empty userId', async () => {
	spanCalls.spans.length = 0

	await runEdge(
		recordUsage(
			{},
			{
				userId: ownerIdFromStored('user-1'),
				eventType: 'execute',
				entityId: 'pkg-1',
				durationMs: 120,
				bytes: 512,
				outcome: 'error',
			},
		),
	)
	expect(spanCalls.spans).toEqual([
		{
			name: 'kody.usage.execute',
			attributes: {
				'kody.user_id': 'user-1',
				'kody.event_type': 'execute',
				'kody.outcome': 'error',
				'kody.entity_id': 'pkg-1',
				'kody.duration_ms': 120,
				'kody.bytes': 512,
				'kody.actor_user_id': 'user-1',
			},
		},
	])

	spanCalls.spans.length = 0
	await runEdge(
		recordUsage(
			{},
			{
				userId: ownerIdFromStored('user-2'),
				eventType: 'job_run',
				outcome: 'success',
			},
		),
	)
	expect(spanCalls.spans).toEqual([
		{
			name: 'kody.usage.job_run',
			attributes: {
				'kody.user_id': 'user-2',
				'kody.event_type': 'job_run',
				'kody.outcome': 'success',
				'kody.actor_user_id': 'user-2',
			},
		},
	])

	spanCalls.spans.length = 0
	await runEdge(
		recordUsage(
			{},
			{ userId: '' as OwnerId, eventType: 'execute', outcome: 'success' },
		),
	)
	expect(spanCalls.spans).toEqual([])
})

test('usageEventBlobs default actor to org billing id and map automation sources', () => {
	const ts = '2026-09-01T00:00:00.000Z'
	expect(
		usageEventBlobs(
			{
				userId: ownerIdFromStored('org-1'),
				eventType: 'execute',
				outcome: 'success',
			},
			ts,
		)[usageEventBlobIndexes.actorUserId],
	).toBe('org-1')
	expect(
		usageEventBlobs(
			{
				userId: ownerIdFromStored('org-1'),
				eventType: 'job_run',
				outcome: 'success',
				actorUserId: '',
				automationSource: 'schedule',
			},
			ts,
		),
	).toEqual([
		'org-1',
		'job_run',
		'',
		'success',
		ts,
		'',
		'',
		'',
		'',
		'',
		'schedule',
		'',
		'',
		'',
		'',
		'',
		'',
	])
	expect(
		usageEventBlobs(
			{
				userId: ownerIdFromStored('org-1'),
				eventType: 'package_static_call',
				outcome: 'error',
				errorName: 'credential_need_undeclared',
			},
			ts,
		)[usageEventBlobIndexes.errorName],
	).toBe('credential_need_undeclared')
	// Unsupported automation sources must not take the empty-actor branch.
	const unsupported = usageEventBlobs(
		{
			userId: ownerIdFromStored('org-1'),
			eventType: 'job_run',
			outcome: 'success',
			actorUserId: '',
			automationSource: 'cron',
		},
		ts,
	)
	expect(unsupported[usageEventBlobIndexes.actorUserId]).toBe('org-1')
	expect(unsupported[usageEventBlobIndexes.automationSource]).toBe('')
})

test('usageAttributionFieldsFromRequest maps user and automation runs', () => {
	const personId = personIdFromStored('a'.repeat(64))
	const user = {
		userId: personId,
		username: 'ada',
		email: 'ada@example.com',
		displayName: 'Ada',
	}
	expect(
		usageAttributionFieldsFromRequest(
			deriveRequestContext({ user, source: { kind: 'session' } }),
		),
	).toEqual({
		actorUserId: personId,
		automationSource: '',
		connectionKey: `session:${personId}:`,
	})
	expect(
		usageAttributionFieldsFromRequest(
			deriveRequestContext({
				user,
				source: { kind: 'schedule', jobId: 'job-1' },
			}),
		),
	).toEqual({
		actorUserId: '',
		automationSource: 'schedule',
		connectionKey: 'schedule::job-1',
	})
	expect(automationSourceForAnalytics('event')).toBe('')
})

test('usageConnectionKey names the credential and its holder', () => {
	const personId = personIdFromStored('b'.repeat(64))
	const user = { userId: personId, username: 'brad' }
	const cliClientId = 'https://kody.example/oauth/cli-client-metadata.json'
	expect(
		usageConnectionKey(
			deriveRequestContext({
				user,
				source: { kind: 'mcp-oauth' },
				oauthClientId: 'slack-bot-client',
			}),
		),
	).toBe(`mcp-oauth:${personId}:slack-bot-client`)
	expect(
		usageConnectionKey(
			deriveRequestContext({
				user,
				source: { kind: 'cli' },
				oauthClientId: cliClientId,
			}),
		),
	).toBe(`cli:${personId}:${cliClientId}`)
	expect(
		usageConnectionKey(
			deriveRequestContext({
				user,
				source: { kind: 'api-token', tokenId: 'tok-1' },
				oauthClientId: 'ignored',
			}),
		),
	).toBe(`api-token:${personId}:tok-1`)
	expect(usageConnectionKey(null)).toBe('')
	expect(usageConnectionFieldsFromRequest(null)).toEqual({})
	expect(
		usageEventBlobs(
			{
				userId: ownerIdFromStored('org-1'),
				eventType: 'execute',
				outcome: 'success',
				connectionKey: `mcp-oauth:${personId}:slack-bot-client`,
			},
			'2026-10-10T00:00:00.000Z',
		)[usageEventBlobIndexes.connectionKey],
	).toBe(`mcp-oauth:${personId}:slack-bot-client`)
})

test('usageEventBlobs keep the owning org of a cross-org package-app event in blob16', () => {
	const ts = '2026-10-30T00:00:00.000Z'
	const base = {
		eventType: 'durable_object_rows_read' as const,
		outcome: 'success' as const,
		packageId: 'pkg-1',
		packageAppVisitorUserId: 'person-visitor',
	}
	expect(
		usageEventBlobs(
			{
				...base,
				userId: ownerIdFromStored('org-visitor'),
				packageAppOwnerOrgId: 'org-publisher',
			},
			ts,
		)[usageEventBlobIndexes.packageAppOwnerOrgId],
	).toBe('org-publisher')
	expect(
		usageEventBlobs(
			{
				...base,
				userId: ownerIdFromStored('org-publisher'),
				packageAppOwnerOrgId: 'org-publisher',
			},
			ts,
		)[usageEventBlobIndexes.packageAppOwnerOrgId],
	).toBe('')
	expect(
		usageEventBlobs(
			{ ...base, userId: ownerIdFromStored('org-publisher') },
			ts,
		),
	).toHaveLength(17)
})

test('usageEventBlobs name the agent profile behind a package-app visit in blob17', () => {
	const ts = '2026-11-27T00:00:00.000Z'
	const base = {
		userId: ownerIdFromStored('org-publisher'),
		eventType: 'durable_object_rows_read' as const,
		outcome: 'success' as const,
		packageId: 'pkg-1',
	}
	const profileOf = (event: Parameters<typeof usageEventBlobs>[0]) =>
		usageEventBlobs(event, ts)[usageEventBlobIndexes.packageAppVisitorProfileId]
	expect(usageEventBlobIndexes.packageAppVisitorProfileId).toBe(16)
	expect(
		profileOf({
			...base,
			packageAppVisitorUserId: 'person-visitor',
			packageAppVisitorProfileId: 'prf_research',
		}),
	).toBe('prf_research')
	// The person visiting themselves, and units with no known visitor.
	expect(
		profileOf({ ...base, packageAppVisitorUserId: 'person-visitor' }),
	).toBe('')
	expect(
		profileOf({
			...base,
			packageAppVisitorUserId: '',
			packageAppVisitorProfileId: 'prf_research',
		}),
	).toBe('')
	expect(
		profileOf({ ...base, packageAppVisitorProfileId: 'prf_research' }),
	).toBe('')
})
