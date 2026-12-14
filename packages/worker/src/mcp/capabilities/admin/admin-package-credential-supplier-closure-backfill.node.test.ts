import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import {
	buildPublishedCredentialNeedsKvKey,
	buildPublishedSourceSnapshotKvKey,
	buildPublishedSourceManifestSnapshotKvKey,
	readPublishedCredentialNeedsRevision,
	writePublishedCredentialNeeds,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { adminPackageCredentialSupplierClosureBackfillCapability } from './admin-package-credential-supplier-closure-backfill.ts'

vi.mock('./admin-shared.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('./admin-shared.ts')>()),
	auditAdminCapabilityInvocation: vi.fn((_ctx, _name, run: () => unknown) =>
		run(),
	),
}))

function setupBackfill() {
	const db = new DatabaseSync(':memory:')
	db.exec(`
		CREATE TABLE saved_packages (id TEXT PRIMARY KEY, user_id TEXT, source_id TEXT, deleted_at TEXT);
		CREATE TABLE entity_sources (
			id TEXT PRIMARY KEY, user_id TEXT, entity_kind TEXT, entity_id TEXT,
			published_commit TEXT, serving_commit TEXT, deleted_at TEXT
		);
		INSERT INTO saved_packages VALUES ('package', 'owner', 'source', NULL);
		INSERT INTO entity_sources VALUES ('source', 'owner', 'package', 'package', 'latest', 'serving', NULL);
	`)
	for (const migration of [
		'0449-package-app-credential-needs.sql',
		'0450-package-app-credential-needs-write-locks.sql',
		'0451-org-transfer-staging.sql',
		'0452-org-transfer-artifacts.sql',
		'0454-org-transfer-reconciliation.sql',
	]) {
		db.exec(
			readFileSync(
				new URL(`../../../../migrations/${migration}`, import.meta.url),
				'utf8',
			),
		)
	}
	db.exec('PRAGMA query_only = ON')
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
	const repair = async (dryRun?: boolean) => {
		if (dryRun !== false) db.exec('PRAGMA query_only = ON')
		try {
			return await adminPackageCredentialSupplierClosureBackfillCapability.handler(
				{ dryRun },
				context,
			)
		} finally {
			db.exec('PRAGMA query_only = OFF')
		}
	}
	function seedVersion(
		publishedCommit: string,
		credentials: Record<string, unknown>,
		needs: Array<unknown>,
		moduleSource = 'export {}',
	) {
		const ref = { sourceId: 'source', publishedCommit }
		const manifestContent = JSON.stringify({
			name: '@fixture/example',
			kody: { description: 'Example package.', credentials },
		})
		store.set(
			buildPublishedSourceManifestSnapshotKvKey(ref),
			JSON.stringify({ ...ref, version: 1, manifestContent }),
		)
		store.set(
			buildPublishedSourceSnapshotKvKey(ref),
			JSON.stringify({
				...ref,
				version: 1,
				manifestPath: 'package.json',
				sourceRoot: '',
				files: { 'package.json': manifestContent, 'index.ts': moduleSource },
			}),
		)
		const key = buildPublishedCredentialNeedsKvKey(ref)
		store.set(key, JSON.stringify(needs))
		return key
	}
	return { db, repair, put, remove, store, seedVersion, env: context.env }
}

