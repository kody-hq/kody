import type * as PackageAppAuthorityModule from './package-app-authority.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import type * as FacetNames from '#mcp/app-runner-facet-names.ts'

const mockModule = vi.hoisted(() => ({
	buildPackageAppWorker: vi.fn(),
	createMcpCallerContext: vi.fn(),
	buildFacetName: vi.fn<typeof FacetNames.buildFacetName>(
		(value) => value?.trim() || 'main',
	),
	getSavedPackageById: vi.fn(),
	getEntitySourceById: vi.fn(),
	loadPackageSourceBySourceId: vi.fn(),
	loadPublishedCredentialNeeds: vi.fn(async () => []),
	loadPackageAppRunsAs: vi.fn(),
	isPersonalOrg: vi.fn(),
}))

vi.mock('#worker/orgs/is-personal-org.ts', () => ({
	isPersonalOrg: (...args: Array<unknown>) => mockModule.isPersonalOrg(...args),
}))

vi.mock(
	'#worker/credentials/credential-needs-closure.ts',
	async (importOriginal) => ({
		...(await importOriginal<
			typeof import('#worker/credentials/credential-needs-closure.ts')
		>()),
		loadPublishedCredentialNeeds: mockModule.loadPublishedCredentialNeeds,
	}),
)

vi.mock('./package-app-authority.ts', async (importOriginal) => ({
	...(await importOriginal<typeof PackageAppAuthorityModule>()),
	loadPackageAppRunsAs: (...args: Array<unknown>) =>
		mockModule.loadPackageAppRunsAs(...args),
}))

vi.mock('#mcp/context.ts', () => ({
	createMcpCallerContext: (...args: Array<unknown>) =>
		mockModule.createMcpCallerContext(...args),
}))

vi.mock('#mcp/app-runner-facet-names.ts', () => ({
	buildFacetName: (...args: Parameters<typeof FacetNames.buildFacetName>) =>
		mockModule.buildFacetName(...args),
}))

vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageById: (...args: Array<unknown>) =>
		mockModule.getSavedPackageById(...args),
}))

vi.mock('#worker/repo/entity-sources.ts', () => ({
	getEntitySourceById: (...args: Array<unknown>) =>
		mockModule.getEntitySourceById(...args),
}))

vi.mock('#worker/package-registry/source.ts', () => ({
	loadPackageSourceBySourceId: (...args: Array<unknown>) =>
		mockModule.loadPackageSourceBySourceId(...args),
	loadServingPackageSourceBySourceId: (...args: Array<unknown>) =>
		mockModule.loadPackageSourceBySourceId(...args),
}))

vi.mock('./package-app.ts', () => ({
	buildPackageAppWorker: (...args: Array<unknown>) =>
		mockModule.buildPackageAppWorker(...args),
}))

const {
	PackageRealtimeSession,
	realtimeBackpressureLimits,
	resolvePackageAppWorkerBuildInput,
	resolvePackageAppWorkerCacheKey,
} = await import('./realtime-session.ts')

function createBackpressureSession() {
	const sessionId = 'receiver'
	const socket = {
		bufferedAmount: realtimeBackpressureLimits.coalesceHighWaterBytes + 1,
		readyState: WebSocket.OPEN,
		send: vi.fn(),
		close: vi.fn(),
	}
	const realtime = Object.assign(
		Object.create(PackageRealtimeSession.prototype),
		{
			closeRevokedMembers: async () => new Set<string>(),
			getSocketBySessionId: () => socket,
			pendingRealtimeMessages: new Map(),
			schedulePendingRealtimeFlush: vi.fn(),
			stateSnapshot: { sessions: { [sessionId]: { access: 'receive' } } },
		},
	) as {
		sendToSession(id: string, message: string, key: string): Promise<unknown>
		flushPendingRealtimeMessages(
			id: string,
			pending: { bytes: number },
		): Promise<void>
		pendingRealtimeMessages: Map<string, { bytes: number; attempts: number }>
	}
	return { realtime, sessionId, socket }
}

