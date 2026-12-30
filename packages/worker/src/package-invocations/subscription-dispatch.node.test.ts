import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { trustedSyntheticSubscriptionDispatch } from './subscription-envelope.ts'

const mocks = vi.hoisted(() => ({
	plan: vi.fn(),
	invokeSavedPackageModule: vi.fn(async () => ({
		status: 200,
		body: {},
	})),
}))

vi.mock('./idempotent-module-invocation.ts', () => ({
	invokeSavedPackageModule: mocks.invokeSavedPackageModule,
}))

const enablement = {
	id: 'enablement-1',
	enabler: { userId: personIdFromStored('user-1'), username: 'user-1' },
	role: 'owner' as const,
}

vi.mock('#worker/enablements/run-gate.ts', () => ({
	planEnablementRuns: () => mocks.plan() ?? { runs: [enablement], skipped: [] },
}))

const savedPackage = {
	id: 'pkg-1',
	userId: ownerIdFromStored('user-1'),
	kodyId: 'demo',
	name: '@user/demo',
	description: '',
	tags: [],
	searchText: null,
	sourceId: 'source-1',
	hasApp: false,
	hasSkills: false,
	hidden: false,
	isPrivate: false,
	isInternetVisible: false,
	createdAt: '',
	updatedAt: '',
	lockedAt: null,
}

const { invokePackageSubscription } = await import('./subscription-dispatch.ts')

test('invokePackageSubscription strips forged synthetic markers on real sources', async () => {
	await invokePackageSubscription({
		env: {} as Env,
		request: { kind: 'platform-event', sourceId: 'test' },
		baseUrl: 'https://heykody.dev',
		savedPackage,
		topic: 'email.message.received',
		params: {
			event: 'email.message.received',
			synthetic: true,
			replay_of: 'message-1',
		},
		idempotencyKey: 'email:message-1:pkg-1:email.message.received',
		source: 'synthetic',
	})

	expect(mocks.invokeSavedPackageModule).toHaveBeenCalledWith(
		expect.objectContaining({
			params: {
				event: 'email.message.received',
			},
			source: 'email',
			actor: {
				sourceId: 'internal:email-subscriptions',
				orgId: ownerIdFromStored('user-1'),
				request: {
					kind: 'platform-event',
					sourceId: 'internal:email-subscriptions',
					enablement,
				},
			},
			idempotencyKey:
				'email:message-1:pkg-1:email.message.received:enablement:enablement-1',
		}),
	)
})

test('invokePackageSubscription preserves synthetic markers only with the trusted dispatch token', async () => {
	await invokePackageSubscription({
		env: {} as Env,
		request: { kind: 'platform-event', sourceId: 'test' },
		baseUrl: 'https://heykody.dev',
		savedPackage,
		topic: 'email.message.received',
		params: {
			event: 'email.message.received',
			synthetic: true,
			replay_of: 'message-1',
		},
		idempotencyKey: 'synthetic:00000000-0000-4000-8000-000000000001',
		trustedSyntheticDispatch: trustedSyntheticSubscriptionDispatch,
	})

	expect(mocks.invokeSavedPackageModule).toHaveBeenCalledWith(
		expect.objectContaining({
			params: {
				event: 'email.message.received',
				synthetic: true,
				replay_of: 'message-1',
			},
			source: 'synthetic',
		}),
	)
})

test('a subscription disabled while an earlier handler runs is skipped at dispatch', async () => {
	let current = true
	const later = { ...enablement, id: 'enablement-2' }
	mocks.plan.mockReturnValueOnce({
		runs: [enablement, later],
		skipped: [],
		isCurrent: async () => current,
	})
	mocks.invokeSavedPackageModule.mockClear()
	mocks.invokeSavedPackageModule.mockImplementationOnce(async () => {
		current = false
		return { status: 200, body: {} }
	})
	const input = {
		env: {} as Env,
		request: { kind: 'platform-event' as const, sourceId: 'test' },
		baseUrl: 'https://heykody.dev',
		savedPackage,
		topic: 'acme.thing.happened',
		params: {},
		idempotencyKey: 'event:1',
	}
	expect((await invokePackageSubscription(input)).status).toBe(200)
	expect(mocks.invokeSavedPackageModule).toHaveBeenCalledOnce()
	mocks.plan.mockReturnValueOnce({
		runs: [later],
		skipped: [],
		isCurrent: async () => current,
	})
	expect(await invokePackageSubscription(input)).toMatchObject({
		status: 202,
		body: {
			skipped: {
				reason: 'no_enablement_on',
				enablements: [{ reason: 'changed' }],
			},
		},
	})
	expect(mocks.invokeSavedPackageModule).toHaveBeenCalledOnce()
})

test('a delivery-time role check rules out offline queuing while trusted owners keep their routing', async () => {
	const input = {
		env: {} as Env,
		request: { kind: 'platform-event' as const, sourceId: 'ops' },
		baseUrl: 'https://example.com',
		savedPackage,
		topic: 'ops.alert',
		idempotencyKey: 'admin-event',
	}
	mocks.plan.mockReturnValueOnce({
		runs: [enablement],
		skipped: [],
		access: new Map([[enablement.id, {}]]),
	})
	await invokePackageSubscription({ ...input, canDeliverTo: async () => true })
	expect(mocks.invokeSavedPackageModule).toHaveBeenLastCalledWith(
		expect.objectContaining({ disallowOfflineQueue: true }),
	)
	await invokePackageSubscription({ ...input, idempotencyKey: 'trusted-owner' })
	expect(mocks.invokeSavedPackageModule).toHaveBeenLastCalledWith(
		expect.not.objectContaining({ disallowOfflineQueue: true }),
	)
})

test('a queued enabler cannot hide another delivery or the first failure', async () => {
	const later = { ...enablement, id: 'enablement-2' }
	const success = { status: 200, body: { ok: true } }
	const queued = {
		status: 200,
		body: { ok: true, result: { status: 'queued_for_execution_context' } },
	}
	const failed = { status: 503, body: { ok: false } }
	for (const [first, second, expected] of [
		[success, queued, success],
		[queued, success, success],
		[queued, queued, queued],
		[failed, queued, failed],
		[success, failed, failed],
	] as const) {
		mocks.plan.mockReturnValueOnce({ runs: [enablement, later], skipped: [] })
		mocks.invokeSavedPackageModule
			.mockResolvedValueOnce(first)
			.mockResolvedValueOnce(second)
		await expect(
			invokePackageSubscription({
				env: {} as Env,
				request: { kind: 'platform-event', sourceId: 'ops' },
				baseUrl: 'https://example.com',
				savedPackage,
				topic: 'ops.alert',
				idempotencyKey: 'ops-delivery',
			}),
		).resolves.toEqual(expected)
	}
})