test('a stale refresh cannot take over a newer pending repair', async () => {
	const { db, env, put, store, seedVersion } = setupBackfill()
	const artifact = {
		env,
		userId: 'owner',
		sourceId: 'source',
		publishedCommit: 'latest',
	}
	const old = [{ supplier: 'publisher' }]
	const repaired = [{ supplier: 'executor' }]
	const key = seedVersion('latest', {}, old)
	await writePublishedCredentialNeeds({ ...artifact, needs: old })
	const observedRevision = await readPublishedCredentialNeedsRevision(artifact)
	const resume = Promise.withResolvers<void>()
	const pending = Promise.withResolvers<void>()
	put.mockImplementationOnce(async () => {
		pending.resolve()
		await resume.promise
		store.set(key, JSON.stringify(repaired))
	})
	const repair = writePublishedCredentialNeeds({
		...artifact,
		needs: repaired,
		observedRevision,
	})
	try {
		await pending.promise
		await expect(
			writePublishedCredentialNeeds({
				...artifact,
				needs: old,
				observedRevision,
			}),
		).rejects.toThrow('A credential-needs write is in progress.')
		const latest = await readPublishedCredentialNeedsRevision(artifact)
		expect(latest).toMatchObject({
			complete: 0,
			payload_json: JSON.stringify(repaired),
		})
		await expect(
			writePublishedCredentialNeeds({
				...artifact,
				needs: repaired,
				observedRevision: latest,
			}),
		).rejects.toThrow('A credential-needs write is in progress.')
		expect(await readPublishedCredentialNeedsRevision(artifact)).toEqual(latest)
		await expect(
			writePublishedCredentialNeeds({
				...artifact,
				needs: old,
				observedRevision: latest,
			}),
		).rejects.toThrow('A credential-needs write is in progress.')
		expect(store.get(key)).toBe(JSON.stringify(old))
	} finally {
		resume.resolve()
		await repair
	}
	expect(
		db.prepare('SELECT complete FROM package_app_credential_needs').get(),
	).toMatchObject({ complete: 1 })
	expect(store.get(key)).toBe(JSON.stringify(repaired))
	await expect(
		writePublishedCredentialNeeds({
			...artifact,
			needs: old,
			observedRevision,
		}),
	).rejects.toThrow('Credential-needs revision changed.')
	await writePublishedCredentialNeeds({ ...artifact, needs: old })
	expect(store.get(key)).toBe(JSON.stringify(old))
})

test('a revision lost during the legacy write is not reported as complete', async () => {
	const { db, env, put } = setupBackfill()
	put.mockImplementationOnce(async () => {
		db.exec("UPDATE package_app_credential_needs SET revision = 'superseded'")
	})
	await expect(
		writePublishedCredentialNeeds({
			env,
			userId: 'owner',
			sourceId: 'source',
			publishedCommit: 'latest',
			needs: [],
		}),
	).rejects.toThrow('Credential-needs revision changed before completion.')
	expect(
		db
			.prepare('SELECT revision, complete FROM package_app_credential_needs')
			.get(),
	).toMatchObject({ revision: 'superseded', complete: 0 })
})

test('an expired lease cannot complete its own revision and a retry can recover it', async () => {
	const { db, env, put } = setupBackfill()
	const artifact = {
		env,
		userId: 'owner',
		sourceId: 'source',
		publishedCommit: 'latest',
	}
	put.mockImplementationOnce(async () => {
		const lease = db
			.prepare(
				`SELECT org_id, package_id, source_id, published_commit,
			expires_at - unixepoch() AS remaining FROM package_app_credential_needs_write_leases`,
			)
			.get()
		expect(lease).toMatchObject({
			org_id: 'owner',
			package_id: 'package',
			source_id: 'source',
			published_commit: 'latest',
		})
		expect(Number(lease?.remaining)).toBeGreaterThan(0)
		expect(Number(lease?.remaining)).toBeLessThanOrEqual(60)
		db.exec(
			'UPDATE package_app_credential_needs_write_leases SET expires_at = 0',
		)
	})
	await expect(
		writePublishedCredentialNeeds({ ...artifact, needs: [] }),
	).rejects.toThrow('The write lease may have expired.')
	const pending = await readPublishedCredentialNeedsRevision(artifact)
	expect(pending).toMatchObject({ complete: 0 })
	await writePublishedCredentialNeeds({
		...artifact,
		needs: [],
		observedRevision: pending,
	})
	expect(await readPublishedCredentialNeedsRevision(artifact)).toMatchObject({
		complete: 1,
		revision: expect.not.stringMatching(pending!.revision),
	})
})

