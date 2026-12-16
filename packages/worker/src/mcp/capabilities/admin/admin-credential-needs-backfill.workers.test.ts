import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { runWithBoundPermissions } from '#worker/authorization/authorize.ts'
import { loadPublishedCredentialNeeds } from '#worker/credentials/credential-needs-closure.ts'
import {
	buildPublishedCredentialNeedsKvKey,
	buildPublishedSourceSnapshotKvKey,
	readPublishedCredentialNeeds,
	writePublishedCredentialNeeds,
	writePublishedSourceSnapshot,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { ArtifactTreeRepoNotFoundError } from '#worker/repo/artifact-file.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { recordRunRecord } from '#worker/run-records/service.ts'
import { adminCredentialNeedsBackfillIdentifyCapability } from './admin-credential-needs-backfill-identify.ts'
import { adminCredentialNeedsBackfillCapability } from './admin-credential-needs-backfill.ts'

const readArtifactSourceSnapshot = vi.hoisted(() => vi.fn())
const listJobsForUser = vi.hoisted(() =>
	vi.fn(
		async (_input: { userId: string }) =>
			[] as Array<{
				record: { id: string; sourceId: string; enabled: boolean }
			}>,
	),
)
vi.mock('#worker/jobs/jobs-data.ts', () => ({
	jobsData: () => ({ listJobsForUser }),
}))
vi.mock('#worker/repo/artifact-source-snapshot.ts', () => ({
	readArtifactSourceSnapshot,
}))
const readArtifactTreeAtCommit = vi.hoisted(() => vi.fn())
vi.mock('#worker/repo/artifact-file.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('#worker/repo/artifact-file.ts')>()),
	readArtifactTreeAtCommit,
}))

const testEnv = env as Env & {
	TEST_MIGRATIONS: Array<D1Migration>
	TEST_AUDIT_MIGRATIONS: Array<D1Migration>
}

function context(roles: Array<string>) {
	return {
		env: testEnv,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://example.test',
			user: {
				userId: personIdFromStored('operator'),
				username: 'operator',
				email: 'operator@example.test',
				displayName: 'Operator',
				roles,
			},
		}),
	}
}

function identity(sourceId: string, publishedCommit: string) {
	return { env, sourceId, publishedCommit }
}