test('coalesced queue counts multibyte keys and payloads against its UTF-8 byte cap', async () => {
	const { realtime, sessionId, socket } = createBackpressureSession()
	const { maxOutboundBufferedBytes } = realtimeBackpressureLimits
	const entries = 8
	const keyPrefix = '鍵'
	const keyBytes = Buffer.byteLength(keyPrefix + '0')
	const payload = 'é'.repeat(
		(maxOutboundBufferedBytes / entries - keyBytes) / 2,
	)
	for (let index = 0; index < entries; index++) {
		await expect(
			realtime.sendToSession(sessionId, payload, keyPrefix + index),
		).resolves.toEqual({ delivered: false, reason: 'coalesced' })
	}
	expect(realtime.pendingRealtimeMessages.get(sessionId)?.bytes).toBe(
		maxOutboundBufferedBytes,
	)
	await expect(
		realtime.sendToSession(sessionId, payload, keyPrefix + '0'),
	).resolves.toEqual({ delivered: false, reason: 'coalesced' })
	await expect(
		realtime.sendToSession(sessionId, '', keyPrefix + '8'),
	).resolves.toEqual({
		delivered: false,
		reason: 'slow_consumer',
	})
	expect(socket.close).toHaveBeenCalledExactlyOnceWith(1008, 'slow-consumer')
	expect(realtime.pendingRealtimeMessages.size).toBe(0)
})

test.each([false, true])(
	'coalesced flush closes only a socket that is still backed up on the final attempt (drained: %s)',
	async (drained) => {
		const { realtime, sessionId, socket } = createBackpressureSession()
		await realtime.sendToSession(sessionId, 'latest', 'pose')
		const pending = realtime.pendingRealtimeMessages.get(sessionId)!
		for (
			let attempt = 1;
			attempt < realtimeBackpressureLimits.maxCoalescedFlushAttempts;
			attempt++
		) {
			await realtime.flushPendingRealtimeMessages(sessionId, pending)
		}
		expect(realtime.pendingRealtimeMessages.get(sessionId)).toBe(pending)
		expect(socket.close).not.toHaveBeenCalled()
		if (drained) socket.bufferedAmount = 0

		await realtime.flushPendingRealtimeMessages(sessionId, pending)

		expect(realtime.pendingRealtimeMessages.size).toBe(0)
		if (drained) {
			expect(socket.send).toHaveBeenCalledExactlyOnceWith('latest')
			expect(socket.close).not.toHaveBeenCalled()
		} else {
			expect(socket.send).not.toHaveBeenCalled()
			expect(socket.close).toHaveBeenCalledExactlyOnceWith(
				1008,
				'slow-consumer',
			)
		}
	},
)

test('partial coalesced flush on the final attempt renews the retry budget', async () => {
	const { realtime, sessionId, socket } = createBackpressureSession()
	const { coalesceHighWaterBytes, maxCoalescedFlushAttempts } =
		realtimeBackpressureLimits
	await realtime.sendToSession(sessionId, 'first', 'first-key')
	await realtime.sendToSession(sessionId, 'second', 'second-key')
	const pending = realtime.pendingRealtimeMessages.get(sessionId)!
	for (let attempt = 1; attempt < maxCoalescedFlushAttempts; attempt++) {
		await realtime.flushPendingRealtimeMessages(sessionId, pending)
	}
	socket.bufferedAmount = coalesceHighWaterBytes
	socket.send.mockImplementationOnce(() => {
		socket.bufferedAmount += Buffer.byteLength('first')
	})

	await realtime.flushPendingRealtimeMessages(sessionId, pending)

	expect(socket.send).toHaveBeenCalledExactlyOnceWith('first')
	expect(socket.close).not.toHaveBeenCalled()
	expect(realtime.pendingRealtimeMessages.get(sessionId)).toBe(pending)
	expect(pending.attempts).toBe(0)

	socket.bufferedAmount = 0
	await realtime.flushPendingRealtimeMessages(sessionId, pending)

	expect(socket.send.mock.calls).toEqual([['first'], ['second']])
	expect(socket.close).not.toHaveBeenCalled()
	expect(realtime.pendingRealtimeMessages.size).toBe(0)
})

beforeEach(() => {
	mockModule.loadPackageAppRunsAs.mockResolvedValue({
		status: 'ready',
		personId: 'person-1',
		role: 'member',
	})
})

const binding = {
	userId: ownerIdFromStored('user-1'),
	packageId: 'package-1',
	kodyId: 'example',
	sourceId: 'source-1',
	baseUrl: 'https://example.com',
}