test('a late KV writer cannot complete or release a replacement lease', async () => {
	const { db, env, put, store, seedVersion } = setupBackfill()
	const artifact = {
		env,
		userId: 'owner',
		sourceId: 'source',
		publishedCommit: 'latest',
	}
	const needs = [{ supplier: 'executor' }]
	const key = seedVersion('latest', {}, [])
	const writes = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
	const entered = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
	for (const [index, pending] of writes.entries()) {
		put.mockImplementationOnce(async () => {
			entered[index]!.resolve()
			await pending.promise
			store.set(key, JSON.stringify(needs))
		})
	}
	const first = writePublishedCredentialNeeds({ ...artifact, needs })
	await entered[0]!.promise
	const pending = await readPublishedCredentialNeedsRevision(artifact)
	db.exec('UPDATE package_app_credential_needs_write_leases SET expires_at = 0')
	const replacement = writePublishedCredentialNeeds({
		...artifact,
		needs,
		observedRevision: pending,
	})
	try {
		await entered[1]!.promise
		writes[0]!.resolve()
		await expect(first).rejects.toThrow(
			'Credential-needs revision changed before completion.',
		)
		await expect(
			writePublishedCredentialNeeds({ ...artifact, needs }),
		).rejects.toThrow('A credential-needs write is in progress.')
		expect(await readPublishedCredentialNeedsRevision(artifact)).toMatchObject({
			complete: 0,
		})
	} finally {
		writes[0]!.resolve()
		writes[1]!.resolve()
		await Promise.allSettled([first, replacement])
	}
	await replacement
	expect(await readPublishedCredentialNeedsRevision(artifact)).toMatchObject({
		complete: 1,
	})
})

test('dry-run changes nothing, and repeat repair only reconciles persistently divergent KV', async () => {
	const { db, repair, put, remove, store, seedVersion } = setupBackfill()
	const need = {
		key: 'calendar',
		provider: 'calendar',
		description: 'Read calendar.',
		multiple: false,
	}
	const updated = { ...need, supplier: 'executor', required: false }
	const inherited = { ...updated, key: 'other', from: '@fixture/dependency' }
	const legacy = { ...need, key: 'legacy', ownerCredentialForVisitors: true }
	const credentials = {
		calendar: {
			description: need.description,
			supplier: 'executor',
			required: false,
		},
		legacy: {
			description: legacy.description,
			ownerCredentialForVisitors: true,
		},
	}
	const latestKey = seedVersion('latest', credentials, [need, legacy])
	const servingKey = seedVersion(
		'serving',
		credentials,
		[updated, inherited, legacy],
		'import "kody:@fixture/dependency"',
	)
	db.prepare(
		`INSERT INTO package_app_credential_needs
		VALUES ('owner', 'package', 'source', 'serving', 0, 'serving-revision', ?, 1)`,
	).run(store.get(servingKey)!)
	const before = new Map(store)
	await expect(repair()).resolves.toMatchObject({
		complete: true,
		nextCursor: null,
		counts: {
			scanned: 2,
			wouldUpdate: 1,
			updated: 0,
			skipped: 1,
			errors: 0,
			supplierVersionsWithIncompleteClosure: 1,
			supplierMismatchUnchecked: 0,
		},
	})
	expect(store).toEqual(before)
	expect(put).not.toHaveBeenCalled()
	expect(remove).not.toHaveBeenCalled()
	await expect(repair(false)).resolves.toMatchObject({
		counts: { updated: 1, skipped: 1, errors: 0 },
	})
	expect(put).toHaveBeenCalledTimes(1)
	expect(put.mock.calls[0]?.[0]).toBe(latestKey)
	expect(JSON.parse(String(store.get(latestKey)))).toEqual([updated, legacy])
	expect(
		db
			.prepare(
				"SELECT published_commit, payload_json, complete FROM package_app_credential_needs WHERE published_commit = 'latest'",
			)
			.all(),
	).toEqual([
		{
			published_commit: 'latest',
			payload_json: JSON.stringify([updated, legacy]),
			complete: 1,
		},
	])
	expect(store.get(servingKey)).toBe(before.get(servingKey))
	await expect(repair(false)).resolves.toMatchObject({
		counts: {
			updated: 0,
			skipped: 2,
			errors: 0,
			supplierVersionsWithIncompleteClosure: 0,
		},
	})
	expect(put).toHaveBeenCalledTimes(1)
	expect(remove).not.toHaveBeenCalled()
	const repaired = db
		.prepare(
			"SELECT revision, complete FROM package_app_credential_needs WHERE published_commit = 'latest'",
		)
		.get()
	const originalGet = store.get.bind(store)
	const get = vi.spyOn(store, 'get').mockImplementation((key) => {
		if (key === latestKey) {
			get.mockRestore()
			return before.get(key)
		}
		return originalGet(key)
	})
	await expect(repair(false)).resolves.toMatchObject({
		counts: { updated: 0, skipped: 2, kvReconciled: 0, errors: 0 },
	})
	expect(put).toHaveBeenCalledTimes(1)
	store.set(latestKey, before.get(latestKey)!)
	await expect(repair()).resolves.toMatchObject({
		counts: { wouldUpdate: 0, skipped: 1, kvReconcileNeeded: 1, errors: 0 },
	})
	db.exec(`INSERT INTO package_app_credential_needs_write_leases
		VALUES ('owner', 'package', 'source', 'latest', 'busy', unixepoch() + 60)`)
	await expect(repair(false)).resolves.toMatchObject({
		counts: { updated: 0, kvReconcileNeeded: 1, kvReconciled: 0, errors: 0 },
	})
	expect(put).toHaveBeenCalledTimes(1)
	db.exec('DELETE FROM package_app_credential_needs_write_leases')
	await expect(repair(false)).resolves.toMatchObject({
		counts: { updated: 0, kvReconcileNeeded: 0, kvReconciled: 1, errors: 0 },
	})
	expect(put).toHaveBeenCalledTimes(2)
	expect(JSON.parse(String(store.get(latestKey)))).toEqual([updated, legacy])
	expect(
		db
			.prepare(
				"SELECT revision, complete FROM package_app_credential_needs WHERE published_commit = 'latest'",
			)
			.get(),
	).toEqual(repaired)
})

