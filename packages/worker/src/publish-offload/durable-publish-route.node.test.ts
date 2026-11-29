import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { expect, test, vi } from 'vitest'

const mockModule = vi.hoisted(() => ({
	decidePublishRoute: vi.fn(),
	publishRouteDeps: vi.fn((input: unknown) => input),
	getEntitySourceByIdForUser: vi.fn(),
}))

vi.mock('./publish-routing.ts', () => ({
	decidePublishRoute: (...args: Array<unknown>) =>
		Effect.tryPromise({
			try: () => Promise.resolve(mockModule.decidePublishRoute(...args)),
			catch: (error) => error,
		}),
	publishRouteDeps: (input: unknown) => mockModule.publishRouteDeps(input),
}))

vi.mock('#worker/repo/entity-sources.ts', () => ({
	getEntitySourceByIdForUser: (...args: Array<unknown>) =>
		Effect.tryPromise(() => mockModule.getEntitySourceByIdForUser(...args)),
}))

const { routeDurablePublishBuild: routeDurablePublishBuildEffect } =
	await import('./durable-publish-route.ts')
const routeDurablePublishBuild = (
	...args: Parameters<typeof routeDurablePublishBuildEffect>
) => runEdge(routeDurablePublishBuildEffect(...args))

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
	})
	expect(await route({ requestedContext: 'laptop' })).toBe('build-1')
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

test('a run routed to Kody cloud has no build', async () => {
	reset()
	mockModule.decidePublishRoute.mockResolvedValueOnce({
		kind: 'cloud',
		via: 'chain',
	})
	expect(await route({ requestedContext: null })).toBeNull()
})

test('a run that names the cloud or has no person builds on Kody cloud without routing', async () => {
	reset()
	expect(await route({ requestedContext: 'cloud' })).toBeNull()
	expect(await route({ requestedContext: null, actor: null })).toBeNull()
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
