import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { validateStatusPushProof } from '@kody-internal/shared/status-push-proof.ts'
import { afterEach, expect, test, vi } from 'vitest'
import { callerCanAccessCapability } from '#mcp/capabilities/access-control.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { adminStatusIncidentCapability } from './admin-status-incident.ts'
import { adminStatusPushEnrollmentCapability } from './admin-status-push-enrollment.ts'

const email = 'admin@example.com'
const caller = (roles: Array<'admin'>) =>
	createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://example.com',
		user: {
			userId: personIdFromStored(testStableUserIdFromEmail(email)),
			email,
			roles,
			displayName: 'Admin',
		},
	})
const secret = 'test-status-bearer'
const ctx = {
	env: {
		STATUS_INCIDENT_EVENT_SECRET: secret,
		STATUS_MANUAL_INCIDENT_ORIGIN: 'https://status.example.com',
	} as unknown as Env,
	callerContext: caller(['admin']),
}

afterEach(() => vi.unstubAllGlobals())

test('status mutations and push enrollment require site-admin access and deny context runs', () => {
	for (const capability of [
		adminStatusIncidentCapability,
		adminStatusPushEnrollmentCapability,
	]) {
		expect(callerCanAccessCapability(caller([]), capability)).toBe(false)
		expect(callerCanAccessCapability(caller(['admin']), capability)).toBe(true)
		expect(capability.contextRuns).toBe('deny')
	}
})

test('publishes only reviewed public copy and uses status maintenance, not a package', async () => {
	const fetcher = vi
		.fn<typeof fetch>()
		.mockImplementation(async () => Response.json({ incidents: [] }))
	vi.stubGlobal('fetch', fetcher)
	const args = {
		action: 'create',
		title: 'Requests delayed',
		bodyMarkdown: 'Investigating.',
		impact: 'degraded',
	}
	await expect(
		adminStatusIncidentCapability.handler(args, ctx),
	).rejects.toThrow('confirmPublic')
	await expect(
		adminStatusIncidentCapability.handler(
			{ ...args, confirmPublic: true, note: '@private' },
			ctx,
		),
	).rejects.toThrow('private identifier')
	expect(fetcher).not.toHaveBeenCalled()
	await expect(
		adminStatusIncidentCapability.handler(
			{ ...args, confirmPublic: true },
			ctx,
		),
	).resolves.toEqual({ incidents: [] })
	expect(fetcher.mock.calls[0]?.[0]).toEqual(
		new URL('https://status.example.com/__maintenance/manual-incidents'),
	)
	expect(
		new Headers(fetcher.mock.calls[0]?.[1]?.headers).get('Authorization'),
	).toBe(`Bearer ${secret}`)
})

test('admin enrollment produces a short-lived proof that status can verify without the API', async () => {
	const enrollment = await adminStatusPushEnrollmentCapability.handler({}, ctx)
	expect(await validateStatusPushProof(enrollment.proof, secret)).toMatchObject(
		{ expiresAt: Date.parse(enrollment.expiresAt) },
	)
	expect(
		await validateStatusPushProof(enrollment.proof, 'different-secret'),
	).toBeNull()
})

test('corrected incidents require reviewed inputs and carry server-derived audit attribution', async () => {
	const fetcher = vi
		.fn<typeof fetch>()
		.mockResolvedValue(Response.json({ incidents: [] }))
	vi.stubGlobal('fetch', fetcher)
	const adminCtx = {
		...ctx,
		env: {
			...ctx.env,
			APP_DB: {
				prepare: () => ({
					bind: () => ({
						first: async () => ({ id: 1, email, username: 'admin' }),
					}),
				}),
			},
		} as unknown as Env,
	}
	await expect(
		adminStatusIncidentCapability.handler(
			{ action: 'exclude', id: 17, confirmPublic: true },
			adminCtx,
		),
	).rejects.toThrow('public reason')
	await expect(
		adminStatusIncidentCapability.handler(
			{ action: 'exclude', id: 17, reason: 'probe false positive' },
			adminCtx,
		),
	).rejects.toThrow('confirmPublic')
	await expect(
		adminStatusIncidentCapability.handler(
			{ action: 'attach', id: 1, confirmPublic: true },
			adminCtx,
		),
	).rejects.toThrow('one component')
	expect(fetcher).not.toHaveBeenCalled()
	await adminStatusIncidentCapability.handler(
		{
			action: 'exclude',
			id: 17,
			reason: 'probe false positive',
			confirmPublic: true,
		},
		adminCtx,
	)
	expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({
		action: 'exclude',
		id: 17,
		reason: 'probe false positive',
		confirmPublic: true,
		actor: personIdFromStored(testStableUserIdFromEmail(email)),
	})
})