test('reports a different pending payload without replacing the backfill revision', async () => {
	const { db, env, repair, put, seedVersion } = setupBackfill()
	const need = {
		key: 'calendar',
		provider: 'calendar',
		description: 'Read calendar.',
		multiple: false,
	}
	seedVersion(
		'latest',
		{ calendar: { description: need.description, supplier: 'publisher' } },
		[need],
	)
	const artifact = {
		env,
		userId: 'owner',
		sourceId: 'source',
		publishedCommit: 'latest',
	}
	put.mockRejectedValueOnce(new Error('KV unavailable'))
	await expect(
		writePublishedCredentialNeeds({ ...artifact, needs: [need] }),
	).rejects.toThrow('KV unavailable')
	const pending = await readPublishedCredentialNeedsRevision(artifact)
	expect(pending).toMatchObject({ complete: 0 })
	for (const dryRun of [true, false]) {
		await expect(repair(dryRun)).resolves.toMatchObject({
			counts: { updated: 0, errors: 1, errorReasons: { pendingRevision: 1 } },
		})
	}
	expect(await readPublishedCredentialNeedsRevision(artifact)).toEqual(pending)
	expect(put).toHaveBeenCalledTimes(1)
	await writePublishedCredentialNeeds({
		...artifact,
		needs: [need],
		observedRevision: pending,
	})
	await expect(repair(false)).resolves.toMatchObject({
		counts: { updated: 1, errors: 0 },
	})
	db.close()
})

