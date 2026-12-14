import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { insertEnablement } from '#worker/enablements/repo.ts'
import { maxPackageRuntimeInvokeDepth } from './common.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import type * as packageSourceModule from '#worker/package-registry/source.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { sessionRequestLineage } from '#worker/test-support/request-context.ts'
import { beforeEach, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	loadLocal: vi.fn(),
	loadServingManifest: vi.fn(),
	planEnablementRuns: vi.fn(),
	invoke: vi.fn(),
}))

vi.mock('./admin-package-subscriptions.ts', () => ({
	loadMatchingPackageSubscriptions: mocks.loadLocal,
}))
vi.mock('#worker/package-registry/source.ts', async (importOriginal) => ({
	...(await importOriginal<typeof packageSourceModule>()),
	loadServingPackageManifestBySourceId: mocks.loadServingManifest,
}))
vi.mock('#worker/enablements/run-gate.ts', () => ({
	planEnablementRuns: mocks.planEnablementRuns,
}))
vi.mock('./idempotent-module-invocation.ts', () => ({
	invokeSavedPackageModule: mocks.invoke,
}))

const { deliverPackageEvent } = await import('./subscription-dispatch.ts')
const topic = '@acme/redesign.queued'
const sourceId = ownerIdFromStored('source-org')
const destinationId = ownerIdFromStored('destination-org')
const runnerId = personIdFromStored('runner-person')
const otherId = personIdFromStored('other-person')
const enablerRun = (personId = runnerId) => ({
	id: `enablement-${personId}`,
	enabler: { userId: personId, username: personId },
})
const declaration = { handler: './src/receive.ts', sourceOrg: 'acme' }

beforeEach(() => {
	vi.resetAllMocks()
	mocks.loadLocal.mockResolvedValue({ subscriptions: [], discoveryErrors: [] })
	mocks.invoke.mockResolvedValue({ status: 200, body: {} })
	mocks.planEnablementRuns.mockImplementation(
		async ({ enablerIds }: { enablerIds?: Array<string> }) => ({
			runs: [enablerRun(), enablerRun(otherId)].filter(
				(run) => enablerIds?.includes(run.enabler.userId) ?? true,
			),
			skipped: [],
		}),
	)
	mockManifest(declaration)
})

function mockManifest(definition: { handler: string; sourceOrg?: string }) {
	mocks.loadServingManifest.mockResolvedValue({
		source: { published_commit: 'subscriber-commit' },
		manifest: parseAuthoredPackageJson({
			content: JSON.stringify({
				name: '@example/receiver',
				kody: {
					description: 'Receive a package event.',
					subscriptions: { [topic]: definition },
				},
			}),
		}),
	})
}

async function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const APP_DB = createD1FromSqlite(sqlite)
	sqlite.exec(`
		INSERT INTO orgs (id, slug, created_at, updated_at) VALUES
			('source-org', 'acme', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
			('destination-org', 'example', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
		INSERT INTO users (username, email, password_hash, stable_user_id, personal_org_id) VALUES
			('runner', 'runner@example.com', 'x', 'runner-person', 'destination-org'),
			('other', 'other@example.com', 'x', 'other-person', 'other-org');
		INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
			VALUES ('receiver', 'destination-org', '@example/receiver', 'receiver', 'Receiver', 'receiver-source');
	`)
	for (const enablerUserId of [runnerId, otherId]) {
		await insertEnablement({
			db: APP_DB,
			enablement: {
				orgId: destinationId,
				packageId: 'receiver',
				triggerKind: 'subscription',
				triggerName: topic,
				instanceId: 'receiver',
				enablerUserId,
				origin: 'enabled',
			},
		})
	}
	return {
		addMembership: (personId = runnerId) =>
			sqlite.exec(`
			INSERT INTO org_memberships (org_id, user_id, role, created_at)
				VALUES ('source-org', '${personId}', 'member', CURRENT_TIMESTAMP);
		`),
		revokeMembership: () =>
			sqlite.exec(`
			UPDATE org_memberships SET deleted_at = CURRENT_TIMESTAMP
			WHERE org_id = 'source-org' AND user_id = 'runner-person';
		`),
		deliver: (
			overrides: Partial<
				Parameters<typeof deliverPackageEvent>[0]['message']
			> = {},
		) =>
			deliverPackageEvent({
				env: { APP_DB } as Env,
				baseUrl: 'https://example.com',
				subscriptionOnly: true,
				message: {
					userId: sourceId,
					topic,
					idempotencyKey: 'emission-1',
					payload: { item: 'example' },
					source: { packageId: 'emitter', kodyId: 'emitter' },
					invokeDepth: 1,
					lineage: sessionRequestLineage('emitter-person'),
					...overrides,
				},
			}),
	}
}

