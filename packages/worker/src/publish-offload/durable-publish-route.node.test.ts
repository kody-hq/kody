import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { expect, test, vi } from 'vitest'

const mockModule = vi.hoisted(() => ({
	decidePublishRoute: vi.fn(),
	enabled: vi.fn(async () => false),
	provider: vi.fn(),
	prepare: vi.fn(),
	publishRouteDeps: vi.fn((input: unknown) => input),
	getEntitySourceByIdForUser: vi.fn(),
}))

vi.mock('./flag.ts', () => ({ buildProvidersEnabled: mockModule.enabled }))
vi.mock('./provider-dispatch.ts', () => ({
	dispatchProvider: mockModule.provider,
}))
vi.mock('./publish-routing.ts', () => ({
	prepareBuild: mockModule.prepare,
	decidePublishRoute: (...args: Array<unknown>) =>
		mockModule.decidePublishRoute(...args),
	publishRouteDeps: (input: unknown) => mockModule.publishRouteDeps(input),
}))

vi.mock('#worker/repo/entity-sources.ts', () => ({
	getEntitySourceByIdForUser: (...args: Array<unknown>) =>
		mockModule.getEntitySourceByIdForUser(...args),
}))

const { routeDurablePublishBuild } = await import('./durable-publish-route.ts')

const ownerUserId = ownerIdFromStored('org-1')
const source = {
	id: 'source-1',
	repo_id: 'repo-1',
	source_root: '/',
	manifest_path: 'package.json',
}

function route(input: {
	requestedContext: string | null
	actor?: { userId: string; username: string | null } | null
}) {
	const actor =
		input.actor === undefined
			? { userId: 'person-1', username: 'person' }
			: input.actor
	return routeDurablePublishBuild({
		env: { APP_DB: {} } as Env,
		callerContext: {
			request: { actor, org: { id: ownerUserId, slug: null } },
		} as unknown as McpCallerContext,
		ownerUserId,
		packageId: 'package-1',
		packageName: 'demo',
		sourceId: 'source-1',
		commit: 'commit-new',
		requestedContext: input.requestedContext,
	})
}

function reset() {
	mockModule.enabled.mockResolvedValue(false)
	mockModule.prepare.mockReset().mockResolvedValue({
		request: {
			version: 1,
			packageId: 'package-1',
			commit: 'commit-new',
			assetDirectory: 'dist',
			targetsSha256: 'a'.repeat(64),
		},
		boundContext: null,
	})
	mockModule.decidePublishRoute.mockReset()
	mockModule.publishRouteDeps.mockClear()
	mockModule.getEntitySourceByIdForUser.mockReset()
	mockModule.getEntitySourceByIdForUser.mockResolvedValue(source)
}

test('a run routes as the person who started it and returns the build a context sealed', async () => {
	reset()
	mockModule.decidePublishRoute.mockResolvedValueOnce({
		kind: 'context',
		via: 'requested',
		buildId: 'build-1',
		contextName: 'laptop',
	})
	expect(await route({ requestedContext: 'laptop' })).toEqual({
		kind: 'context',
		buildId: 'build-1',
		contextName: 'laptop',
	})
	expect(mockModule.decidePublishRoute).toHaveBeenCalledWith(
		expect.objectContaining({
			requestedContext: 'laptop',
			packageRef: 'demo',
		}),
	)
	expect(mockModule.publishRouteDeps).toHaveBeenCalledWith(
		expect.objectContaining({
			personId: 'person-1',
			packageId: 'package-1',
			ownerUserId,
			source,
			commit: 'commit-new',
		}),
	)
})

test('a run routed to Kody cloud returns fallback metadata', async () => {
	reset()
	mockModule.decidePublishRoute.mockResolvedValueOnce({
		kind: 'cloud',
		via: 'chain',
		fellBackToCloud: true,
		reason: 'jaguar: busy',
		attempts: [{ target: 'ec_1', name: 'jaguar', outcome: 'busy' }],
	})
	expect(await route({ requestedContext: null })).toEqual({
		kind: 'cloud',
		via: 'chain',
		fellBackToCloud: true,
		reason: 'jaguar: busy',
		attempts: [{ target: 'ec_1', name: 'jaguar', outcome: 'busy' }],
	})
})