async function seedSource(input: {
	id: string
	name: string
	owner: string
	current: string
	serving?: string
	held?: string
}) {
	const source = {
		id: input.id,
		user_id: ownerIdFromStored(input.owner),
		entity_kind: 'package',
		entity_id: `package-${input.id}`,
		repo_id: `repo-${input.id}`,
		manifest_path: 'package.json',
		source_root: '/',
		published_commit: input.current,
		indexed_commit: null,
		last_external_check_at: null,
		external_check_until: null,
		created_at: '2026-01-01T00:00:00Z',
		updated_at: '2026-01-01T00:00:00Z',
	} satisfies EntitySourceRow
	await env.APP_DB.batch([
		env.APP_DB.prepare(
			`INSERT INTO entity_sources (
				id, user_id, entity_kind, entity_id, repo_id, manifest_path, source_root,
				published_commit, serving_commit, held_commit, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		).bind(
			source.id,
			source.user_id,
			source.entity_kind,
			source.entity_id,
			source.repo_id,
			source.manifest_path,
			source.source_root,
			source.published_commit,
			input.serving ?? null,
			input.held ?? null,
			source.created_at,
			source.updated_at,
		),
		env.APP_DB.prepare(
			`INSERT INTO saved_packages (
				id, user_id, name, kody_id, description, source_id, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		).bind(
			source.entity_id,
			source.user_id,
			input.name,
			input.name.split('/')[1],
			'Example package.',
			source.id,
			source.created_at,
			source.updated_at,
		),
	])
	return source
}

function files(name: string, key: string, code = 'export default 1') {
	return {
		'package.json': JSON.stringify({
			name,
			exports: { '.': './index.ts' },
			kody: {
				description: 'Example package.',
				credentials: { [key]: { description: 'Example credential.' } },
			},
		}),
		'index.ts': code,
	}
}

async function publishedState() {
	const [sources, packages, artifacts, approvals, keys] = await Promise.all([
		env.APP_DB.prepare('SELECT * FROM entity_sources ORDER BY id').all(),
		env.APP_DB.prepare('SELECT * FROM saved_packages ORDER BY id').all(),
		env.APP_DB.prepare(
			'SELECT * FROM published_bundle_artifacts ORDER BY id',
		).all(),
		env.APP_DB.prepare(
			'SELECT * FROM package_capability_approvals ORDER BY id',
		).all(),
		env.BUNDLE_ARTIFACTS_KV.list(),
	])
	const values = await Promise.all(
		keys.keys.map(
			async ({ name }) =>
				[name, await env.BUNDLE_ARTIFACTS_KV.get(name)] as const,
		),
	)
	return {
		sources: sources.results,
		packages: packages.results,
		artifacts: artifacts.results,
		approvals: approvals.results,
		kv: Object.fromEntries(values),
	}
}

test('backfill restores a missing or incomplete D1 revision from stored KV', async () => {
	await applyD1Migrations(env.APP_DB, testEnv.TEST_MIGRATIONS)
	await applyD1Migrations(env.AUDIT_DB, testEnv.TEST_AUDIT_MIGRATIONS)
	const source = await seedSource({
		id: 'source-retry',
		name: '@example/retry',
		owner: 'org-example',
		current: 'commit',
	})
	const artifact = identity(source.id, source.published_commit)
	await writePublishedCredentialNeeds({ ...artifact, needs: [] })
	const readRow = () =>
		env.APP_DB.prepare(
			'SELECT revision, epoch, complete, payload_json FROM package_app_credential_needs WHERE org_id = ? AND source_id = ? AND published_commit = ?',
		)
			.bind(source.user_id, source.id, source.published_commit)
			.first<{
				revision: string
				epoch: number
				complete: number
				payload_json: string
			}>()
	const apply = (targets?: Array<{ ownerId: string; packageId: string }>) =>
		adminCredentialNeedsBackfillCapability.handler(
			{ mode: 'apply', targets },
			context(['admin']),
		)
	const dryRun = () =>
		adminCredentialNeedsBackfillCapability.handler({}, context(['admin']))
	expect(await readRow()).toBeNull()
	expect(await dryRun()).toMatchObject({
		alreadyStored: 0,
		pendingRevision: 1,
		written: 0,
	})
	expect(await readRow()).toBeNull()
	await env.APP_DB.prepare(
		`CREATE TRIGGER fail_completion BEFORE UPDATE OF complete
		ON package_app_credential_needs WHEN NEW.complete = 1
		BEGIN SELECT RAISE(ABORT, 'completion failed'); END`,
	).run()
	expect(await apply()).toMatchObject({
		alreadyStored: 0,
		written: 0,
		failed: 1,
	})
	const failed = await readRow()
	expect(failed).toMatchObject({ revision: expect.any(String), complete: 0 })
	expect(await readPublishedCredentialNeeds(artifact)).toEqual([])
	await writePublishedCredentialNeeds({
		...artifact,
		needs: [{ key: 'older' }],
	})
	expect(await dryRun()).toMatchObject({
		alreadyStored: 0,
		pendingRevision: 1,
		written: 0,
	})
	expect(await readRow()).toEqual(failed)
	await env.APP_DB.prepare('DROP TRIGGER fail_completion').run()
	expect(await apply()).toMatchObject({
		alreadyStored: 0,
		written: 1,
		failed: 0,
	})
	const recovered = await readRow()
	expect(recovered).toMatchObject({
		revision: expect.any(String),
		complete: 1,
		payload_json: '[]',
	})
	expect(recovered?.revision).not.toBe(failed?.revision)
	expect(await readPublishedCredentialNeeds(artifact)).toEqual([])
	expect(await apply()).toMatchObject({
		alreadyStored: 1,
		written: 0,
		failed: 0,
	})
	expect(await readRow()).toEqual(recovered)
	const kvKey = buildPublishedCredentialNeedsKvKey(artifact)
	await env.BUNDLE_ARTIFACTS_KV.put(kvKey, '[{"key":"older"}]')
	await env.APP_DB.prepare(
		'UPDATE package_app_credential_needs_rollout SET enabled = 1, epoch = epoch + 1 WHERE id = 1',
	).run()
	expect(
		await apply([{ ownerId: 'wrong-owner', packageId: source.entity_id }]),
	).toMatchObject({ totalScanned: 0, written: 0 })
	expect(await readRow()).toMatchObject({
		revision: recovered?.revision,
		epoch: 0,
	})
	const targets = [{ ownerId: source.user_id, packageId: source.entity_id }]
	expect(await dryRun()).toMatchObject({
		alreadyStored: 0,
		pendingRevision: 1,
		written: 0,
	})
	expect((await readRow())?.revision).toBe(recovered?.revision)
	expect(await apply(targets)).toMatchObject({
		totalScanned: 1,
		written: 0,
		failed: 1,
	})
	expect(await readRow()).toEqual(recovered)
	expect(await env.BUNDLE_ARTIFACTS_KV.get(kvKey)).toBe('[{"key":"older"}]')
	await env.BUNDLE_ARTIFACTS_KV.put(kvKey, '[]')
	expect(await apply(targets)).toMatchObject({
		totalScanned: 1,
		written: 1,
		failed: 0,
	})
	const refreshed = await readRow()
	expect(refreshed).toMatchObject({
		epoch: 1,
		complete: 1,
		payload_json: '[]',
	})
	expect(refreshed?.revision).not.toBe(recovered?.revision)
	expect(await apply(targets)).toMatchObject({ alreadyStored: 1, written: 0 })
	expect(await readRow()).toEqual(refreshed)
	await env.BUNDLE_ARTIFACTS_KV.put(kvKey, '[{"key":"older"}]')
	expect(await dryRun()).toMatchObject({ kvReconcileNeeded: 1, written: 0 })
	expect(await env.BUNDLE_ARTIFACTS_KV.get(kvKey)).toBe('[{"key":"older"}]')
	await env.APP_DB.prepare(
		`INSERT INTO package_app_credential_needs_write_leases
		VALUES (?, ?, ?, ?, 'busy', unixepoch() + 60)`,
	)
		.bind(source.user_id, source.entity_id, source.id, source.published_commit)
		.run()
	expect(await apply(targets)).toMatchObject({
		kvReconcileNeeded: 1,
		kvReconciled: 0,
		failed: 1,
	})
	await env.APP_DB.prepare(
		'DELETE FROM package_app_credential_needs_write_leases WHERE token = ?',
	)
		.bind('busy')
		.run()
	expect(await apply(targets)).toMatchObject({
		kvReconcileNeeded: 0,
		kvReconciled: 1,
		written: 0,
		failed: 0,
	})
	expect(await readRow()).toEqual(refreshed)
	expect(await env.BUNDLE_ARTIFACTS_KV.get(kvKey)).toBe('[]')
	await env.APP_DB.prepare(
		'UPDATE package_app_credential_needs_rollout SET epoch = epoch + 1 WHERE id = 1',
	).run()
	expect(await apply()).toMatchObject({ written: 1, failed: 0 })
	expect(await readRow()).toMatchObject({ epoch: 2, complete: 1 })
	await env.APP_DB.prepare(
		"UPDATE saved_packages SET deleted_at = '2026-01-01' WHERE id = ?",
	)
		.bind(source.entity_id)
		.run()
	expect(await dryRun()).toMatchObject({ totalScanned: 0, written: 0 })
	await env.APP_DB.prepare('DELETE FROM saved_packages WHERE id = ?')
		.bind(source.entity_id)
		.run()
	expect(await apply()).toMatchObject({
		totalScanned: 0,
		written: 0,
		failed: 0,
	})
	expect(await env.BUNDLE_ARTIFACTS_KV.get(kvKey)).toBe('[]')
	await env.APP_DB.prepare(
		'UPDATE package_app_credential_needs_rollout SET enabled = 0, epoch = 0 WHERE id = 1',
	).run()
	await env.BUNDLE_ARTIFACTS_KV.delete(
		buildPublishedCredentialNeedsKvKey(artifact),
	)
	await env.APP_DB.batch([
		env.APP_DB.prepare('DELETE FROM entity_sources WHERE id = ?').bind(
			source.id,
		),
	])
})

test('a site admin can dry-run, resume apply, and verify a closure-only backfill in local D1 and KV', async () => {
	await applyD1Migrations(env.APP_DB, testEnv.TEST_MIGRATIONS)
	await applyD1Migrations(env.AUDIT_DB, testEnv.TEST_AUDIT_MIGRATIONS)
	const root = await seedSource({
		id: 'source-root',
		name: '@example/root',
		owner: 'org-example',
		current: 'd-current',
		serving: 'b-serving',
		held: 'c-held',
	})
	const dependency = await seedSource({
		id: 'source-dependency',
		name: '@example/dependency',
		owner: 'org-example',
		current: 'current',
	})
	const other = await seedSource({
		id: 'source-other',
		name: '@other/package',
		owner: 'org-other',
		current: 'current',
	})
	for (const [artifactName, commit] of [
		['old-module', 'a-old'],
		['old-app', 'a-old'],
		['current-module', 'd-current'],
	] as const) {
		await env.APP_DB.prepare(
			`INSERT INTO published_bundle_artifacts (
				id, user_id, source_id, published_commit, artifact_kind, artifact_name,
				entry_point, kv_key, dependencies_json, created_at, updated_at
			) VALUES (?, ?, ?, ?, 'module', ?, 'index.ts', ?, ?, ?, ?)`,
		)
			.bind(
				artifactName,
				root.user_id,
				root.id,
				commit,
				artifactName,
				artifactName,
				JSON.stringify([{ sourceId: dependency.id, publishedCommit: 'older' }]),
				root.created_at,
				root.updated_at,
			)
			.run()
	}
	const rootFiles = files(
		'@example/root',
		'root',
		"import dependency from 'kody:@example/dependency'; export default dependency",
	)
	for (const commit of ['a-old', 'b-serving', 'c-held', 'd-current']) {
		await writePublishedSourceSnapshot({
			env,
			source: { ...root, published_commit: commit },
			files: rootFiles,
		})
	}
	await writePublishedCredentialNeeds({
		...identity(root.id, 'd-current'),
		userId: root.user_id,
		needs: [],
	})
	await writePublishedSourceSnapshot({
		env,
		source: other,
		files: files('@other/package', 'other'),
	})
	await env.BUNDLE_ARTIFACTS_KV.delete(
		buildPublishedSourceSnapshotKvKey(
			identity(other.id, other.published_commit),
		),
	)
	readArtifactSourceSnapshot.mockImplementation(async ({ repoId }) =>
		repoId === dependency.repo_id
			? { files: files('@example/dependency', 'current_dependency') }
			: null,
	)
	readArtifactTreeAtCommit.mockResolvedValue(null)
	const legacyRead = {
		env,
		userId: root.user_id,
		sourceId: root.id,
		source: { ...root, published_commit: 'a-old' },
	}
	await expect(loadPublishedCredentialNeeds(legacyRead)).rejects.toThrow(
		'Published credential needs are missing. Ask the package owner to republish the package.',
	)

	const before = await publishedState()
	const admin = context(['admin'])
	const operatorPermissions = {
		orgId: ownerIdFromStored('org-operator'),
		permissions: new Set<never>(),
		isOwner: false,
		resourcePermissions: new Map(),
		credentialScopes: null,
	}
	const handle: typeof adminCredentialNeedsBackfillCapability.handler = (
		args,
		ctx,
	) =>
		runWithBoundPermissions(operatorPermissions, () =>
			adminCredentialNeedsBackfillCapability.handler(args, ctx),
		)
	await expect(handle({ mode: 'apply' }, context(['user']))).rejects.toThrow(
		'lacks required role "admin"',
	)
	const dryRun = await handle({}, admin)
	expect(dryRun).toEqual({
		totalScanned: 6,
		alreadyStored: 1,
		pendingRevision: 0,
		kvReconciled: 0,
		kvReconcileNeeded: 0,
		totalLegacy: 5,
		backfillable: 3,
		noSnapshot: 2,
		written: 0,
		failed: 0,
		nextCursor: null,
	})
	expect(readArtifactSourceSnapshot).not.toHaveBeenCalled()
	expect(await publishedState()).toEqual(before)

	const identifiable =
		await adminCredentialNeedsBackfillIdentifyCapability.handler(
			{ limit: 10 },
			admin,
		)
	expect(identifiable.versions).toContainEqual(
		expect.objectContaining({
			packageId: root.entity_id,
			commit: 'a-old',
			reason: 'backfillable',
		}),
	)
	expect(readArtifactSourceSnapshot).toHaveBeenCalled()
	expect(await publishedState()).toEqual(before)

	const first = await handle({ mode: 'apply', limit: 3 }, admin)
	expect(first).toMatchObject({ written: 1, noSnapshot: 2, failed: 0 })
	expect(first.nextCursor).toEqual(expect.any(String))
	await expect(handle({ cursor: first.nextCursor! }, admin)).rejects.toThrow(
		'Invalid backfill cursor',
	)
	const second = await handle(
		{ mode: 'apply', cursor: first.nextCursor! },
		admin,
	)
	expect(second).toMatchObject({
		written: 2,
		alreadyStored: 1,
		failed: 0,
		nextCursor: null,
	})
	expect(readArtifactSourceSnapshot).toHaveBeenCalled()

	const after = await publishedState()
	const addedKeys = ['a-old', 'b-serving', 'c-held'].map((commit) =>
		buildPublishedCredentialNeedsKvKey(identity(root.id, commit)),
	)
	expect(
		Object.keys(after.kv)
			.filter((key) => !(key in before.kv))
			.sort(),
	).toEqual(addedKeys)
	for (const key of addedKeys) delete after.kv[key]
	expect(after).toEqual(before)
	expect(
		await readPublishedCredentialNeeds(identity(root.id, 'a-old')),
	).toEqual([
		expect.objectContaining({
			key: 'current_dependency',
			from: '@example/dependency',
		}),
		expect.objectContaining({ key: 'root' }),
	])
	await expect(loadPublishedCredentialNeeds(legacyRead)).resolves.toEqual([
		expect.objectContaining({
			key: 'current_dependency',
			from: '@example/dependency',
		}),
		expect.objectContaining({ key: 'root' }),
	])
	expect(await handle({ mode: 'apply' }, admin)).toMatchObject({
		written: 0,
		failed: 0,
	})
	expect(await handle({}, admin)).toMatchObject({
		totalLegacy: 2,
		backfillable: 0,
		noSnapshot: 2,
	})

	const incompleteRoot = await seedSource({
		id: 'source-incomplete-root',
		name: '@example/incomplete-root',
		owner: 'org-example',
		current: 'current',
	})
	const manifestOnlyDependency = await seedSource({
		id: 'source-manifest-only',
		name: '@example/manifest-only',
		owner: 'org-example',
		current: 'current',
	})
	await writePublishedSourceSnapshot({
		env,
		source: incompleteRoot,
		files: files(
			'@example/incomplete-root',
			'root',
			"import dependency from 'kody:@example/manifest-only'; export default dependency",
		),
	})
	await writePublishedSourceSnapshot({
		env,
		source: manifestOnlyDependency,
		files: files('@example/manifest-only', 'dependency'),
	})
	await env.BUNDLE_ARTIFACTS_KV.delete(
		buildPublishedSourceSnapshotKvKey(
			identity(
				manifestOnlyDependency.id,
				manifestOnlyDependency.published_commit,
			),
		),
	)

	const beforeIncompleteApply = await publishedState()
	const incomplete =
		await adminCredentialNeedsBackfillIdentifyCapability.handler(
			{ limit: 10 },
			admin,
		)
	expect(incomplete.versions).toContainEqual(
		expect.objectContaining({
			packageId: incompleteRoot.entity_id,
			commit: incompleteRoot.published_commit,
			reason: 'unrecoverable_dependency_closure',
		}),
	)
	expect(await handle({}, admin)).toMatchObject({
		totalLegacy: 4,
		backfillable: 1,
		noSnapshot: 3,
		written: 0,
		failed: 0,
	})
	expect(await handle({ mode: 'apply', limit: 10 }, admin)).toEqual({
		totalScanned: 8,
		alreadyStored: 4,
		pendingRevision: 0,
		kvReconciled: 0,
		kvReconcileNeeded: 0,
		totalLegacy: 4,
		backfillable: 1,
		noSnapshot: 3,
		written: 0,
		failed: 1,
		nextCursor: null,
	})
	expect(await publishedState()).toEqual(beforeIncompleteApply)

	await writePublishedCredentialNeeds({
		...identity(
			manifestOnlyDependency.id,
			manifestOnlyDependency.published_commit,
		),
		userId: manifestOnlyDependency.user_id,
		needs: [
			{
				key: 'root',
				provider: 'another-provider',
				description: 'Example credential.',
				multiple: false,
			},
		],
	})
	const beforeConflictedApply = await publishedState()
	const conflicted =
		await adminCredentialNeedsBackfillIdentifyCapability.handler(
			{ limit: 10 },
			admin,
		)
	expect(conflicted.versions).toContainEqual(
		expect.objectContaining({
			packageId: incompleteRoot.entity_id,
			reason: 'conflicting_declarations',
		}),
	)
	expect(await handle({ mode: 'apply', limit: 10 }, admin)).toEqual({
		totalScanned: 8,
		alreadyStored: 5,
		pendingRevision: 0,
		kvReconciled: 0,
		kvReconcileNeeded: 0,
		totalLegacy: 3,
		backfillable: 1,
		noSnapshot: 2,
		written: 0,
		failed: 1,
		nextCursor: null,
	})
	expect(await publishedState()).toEqual(beforeConflictedApply)
})

test('only a site admin can identify missing closures, including pointers and exact pins, without writes', async () => {
	await applyD1Migrations(env.APP_DB, testEnv.TEST_MIGRATIONS)
	await applyD1Migrations(env.AUDIT_DB, testEnv.TEST_AUDIT_MIGRATIONS)
	const root = await seedSource({
		id: 'b-identify-root',
		name: '@example/identify-root',
		owner: 'org-identify',
		current: 'd-current',
		serving: 'b-serving',
		held: 'c-held',
	})
	const dependent = await seedSource({
		id: 'a-identify-dependent',
		name: '@other/dependent',
		owner: 'org-other',
		current: 'current',
	})
	await writePublishedCredentialNeeds({
		...identity(dependent.id, dependent.published_commit),
		needs: [],
	})
	for (const [id, source, commit, pins] of [
		['identify-old-module', root, 'a-old', []],
		[
			'identify-dependent-one',
			dependent,
			'current',
			['b-serving', 'b-serving', 'a-old', 'not-retained'],
		],
		['identify-dependent-two', dependent, 'older', ['b-serving']],
	] as const) {
		await env.APP_DB.prepare(
			`INSERT INTO published_bundle_artifacts (
				id, user_id, source_id, published_commit, artifact_kind, artifact_name,
				entry_point, kv_key, dependencies_json, created_at, updated_at
			) VALUES (?, ?, ?, ?, 'module', ?, 'index.ts', ?, ?, ?, ?)`,
		)
			.bind(
				id,
				source.user_id,
				source.id,
				commit,
				id,
				id,
				JSON.stringify(
					pins.map((publishedCommit) => ({
						sourceId: root.id,
						publishedCommit,
					})),
				),
				source.created_at,
				source.updated_at,
			)
			.run()
	}
	await writePublishedCredentialNeeds({
		...identity(dependent.id, 'older'),
		needs: [],
	})
	await env.APP_DB.prepare(
		`INSERT INTO community_listings (
			id, owner_user_id, package_id, source_id, kody_id, name, description, license, pinned_commit, package_version
		) VALUES ('identify-listing', ?, ?, ?, 'identify-root', '@example/identify-root', 'Example listing', 'MIT', 'a-old', '0.1.0')`,
	)
		.bind(root.user_id, root.entity_id, root.id)
		.run()
	await env.APP_DB.batch([
		env.APP_DB.prepare(
			'UPDATE saved_packages SET has_app = 1, is_internet_visible = 1 WHERE id = ?',
		).bind(root.entity_id),
		env.APP_DB.prepare(
			`INSERT INTO package_capability_approvals (
				id, package_id, owner_user_id, published_commit, fingerprint, capability_set_json,
				approved_by_user_id, approved_at, created_at, served_at
			) VALUES ('identify-approval', ?, ?, 'a-old', 'example', '[]', 'operator', ?, ?, ?)`,
		).bind(
			root.entity_id,
			root.user_id,
			root.created_at,
			root.created_at,
			root.created_at,
		),
	])
	await writePublishedSourceSnapshot({
		env,
		source: { ...root, published_commit: 'b-serving' },
		files: {
			'package.json': '{invalid',
			'index.ts': 'export default 1',
		},
	})
	const validFiles = files('@example/identify-root', 'root')
	const versionedFiles = {
		...validFiles,
		'package.json': JSON.stringify({
			...JSON.parse(validFiles['package.json']!),
			version: '1.2.3',
		}),
	}
	await writePublishedSourceSnapshot({
		env,
		source: root,
		files: versionedFiles,
	})
	await writePublishedSourceSnapshot({
		env,
		source: { ...root, published_commit: 'c-held' },
		files: versionedFiles,
	})
	await env.BUNDLE_ARTIFACTS_KV.delete(
		buildPublishedSourceSnapshotKvKey(identity(root.id, 'c-held')),
	)
	const before = await publishedState()
	const auditCount = () =>
		env.AUDIT_DB.prepare('SELECT COUNT(*) FROM audit_events').first()
	const admin = context(['admin'])
	const capability = adminCredentialNeedsBackfillIdentifyCapability
	await expect(capability.handler({}, context(['user']))).rejects.toThrow(
		'lacks required role "admin"',
	)
	const dryRun = await adminCredentialNeedsBackfillCapability.handler(
		{ limit: 2 },
		admin,
	)
	const auditBefore = await auditCount()
	await expect(
		capability.handler({ cursor: dryRun.nextCursor! }, admin),
	).rejects.toThrow('Invalid backfill cursor.')
	const empty = await capability.handler({ limit: 2 }, admin)
	expect(empty).toEqual({
		totalScanned: 2,
		versions: [],
		nextCursor: expect.any(String),
	})
	const page = await capability.handler(
		{ limit: 2, cursor: empty.nextCursor! },
		admin,
	)
	const last = await capability.handler(
		{ limit: 2, cursor: page.nextCursor! },
		admin,
	)
	for (let cursor = last.nextCursor; cursor;) {
		const rest = await capability.handler({ cursor }, admin)
		expect(
			rest.versions.some((version) => version.packageId === root.entity_id),
		).toBe(false)
		cursor = rest.nextCursor
	}
	const common = { packageId: root.entity_id, ownerOrgId: root.user_id }
	const picked = [...page.versions, ...last.versions].map(
		({
			ownerHandle,
			sourceId,
			savedPackageByEntityId,
			savedPackageBySourceId,
			enabledJobs,
			enabledTriggers,
			webhooks,
			usage30Days,
			errorName,
			errorMessage,
			...original
		}) => original,
	)
	expect(picked).toEqual([
		{
			...common,
			commit: 'a-old',
			version: '0.1.0',
			reason: 'no_snapshot',
			currentPublished: false,
			serving: false,
			held: false,
			retainedArtifactOnly: true,
			explicitPin: true,
			communityListingPin: true,
			internetVisibleAppPin: true,
			pinningArtifactCount: 1,
		},
		{
			...common,
			commit: 'b-serving',
			version: null,
			reason: 'other',
			errorClass: 'Error',
			currentPublished: false,
			serving: true,
			held: false,
			retainedArtifactOnly: false,
			explicitPin: true,
			communityListingPin: false,
			internetVisibleAppPin: false,
			pinningArtifactCount: 2,
		},
		{
			...common,
			commit: 'c-held',
			version: '1.2.3',
			reason: 'no_snapshot',
			currentPublished: false,
			serving: false,
			held: true,
			retainedArtifactOnly: false,
			explicitPin: false,
			communityListingPin: false,
			internetVisibleAppPin: false,
			pinningArtifactCount: 0,
		},
		{
			...common,
			commit: 'd-current',
			version: '1.2.3',
			reason: 'backfillable',
			currentPublished: true,
			serving: false,
			held: false,
			retainedArtifactOnly: false,
			explicitPin: false,
			communityListingPin: false,
			internetVisibleAppPin: false,
			pinningArtifactCount: 0,
		},
	])
	expect(await publishedState()).toEqual(before)
	expect(await auditCount()).toEqual(auditBefore)
})

test('identify distinguishes the package joins and counts source-linked activity', async () => {
	await applyD1Migrations(env.APP_DB, testEnv.TEST_MIGRATIONS)
	const source = await seedSource({
		id: 'a-evidence-source',
		name: '@example/evidence',
		owner: 'org-evidence',
		current: 'current',
	})
	const deletedAt = '2026-02-01T00:00:00.000Z'
	await env.APP_DB.batch([
		env.APP_DB.prepare(
			"INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, 'example-owner', ?, ?)",
		).bind(source.user_id, source.created_at, source.updated_at),
		env.APP_DB.prepare(
			'UPDATE saved_packages SET deleted_at = ?, source_id = ? WHERE id = ?',
		).bind(deletedAt, 'former-source', source.entity_id),
		env.APP_DB.prepare(
			`INSERT INTO saved_packages (
				id, user_id, name, kody_id, description, source_id, has_app, is_internet_visible, created_at, updated_at
			) VALUES ('source-match', ?, '@example/source-match', 'source-match', '', ?, 1, 1, ?, ?)`,
		).bind(source.user_id, source.id, source.created_at, source.updated_at),
		env.APP_DB.prepare(
			`INSERT INTO enablements (
				id, org_id, package_id, trigger_kind, trigger_name, instance_id,
				enabler_user_id, state, origin, enabled_at, updated_at
			) VALUES ('source-cron', ?, 'older-package', 'cron', 'example', 'source-job', 'operator', 'on', 'enabled', ?, ?)`,
		).bind(source.user_id, source.created_at, source.updated_at),
		env.APP_DB.prepare(
			`INSERT INTO webhook_endpoints (
				id, user_id, package_id, webhook_name, url_secret_hash, created_at, rotated_at
			) VALUES ('example-webhook', ?, 'source-match', 'example', 'hash', ?, ?)`,
		).bind(source.user_id, source.created_at, source.updated_at),
	])
	listJobsForUser.mockResolvedValueOnce([
		{ record: { id: 'source-job', sourceId: source.id, enabled: true } },
		{ record: { id: 'disabled-job', sourceId: source.id, enabled: false } },
		{
			record: { id: 'other-job', sourceId: 'different-source', enabled: true },
		},
	])
	const recent = new Date(Date.now() - 60_000).toISOString()
	for (const [surface, publishedCommit, startedAt] of [
		['job', 'current', recent],
		['app_fetch', 'current', recent],
		['app_fetch', 'old-commit', recent],
		['job', 'current', new Date(Date.now() - 31 * 86_400_000).toISOString()],
	] as const) {
		expect(
			await recordRunRecord({
				env,
				userId: source.user_id,
				status: 'success',
				startedAt,
				context: {
					surface,
					sourceId: source.id,
					publishedCommit,
					name: 'Example',
				},
			}),
		).not.toBeNull()
	}
	const capability = adminCredentialNeedsBackfillIdentifyCapability
	const admin = context(['admin'])
	const result = await capability.handler({ limit: 1 }, admin)
	expect(result.versions).toMatchObject([
		{
			packageId: source.entity_id,
			sourceId: source.id,
			ownerHandle: 'example-owner',
			savedPackageByEntityId: {
				packageId: source.entity_id,
				sourceId: 'former-source',
				name: '@example/evidence',
				ownerHandle: 'example-owner',
				deleted: true,
				deletedAt,
			},
			savedPackageBySourceId: {
				packageId: 'source-match',
				sourceId: source.id,
				name: '@example/source-match',
				deleted: false,
				deletedAt: null,
				hasApp: true,
				internetVisibleApp: true,
			},
			enabledJobs: 1,
			enabledTriggers: 1,
			webhooks: 1,
			usage30Days: {
				executes: { count: null, status: 'unavailable' },
				jobRuns: { count: 1, status: 'retained_records' },
				appRequests: { count: 1, status: 'retained_records' },
			},
		},
	])
})

test('backfill separates missing and transient dependency failures and rejects recursive conflicts', async () => {
	await applyD1Migrations(env.APP_DB, testEnv.TEST_MIGRATIONS)
	const owner = 'org-classification'
	const root = await seedSource({
		id: '000-classification-root',
		name: '@example/classification-root',
		owner,
		current: 'current',
	})
	const dependency = await seedSource({
		id: 'classification-dependency',
		name: '@example/classification-dependency',
		owner,
		current: 'current',
	})
	const leaf = await seedSource({
		id: 'classification-leaf',
		name: '@example/classification-leaf',
		owner,
		current: 'current',
	})
	await writePublishedSourceSnapshot({
		env,
		source: root,
		files: files(
			'@example/classification-root',
			'root',
			"import dependency from 'kody:@example/classification-dependency'; export default dependency",
		),
	})
	const admin = context(['admin'])
	const identify = () =>
		adminCredentialNeedsBackfillIdentifyCapability.handler({ limit: 1 }, admin)
	const apply = () =>
		adminCredentialNeedsBackfillCapability.handler(
			{ mode: 'apply', limit: 1 },
			admin,
		)

	readArtifactSourceSnapshot.mockResolvedValueOnce(null)
	readArtifactTreeAtCommit.mockRejectedValueOnce(
		new ArtifactTreeRepoNotFoundError('Artifact repo was not found.'),
	)
	expect((await identify()).versions).toMatchObject([
		{ packageId: root.entity_id, reason: 'unrecoverable_dependency_closure' },
	])
	readArtifactSourceSnapshot.mockResolvedValueOnce(null)
	const recoveryError = new Error('Artifact read timed out. ' + 'x'.repeat(300))
	recoveryError.name = 'RecoveryTimeoutError'
	readArtifactTreeAtCommit.mockRejectedValueOnce(recoveryError)
	expect((await identify()).versions).toMatchObject([
		{
			packageId: root.entity_id,
			reason: 'other',
			errorClass: 'Error',
			errorName: 'McpCallerError',
			errorMessage: expect.stringMatching(/^Published snapshot for .{177}$/),
			errorCauseName: 'RecoveryTimeoutError',
			errorCauseMessage: recoveryError.message.slice(0, 200),
		},
	])

	await writePublishedSourceSnapshot({
		env,
		source: dependency,
		files: files(
			'@example/classification-dependency',
			'shared',
			"import leaf from 'kody:@example/classification-leaf'; export default leaf",
		),
	})
	await writePublishedCredentialNeeds({
		...identity(leaf.id, leaf.published_commit),
		needs: [
			{
				key: 'shared',
				provider: 'another-provider',
				description: 'Example credential.',
				multiple: false,
			},
		],
	})
	const beforeConflict = await publishedState()
	expect((await identify()).versions).toMatchObject([
		{ packageId: root.entity_id, reason: 'conflicting_declarations' },
	])
	expect(await apply()).toMatchObject({ written: 0, failed: 1 })
	expect(await publishedState()).toEqual(beforeConflict)

	await writePublishedSourceSnapshot({
		env,
		source: leaf,
		files: files('@example/classification-leaf', 'shared'),
	})
	await env.BUNDLE_ARTIFACTS_KV.delete(
		buildPublishedCredentialNeedsKvKey(
			identity(leaf.id, leaf.published_commit),
		),
	)
	expect((await identify()).versions).toMatchObject([
		{ packageId: root.entity_id, reason: 'backfillable' },
	])
	await env.BUNDLE_ARTIFACTS_KV.delete(
		buildPublishedSourceSnapshotKvKey(
			identity(dependency.id, dependency.published_commit),
		),
	)
	readArtifactTreeAtCommit.mockResolvedValue(
		files(
			'@example/classification-dependency',
			'shared',
			"import leaf from 'kody:@example/classification-leaf'; export default leaf",
		),
	)
	const beforeRecovery = await publishedState()
	expect((await identify()).versions).toMatchObject([
		{ packageId: root.entity_id, reason: 'backfillable' },
	])
	expect(await publishedState()).toEqual(beforeRecovery)
	expect(await apply()).toMatchObject({ written: 1, failed: 0 })
	expect(
		await env.BUNDLE_ARTIFACTS_KV.get(
			buildPublishedSourceSnapshotKvKey(
				identity(dependency.id, dependency.published_commit),
			),
		),
	).toBeNull()
})

test('targeted backfill cursors are independent of the order of distinct target IDs', async () => {
	await applyD1Migrations(env.APP_DB, testEnv.TEST_MIGRATIONS)
	const source = await seedSource({
		id: 'source-targeted-cursor',
		name: '@example/targeted-cursor',
		owner: 'org-example',
		current: 'commit-a',
		serving: 'commit-b',
	})
	const targets = [
		{ ownerId: source.user_id, packageId: source.entity_id },
		{ ownerId: 'é', packageId: 'other' },
		{ ownerId: 'e\u0301', packageId: 'other' },
		{ ownerId: 'same-owner', packageId: 'é' },
		{ ownerId: 'same-owner', packageId: 'e\u0301' },
	]
	const handle = adminCredentialNeedsBackfillCapability.handler
	const admin = context(['admin'])
	const first = await handle({ targets, limit: 1 }, admin)
	expect(first.nextCursor).toEqual(expect.any(String))
	await expect(
		handle(
			{ targets: targets.toReversed(), limit: 1, cursor: first.nextCursor! },
			admin,
		),
	).resolves.toMatchObject({ totalScanned: 1, nextCursor: null })
})