test('a cross-org event runs only as the enabled runner with current source membership', async () => {
	const { addMembership, deliver } = await setup()
	addMembership()
	expect(await deliver()).toMatchObject({ delivered: 1, failed: 0 })
	expect(mocks.planEnablementRuns).toHaveBeenCalledWith(
		expect.objectContaining({ enablerIds: [runnerId] }),
	)
	expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({
			actor: expect.objectContaining({
				orgId: destinationId,
				request: expect.objectContaining({ enablement: enablerRun() }),
			}),
			params: expect.objectContaining({
				event: topic,
				payload: { item: 'example' },
			}),
			pinnedSubscriptionCommit: 'subscriber-commit',
			disallowOfflineQueue: true,
			runtimeInvokeDepth: 1,
		}),
	)
})

test('a cross-org event without membership does not load the manifest or run a handler', async () => {
	const { deliver } = await setup()
	expect(await deliver()).toMatchObject({ subscribers: [], delivered: 0 })
	expect(mocks.loadServingManifest).not.toHaveBeenCalled()
	expect(mocks.invoke).not.toHaveBeenCalled()
})

test('a revision conflict retries delivery and discovers the new subscription', async () => {
	const { addMembership, deliver } = await setup()
	addMembership()
	mocks.invoke.mockResolvedValueOnce({
		status: 409,
		body: { error: { code: 'source_revision_changed' } },
	})
	await expect(deliver()).rejects.toThrow(
		'Package event dispatch was incomplete.',
	)
	mocks.loadServingManifest.mockResolvedValueOnce({
		...(await mocks.loadServingManifest()),
		source: { published_commit: 'new-commit' },
	})
	await expect(deliver()).resolves.toMatchObject({ delivered: 1 })
	expect(mocks.invoke).toHaveBeenLastCalledWith(
		expect.objectContaining({ pinnedSubscriptionCommit: 'new-commit' }),
	)
	expect(mocks.invoke.mock.calls[0]?.[0].idempotencyKey).toBe(
		mocks.invoke.mock.calls[1]?.[0].idempotencyKey,
	)
})

test('revocation after discovery prevents delivery and stays denied on redelivery', async () => {
	const { addMembership, revokeMembership, deliver } = await setup()
	addMembership()
	expect(await deliver()).toMatchObject({ delivered: 1 })
	mocks.planEnablementRuns.mockImplementationOnce(async () => {
		revokeMembership()
		return { runs: [enablerRun()], skipped: [] }
	})
	expect(await deliver({ idempotencyKey: 'emission-2' })).toMatchObject({
		subscribers: [],
		delivered: 0,
	})
	expect(await deliver({ idempotencyKey: 'emission-2' })).toMatchObject({
		subscribers: [],
		delivered: 0,
	})
	expect(mocks.invoke).toHaveBeenCalledTimes(1)
})

test('a later enabler’s retryable failure is not hidden by an earlier terminal failure', async () => {
	const { addMembership, deliver } = await setup()
	addMembership()
	addMembership(otherId)
	mocks.invoke
		.mockResolvedValueOnce({
			status: 500,
			body: { error: { code: 'execution_failed' } },
		})
		.mockResolvedValueOnce({
			status: 503,
			body: { error: { code: 'artifact_preparation_failed' } },
		})
	await expect(deliver()).rejects.toThrow(
		'Package event dispatch was incomplete.',
	)
	expect(mocks.invoke).toHaveBeenCalledTimes(2)
})

test('an unqualified subscription remains local even if the runner can access the source org', async () => {
	const { addMembership, deliver } = await setup()
	addMembership()
	mockManifest({ handler: declaration.handler })
	expect(await deliver()).toMatchObject({ delivered: 0 })
	expect(mocks.invoke).not.toHaveBeenCalled()

	mocks.loadLocal.mockResolvedValue({
		subscriptions: [
			{
				savedPackage: {
					id: 'local-receiver',
					userId: sourceId,
					kodyId: 'receiver',
				},
				subscription: { topic, handler: declaration.handler, filters: null },
			},
		],
		discoveryErrors: [],
	})
	mocks.planEnablementRuns.mockResolvedValueOnce({
		runs: [enablerRun(personIdFromStored('emitter-person'))],
		skipped: [],
	})
	expect(await deliver()).toMatchObject({ delivered: 1 })
	expect(mocks.planEnablementRuns).toHaveBeenCalledWith(
		expect.objectContaining({ onlyEnablerId: 'emitter-person' }),
	)
	expect(mocks.invoke).toHaveBeenCalledTimes(1)
})

test('a scoped topic cannot claim another source org and cross-org events respect the hop limit', async () => {
	const { addMembership, deliver } = await setup()
	addMembership()
	expect(
		await deliver({ userId: ownerIdFromStored('unrelated-org') }),
	).toMatchObject({ delivered: 0 })
	expect(
		await deliver({ invokeDepth: maxPackageRuntimeInvokeDepth + 1 }),
	).toMatchObject({ delivered: 0 })
	expect(mocks.loadServingManifest).not.toHaveBeenCalled()
	expect(mocks.invoke).not.toHaveBeenCalled()
})