test('retry repairs the D1 revision after KV supplier repair succeeds but completion fails', async () => {
	const { db, repair, put, store, seedVersion } = setupBackfill()
	const need = {
		key: 'calendar',
		provider: 'calendar',
		description: 'Read calendar.',
		multiple: false,
	}
	const key = seedVersion(
		'latest',
		{ calendar: { description: need.description, supplier: 'publisher' } },
		[need],
	)
	const row = db.prepare(
		'SELECT revision, complete FROM package_app_credential_needs',
	)
	db.exec(`CREATE TRIGGER fail_completion BEFORE UPDATE OF complete
		ON package_app_credential_needs WHEN NEW.complete = 1
		BEGIN SELECT RAISE(ABORT, 'completion failed'); END`)
	await expect(repair(false)).resolves.toMatchObject({
		counts: { updated: 0, errors: 1, errorReasons: { writeError: 1 } },
	})
	const failed = row.get()
	expect(failed).toMatchObject({ revision: expect.any(String), complete: 0 })
	expect(JSON.parse(String(store.get(key)))).toEqual([
		{ ...need, supplier: 'publisher' },
	])
	db.exec('DROP TRIGGER fail_completion')
	await expect(repair()).resolves.toMatchObject({ counts: { wouldUpdate: 1 } })
	expect(row.get()).toEqual(failed)
	await expect(repair(false)).resolves.toMatchObject({
		counts: { updated: 1, errors: 0 },
	})
	const recovered = row.get()
	expect(recovered).toMatchObject({
		revision: expect.any(String),
		complete: 1,
	})
	expect(recovered?.revision).not.toBe(failed?.revision)
	await expect(repair(false)).resolves.toMatchObject({
		counts: { updated: 0, errors: 0 },
	})
	expect(row.get()).toEqual(recovered)
	expect(put).toHaveBeenCalledTimes(2)
	db.exec(
		'UPDATE package_app_credential_needs_rollout SET enabled = 1, epoch = 1',
	)
	await expect(repair()).resolves.toMatchObject({ counts: { wouldUpdate: 1 } })
	expect(row.get()).toEqual(recovered)
	await expect(repair(false)).resolves.toMatchObject({
		counts: { updated: 1, errors: 0 },
	})
	const refreshed = db
		.prepare(
			'SELECT epoch, revision, complete FROM package_app_credential_needs',
		)
		.get()
	expect(refreshed).toMatchObject({ epoch: 1, complete: 1 })
	expect(refreshed?.revision).not.toBe(recovered?.revision)
	await expect(repair(false)).resolves.toMatchObject({
		counts: { updated: 0, errors: 0 },
	})
	expect(put).toHaveBeenCalledTimes(3)
})

test('reports inherited omissions and potentially shared keys without rewriting either closure', async () => {
	const { repair, put, remove, store, seedVersion } = setupBackfill()
	const calendar = {
		key: 'calendar',
		provider: 'calendar',
		description: 'Read calendar.',
		multiple: false,
	}
	const moduleSource = 'import "kody:@fixture/dependency"'
	seedVersion(
		'latest',
		{},
		[{ ...calendar, from: '@fixture/dependency' }],
		moduleSource,
	)
	seedVersion(
		'serving',
		{
			calendar: {
				description: calendar.description,
				supplier: 'executor',
				required: false,
			},
		},
		[calendar],
		moduleSource,
	)
	const before = new Map(store)
	const expected = {
		complete: true,
		nextCursor: null,
		counts: {
			scanned: 2,
			wouldUpdate: 0,
			updated: 0,
			skipped: 0,
			errors: 2,
			supplierVersionsWithIncompleteClosure: 1,
			errorReasons: {
				unverifiedInheritedNeeds: 1,
				repairBlockedByProvenance: 1,
			},
			supplierMismatchErrorReasons: {
				unverifiedInheritedNeeds: 0,
				repairBlockedByProvenance: 1,
			},
		},
	}
	await expect(repair()).resolves.toMatchObject(expected)
	await expect(repair(false)).resolves.toMatchObject(expected)
	expect(store).toEqual(before)
	expect(put).not.toHaveBeenCalled()
	expect(remove).not.toHaveBeenCalled()
})