test('a run that names the cloud or has no person builds on Kody cloud without routing', async () => {
	reset()
	expect(await route({ requestedContext: 'cloud' })).toEqual({
		kind: 'cloud',
		via: 'requested',
		fellBackToCloud: false,
		reason: 'requested_cloud',
		attempts: [],
	})
	expect(await route({ requestedContext: null, actor: null })).toEqual({
		kind: 'cloud',
		via: 'no_actor',
		fellBackToCloud: false,
		reason: 'no_actor',
		attempts: [],
	})
	expect(mockModule.decidePublishRoute).not.toHaveBeenCalled()
	expect(mockModule.getEntitySourceByIdForUser).not.toHaveBeenCalled()
})

test('a routing refusal reaches the run', async () => {
	reset()
	mockModule.decidePublishRoute.mockRejectedValueOnce(
		new Error('that context is not available'),
	)
	await expect(route({ requestedContext: 'laptop' })).rejects.toThrow(
		'that context is not available',
	)
})

test('only opted-in publishes reach the provider and explicit context selection wins', async () => {
	reset()
	mockModule.provider.mockResolvedValue({ kind: 'provider', buildId: 'pb_1' })
	mockModule.enabled.mockResolvedValue(true)
	expect(await route({ requestedContext: null })).toMatchObject({
		build: { builder: 'provider', version: 1, buildId: 'pb_1' },
		kind: 'provider',
		buildId: 'pb_1',
	})
	expect(mockModule.decidePublishRoute).not.toHaveBeenCalled()
	mockModule.decidePublishRoute.mockResolvedValue({
		kind: 'context',
		buildId: 'local',
		contextName: 'mac',
	})
	expect(await route({ requestedContext: 'mac' })).toMatchObject({
		build: { builder: 'context', version: 1, buildId: 'local' },
		kind: 'context',
		buildId: 'local',
		contextName: 'mac',
	})
	mockModule.enabled.mockResolvedValue(false)
	await route({ requestedContext: null })
	expect(mockModule.provider).toHaveBeenCalledOnce()
})

test('opted-in cloud publishes use the same plan and reject unsupported scripts before publishing', async () => {
	reset()
	mockModule.enabled.mockResolvedValue(true)
	mockModule.decidePublishRoute.mockResolvedValue({
		kind: 'cloud',
		via: 'requested',
		fellBackToCloud: false,
		reason: 'requested_cloud',
		attempts: [],
	})
	await expect(route({ requestedContext: 'cloud' })).rejects.toThrow(
		/cannot run kody:build-assets/,
	)
	mockModule.prepare.mockResolvedValueOnce({
		request: {
			version: 1,
			packageId: 'package-1',
			commit: 'commit-new',
			assetDirectory: null,
			targetsSha256: 'a'.repeat(64),
		},
		boundContext: null,
	})
	const result = await route({ requestedContext: 'cloud' })
	expect(result).toMatchObject({
		kind: 'cloud',
		build: {
			builder: 'cloud',
			version: 1,
			assetDirectory: null,
			buildId: expect.any(String),
			commit: 'commit-new',
		},
	})
	expect(JSON.stringify(result)).not.toContain('ticket')
})
test('a manifest context wins over the package provider even when it fails', async () => {
	reset()
	mockModule.provider.mockClear()
	mockModule.enabled.mockResolvedValue(true)
	mockModule.prepare.mockResolvedValueOnce({
		request: { assetDirectory: 'dist' },
		boundContext: 'mac',
	})
	mockModule.decidePublishRoute.mockRejectedValueOnce(new Error('mac offline'))
	await expect(route({ requestedContext: null })).rejects.toThrow('mac offline')
	expect(mockModule.provider).not.toHaveBeenCalled()
})