test('resolvePackageAppWorkerCacheKey encodes binding identity and published commit state', async () => {
	const env = {
		APP_DB: {} as D1Database,
	} as Env

	mockModule.isPersonalOrg.mockResolvedValue(false)
	mockModule.getEntitySourceById.mockReset()
	mockModule.getEntitySourceById.mockResolvedValue({
		id: 'source-1',
		user_id: ownerIdFromStored('user-1'),
		entity_kind: 'package',
		entity_id: 'package-1',
		repo_id: 'repo-1',
		published_commit: 'commit-2',
		indexed_commit: 'commit-2',
		manifest_path: 'package.json',
		source_root: '/',
		created_at: '2026-04-20T00:00:00.000Z',
		updated_at: '2026-04-20T00:00:00.000Z',
	})

	const publishedCommitCacheKey = await resolvePackageAppWorkerCacheKey({
		env,
		binding,
	})

	expect(publishedCommitCacheKey).toBe(
		JSON.stringify([
			false,
			'person-1',
			'member',
			'user-1',
			'package-1',
			'source-1',
			'https://example.com',
			'commit-2',
		]),
	)
	expect(mockModule.getEntitySourceById).toHaveBeenCalledWith({}, 'source-1')

	mockModule.getEntitySourceById.mockReset()
	mockModule.getEntitySourceById.mockResolvedValue({
		id: 'source-1',
		user_id: ownerIdFromStored('user-1'),
		entity_kind: 'package',
		entity_id: 'package-1',
		repo_id: 'repo-1',
		published_commit: null,
		indexed_commit: null,
		manifest_path: 'package.json',
		source_root: '/',
		created_at: '2026-04-20T00:00:00.000Z',
		updated_at: '2026-04-20T00:00:00.000Z',
	})

	const unpublishedCacheKey = await resolvePackageAppWorkerCacheKey({
		env,
		binding,
	})

	expect(unpublishedCacheKey).toBe(
		JSON.stringify([
			false,
			'person-1',
			'member',
			'user-1',
			'package-1',
			'source-1',
			'https://example.com',
			null,
		]),
	)
})

test('concurrent app worker cache-key refreshes share a pending lookup and retry failures', async () => {
	const resolveKey = (
		PackageRealtimeSession.prototype as unknown as {
			getResolvedPackageAppWorkerCacheKey: (
				nextBinding: typeof binding,
			) => Promise<string>
		}
	).getResolvedPackageAppWorkerCacheKey.bind({ env: { APP_DB: {} } })
	const source = { user_id: binding.userId, published_commit: 'commit-2' }
	const clock = vi.spyOn(Date, 'now').mockReturnValue(0)
	mockModule.isPersonalOrg.mockResolvedValue(false)
	mockModule.getEntitySourceById.mockReset().mockResolvedValue(source)
	try {
		const expected = await resolveKey(binding)
		expect(resolveKey(binding)).toBe(resolveKey(binding))
		expect(mockModule.getEntitySourceById).toHaveBeenCalledTimes(1)

		clock.mockReturnValue(5000)
		const pending = Promise.withResolvers<typeof source>()
		mockModule.getEntitySourceById.mockReturnValueOnce(pending.promise)
		const refresh = resolveKey(binding)
		clock.mockReturnValue(11_000)
		expect(resolveKey(binding)).toBe(refresh)
		expect(mockModule.getEntitySourceById).toHaveBeenCalledTimes(2)
		pending.resolve(source)
		await expect(refresh).resolves.toBe(expected)

		clock.mockReturnValue(16_000)
		mockModule.getEntitySourceById.mockRejectedValueOnce(new Error('offline'))
		await expect(resolveKey(binding)).rejects.toThrow('offline')
		await expect(resolveKey(binding)).resolves.toBe(expected)
		expect(mockModule.getEntitySourceById).toHaveBeenCalledTimes(4)
	} finally {
		clock.mockRestore()
	}
})

