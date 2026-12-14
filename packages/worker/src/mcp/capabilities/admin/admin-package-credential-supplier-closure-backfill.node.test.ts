import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import {
	buildPublishedCredentialNeedsKvKey,
	buildPublishedSourceManifestSnapshotKvKey,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { adminPackageCredentialSupplierClosureBackfillCapability } from './admin-package-credential-supplier-closure-backfill.ts'

vi.mock('./admin-shared.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('./admin-shared.ts')>()),
	auditAdminCapabilityInvocation: vi.fn((_ctx, _name, run: () => unknown) =>
		run(),
	),
}))

test('dry-run changes nothing, apply repairs only incomplete closures, and rerunning is a no-op', async () => {
	const db = new DatabaseSync(':memory:')
	db.exec(`
		CREATE TABLE saved_packages (id TEXT PRIMARY KEY, user_id TEXT, source_id TEXT, deleted_at TEXT);
		CREATE TABLE entity_sources (
			id TEXT PRIMARY KEY, user_id TEXT, entity_kind TEXT,
			published_commit TEXT, serving_commit TEXT, deleted_at TEXT
		);
		INSERT INTO saved_packages VALUES ('package', 'owner', 'source', NULL);
		INSERT INTO entity_sources VALUES ('source', 'owner', 'package', 'latest', 'serving', NULL);
		PRAGMA query_only = ON;
	`)
	const { kv, store } = createMemoryKvNamespace()
	const put = vi.spyOn(kv, 'put')
	const remove = vi.spyOn(kv, 'delete')
	const context = {
		env: { APP_DB: createD1FromSqlite(db), BUNDLE_ARTIFACTS_KV: kv },
		callerContext: createMcpCallerContext({
			baseUrl: 'https://example.com',
			source: { kind: 'mcp-oauth' },
			user: {
				userId: personIdFromStored('test-admin'),
				email: 'admin@example.com',
				displayName: 'Admin',
				roles: ['admin'],
			},
		}),
	} as Parameters<
		typeof adminPackageCredentialSupplierClosureBackfillCapability.handler
	>[1]
	const repair = (dryRun?: boolean) =>
		adminPackageCredentialSupplierClosureBackfillCapability.handler(
			{ dryRun },
			context,
		)
	const need = {
		key: 'calendar',
		provider: 'calendar',
		description: 'Read calendar.',
		multiple: false,
	}
	const updated = { ...need, supplier: 'executor', required: false }
	const inherited = { ...need, key: 'other', from: '@fixture/dependency' }
	const legacy = { ...need, key: 'legacy', ownerCredentialForVisitors: true }
	const manifestContent = JSON.stringify({
		name: '@fixture/example',
		kody: {
			description: 'Example package.',
			credentials: {
				calendar: {
					description: need.description,
					supplier: 'executor',
					required: false,
				},
				legacy: {
					description: legacy.description,
					ownerCredentialForVisitors: true,
				},
			},
		},
	})
	for (const publishedCommit of ['latest', 'serving']) {
		const ref = { sourceId: 'source', publishedCommit }
		store.set(
			buildPublishedSourceManifestSnapshotKvKey(ref),
			JSON.stringify({ ...ref, version: 1, manifestContent }),
		)
		store.set(
			buildPublishedCredentialNeedsKvKey(ref),
			JSON.stringify([
				publishedCommit === 'latest' ? need : updated,
				inherited,
				legacy,
			]),
		)
	}
	const servingKey = buildPublishedCredentialNeedsKvKey({
		sourceId: 'source',
		publishedCommit: 'serving',
	})
	const latestKey = buildPublishedCredentialNeedsKvKey({
		sourceId: 'source',
		publishedCommit: 'latest',
	})
	const before = new Map(store)
	await expect(repair()).resolves.toEqual({
		complete: true,
		nextCursor: null,
		counts: { scanned: 2, wouldUpdate: 1, updated: 0, skipped: 1, errors: 0 },
	})
	expect(store).toEqual(before)
	expect(put).not.toHaveBeenCalled()
	expect(remove).not.toHaveBeenCalled()
	await expect(repair(false)).resolves.toMatchObject({
		counts: { updated: 1, skipped: 1, errors: 0 },
	})
	expect(put).toHaveBeenCalledTimes(1)
	expect(put.mock.calls[0]?.[0]).toBe(latestKey)
	expect(JSON.parse(String(store.get(latestKey)))).toEqual([
		updated,
		inherited,
		legacy,
	])
	expect(store.get(servingKey)).toBe(before.get(servingKey))
	await expect(repair(false)).resolves.toMatchObject({
		counts: { updated: 0, skipped: 2, errors: 0 },
	})
	expect(put).toHaveBeenCalledTimes(1)
	expect(remove).not.toHaveBeenCalled()
})