test('admin list preserves attached incident metadata from status maintenance', async () => {
	const incidents = [
		{
			id: 1,
			title: 'Retrospective',
			bodyMarkdown: 'Published body.',
			impact: 'major_outage',
			components: [],
			startedAt: '2026-12-05T08:01:12.000Z',
			resolvedAt: '2026-12-05T08:01:13.000Z',
			updates: [],
			attachment: {
				component: 'package_execution',
				windows: [
					{
						startedAt: '2026-12-04T19:15:00.000Z',
						resolvedAt: '2026-12-04T21:12:00.000Z',
					},
				],
			},
		},
	]
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockResolvedValue(Response.json({ incidents })),
	)
	await expect(
		adminStatusIncidentCapability.handler({ action: 'list' }, ctx),
	).resolves.toEqual({ incidents })
})

test('does not follow status redirects or accept them as a successful list', async () => {
	const fetcher = vi
		.fn<typeof fetch>()
		.mockResolvedValue(Response.redirect('https://elsewhere.example.com', 307))
	vi.stubGlobal('fetch', fetcher)
	await expect(
		adminStatusIncidentCapability.handler({ action: 'list' }, ctx),
	).rejects.toThrow('Status worker did not accept the operation.')
	expect(fetcher).toHaveBeenCalledTimes(1)
	expect(fetcher.mock.calls[0]?.[1]?.redirect).toBe('manual')
})

test('publishes reviewed retrospective copy for an existing probe incident', async () => {
	const publishedAt = '2026-09-02T22:00:00.000Z'
	const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
		Response.json({
			ok: true,
			incident: { id: 7, retrospective: { publishedAt } },
		}),
	)
	vi.stubGlobal('fetch', fetcher)
	const retrospective = {
		whatHappened: 'Probes failed.',
		impact: 'Requests timed out.',
		timeline: [{ at: '21:00 UTC', note: 'Incident opened.' }],
		cause: 'Overload.',
		whatWeDid: 'Restored capacity.',
		whatWeWillChange: 'Adjust alerts.',
	}
	const args = {
		action: 'retrospective',
		id: 7,
		retrospective,
		confirmPublic: true,
	}
	for (const invalid of [
		{ ...args, confirmPublic: false },
		{ ...args, id: undefined },
		{ ...args, retrospective: undefined },
		{ ...args, retrospective: { ...retrospective, timeline: [] } },
		{ ...args, retrospective: { ...retrospective, cause: 'x'.repeat(2001) } },
		{
			...args,
			retrospective: {
				...retrospective,
				timeline: [{ at: '21:00 UTC', note: '@private' }],
			},
		},
	]) {
		await expect(
			adminStatusIncidentCapability.handler(invalid, ctx),
		).rejects.toThrow(
			/confirmPublic|incident id|body must|timeline|cause|private identifier/,
		)
	}
	expect(fetcher).not.toHaveBeenCalled()
	await expect(
		adminStatusIncidentCapability.handler(args, ctx),
	).resolves.toEqual({ incidents: [], publishedAt })
	expect(fetcher).toHaveBeenCalledWith(
		new URL(
			'https://status.example.com/__maintenance/incidents/7/retrospective',
		),
		expect.objectContaining({
			method: 'POST',
			redirect: 'manual',
			headers: expect.objectContaining({ Authorization: `Bearer ${secret}` }),
		}),
	)
	expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual(
		retrospective,
	)
	for (const incident of [
		{ id: 8, retrospective: { publishedAt } },
		{ id: 7, retrospective: null },
		{ id: 7, retrospective: { publishedAt: 'invalid' } },
	]) {
		fetcher.mockResolvedValueOnce(Response.json({ ok: true, incident }))
		await expect(
			adminStatusIncidentCapability.handler(args, ctx),
		).rejects.toThrow('invalid response')
	}
	fetcher.mockResolvedValueOnce(new Response(null, { status: 409 }))
	await expect(
		adminStatusIncidentCapability.handler(args, ctx),
	).rejects.toThrow('resolved')
})