test('repairs snapshots above one MiB but refuses snapshots over the source budget', async () => {
	const { repair, put, remove, store, seedVersion } = setupBackfill()
	const need = {
		key: 'calendar',
		provider: 'calendar',
		description: 'Read calendar.',
		multiple: false,
	}
	const credentials = {
		calendar: { description: need.description, supplier: 'publisher' },
	}
	const source = (bytes: number) => `/*${' '.repeat(bytes)}*/ export {}`
	const latestKey = seedVersion(
		'latest',
		credentials,
		[need],
		source(13 * 1024 * 1024),
	)
	const servingKey = seedVersion(
		'serving',
		credentials,
		[need],
		source(16 * 1024 * 1024),
	)
	const before = new Map(store)
	const counts = {
		scanned: 2,
		skipped: 0,
		errors: 1,
		supplierVersionsWithIncompleteClosure: 2,
		errorReasons: { sourceReadError: 1 },
		supplierMismatchErrorReasons: { sourceReadError: 1 },
	}
	await expect(repair(true)).resolves.toMatchObject({
		counts: { ...counts, wouldUpdate: 1, updated: 0 },
	})
	expect(store).toEqual(before)
	expect(put).not.toHaveBeenCalled()
	await expect(repair(false)).resolves.toMatchObject({
		counts: { ...counts, wouldUpdate: 0, updated: 1 },
	})
	expect(put).toHaveBeenCalledTimes(1)
	expect(JSON.parse(String(store.get(latestKey)))).toEqual([
		{ ...need, supplier: 'publisher' },
	])
	expect(store.get(servingKey)).toBe(before.get(servingKey))
	expect(remove).not.toHaveBeenCalled()
})

test('counts valid mismatches despite an earlier guard and separates invalid and unreadable closures', async () => {
	const { repair, put, remove, store, seedVersion } = setupBackfill()
	const need = {
		key: 'calendar',
		provider: 'calendar',
		description: 'Read calendar.',
		multiple: false,
	}
	const credentials = {
		calendar: { description: need.description, supplier: 'publisher' },
	}
	const inherited = { ...need, key: 'other', from: '@fixture/dependency' }
	seedVersion('latest', credentials, [need, inherited])
	const invalid = seedVersion('serving', credentials, [{}])
	await expect(repair()).resolves.toMatchObject({
		counts: {
			errors: 2,
			supplierVersionsWithIncompleteClosure: 1,
			errorReasons: {
				invalidClosure: 1,
				closureReadError: 0,
				unverifiedInheritedNeeds: 1,
			},
			supplierMismatchErrorReasons: {
				unverifiedInheritedNeeds: 1,
				invalidClosure: 0,
			},
		},
	})
	store.set(invalid, 'not valid JSON')
	await expect(repair()).resolves.toMatchObject({
		counts: {
			errors: 2,
			errorReasons: {
				invalidClosure: 0,
				closureReadError: 1,
				unverifiedInheritedNeeds: 1,
			},
		},
	})
	expect(put).not.toHaveBeenCalled()
	expect(remove).not.toHaveBeenCalled()
})

test('reports supplier conflicts and counts a fallback manifest mismatch without relaxing the read guard', async () => {
	const { repair, put, remove, store, seedVersion } = setupBackfill()
	const need = {
		key: 'calendar',
		provider: 'calendar',
		description: 'Read calendar.',
		multiple: false,
	}
	const credentials = {
		calendar: { description: need.description, supplier: 'publisher' },
	}
	seedVersion('latest', credentials, [{ ...need, supplier: 'executor' }])
	seedVersion('serving', credentials, [need])
	store.set(
		buildPublishedSourceManifestSnapshotKvKey({
			sourceId: 'source',
			publishedCommit: 'serving',
		}),
		'not valid JSON',
	)
	const before = new Map(store)
	await expect(repair(false)).resolves.toMatchObject({
		counts: {
			updated: 0,
			errors: 2,
			supplierVersionsWithIncompleteClosure: 2,
			errorReasons: { supplierConflict: 1, manifestReadError: 1 },
			supplierMismatchErrorReasons: {
				supplierConflict: 1,
				manifestReadError: 1,
			},
		},
	})
	expect(store).toEqual(before)
	expect(put).not.toHaveBeenCalled()
	expect(remove).not.toHaveBeenCalled()
})