test('resolvePackageAppWorkerCacheKey keys a held app on the commit everyone runs', async () => {
	mockModule.isPersonalOrg.mockResolvedValue(false)
	mockModule.getEntitySourceById.mockReset()
	mockModule.getEntitySourceById.mockResolvedValue({
		id: 'source-1',
		user_id: ownerIdFromStored('user-1'),
		entity_kind: 'package',
		entity_id: 'package-1',
		repo_id: 'repo-1',
		published_commit: 'held-commit',
		serving_commit: 'served-commit',
		held_commit: 'held-commit',
		manifest_path: 'package.json',
		source_root: '/',
	})

	const cacheKey = await resolvePackageAppWorkerCacheKey({
		env: { APP_DB: {} as D1Database } as Env,
		binding,
	})

	expect(cacheKey).toBe(
		JSON.stringify([
			false,
			'person-1',
			'member',
			'user-1',
			'package-1',
			'source-1',
			'https://example.com',
			'served-commit',
		]),
	)
})

test('resolvePackageAppWorkerCacheKey changes with the runs-as person and their role, and refuses with nobody to run as', async () => {
	mockModule.isPersonalOrg.mockResolvedValue(false)
	mockModule.getEntitySourceById.mockReset()
	mockModule.getEntitySourceById.mockResolvedValue({
		id: 'source-1',
		user_id: ownerIdFromStored('user-1'),
		published_commit: 'commit-2',
	})
	const resolve = () =>
		resolvePackageAppWorkerCacheKey({
			env: { APP_DB: {} as D1Database } as Env,
			binding,
		})
	const asMember = await resolve()

	mockModule.loadPackageAppRunsAs.mockResolvedValue({
		status: 'ready',
		personId: 'person-1',
		role: 'admin',
	})
	const asAdmin = await resolve()
	mockModule.loadPackageAppRunsAs.mockResolvedValue({
		status: 'ready',
		personId: 'person-2',
		role: 'admin',
	})
	const asOther = await resolve()
	// A personal org that becomes a team org must rebuild, or its hooks keep
	// the former owner as their visitor.
	mockModule.isPersonalOrg.mockResolvedValue(true)
	const asPersonalOrg = await resolve()
	mockModule.isPersonalOrg.mockResolvedValue(false)
	expect(new Set([asMember, asAdmin, asOther, asPersonalOrg]).size).toBe(4)
	expect(mockModule.loadPackageAppRunsAs).toHaveBeenCalledWith(
		expect.objectContaining({
			scope: { orgId: 'user-1', packageId: 'package-1' },
		}),
	)

	mockModule.loadPackageAppRunsAs.mockResolvedValue({
		status: 'unavailable',
		reason: 'person-unavailable',
	})
	await expect(resolve()).rejects.toMatchObject({
		name: 'PackageAppRunsAsUnavailableError',
		reason: 'person-unavailable',
	})
})

async function hookCallerContextFor(personalOrg: boolean) {
	mockModule.isPersonalOrg.mockResolvedValue(personalOrg)
	mockModule.loadPackageAppRunsAs.mockResolvedValue({
		status: 'ready',
		personId: 'person-1',
		role: 'admin',
		email: 'person@example.com',
		username: 'person',
		displayName: 'Person',
		request: { org: { slug: 'acme' } },
	})
	mockModule.getSavedPackageById.mockResolvedValue({
		id: 'package-1',
		kodyId: 'example',
		name: '@acme/example',
		sourceId: 'source-1',
		hasApp: true,
	})
	mockModule.loadPackageSourceBySourceId.mockResolvedValue({
		source: {
			published_commit: 'commit-2',
			manifest_path: 'package.json',
			source_root: '/',
		},
		files: {},
	})
	mockModule.createMcpCallerContext.mockReset()
	const buildInput = await resolvePackageAppWorkerBuildInput({
		env: { APP_DB: {} as D1Database } as Env,
		binding,
	})
	return {
		buildInput,
		callerContext: mockModule.createMcpCallerContext.mock.calls[0]?.[0],
	}
}

test('a team-org hook carries no visitor, so it cannot act with the runs-as person identity or consent', async () => {
	const { callerContext, buildInput } = await hookCallerContextFor(false)

	expect(callerContext.user).toBeNull()
	expect(callerContext).not.toHaveProperty('orgBinding')
	expect(buildInput.runtime.servingUsername).toBe('acme')
})

test('a personal-org hook still carries its one person as the visitor', async () => {
	const { callerContext, buildInput } = await hookCallerContextFor(true)

	expect(buildInput.runtime).not.toHaveProperty('servingUsername')
	expect(callerContext.user).toMatchObject({ userId: 'person-1' })
	expect(callerContext.orgBinding).toEqual({
		org: { id: 'user-1', slug: 'acme' },
		role: 'admin',
	})
})
