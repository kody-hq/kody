import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import {
	readEntitySourceById,
	updateEntitySource,
} from '#worker/repo/entity-sources.ts'
import { writePublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { loadLegacyMigrationApprovalKeys } from '#worker/credentials/legacy-migration-approvals.ts'
import { checkLegacyPlaceholderPublish } from '#worker/credentials/legacy-placeholder-publish-gate.ts'
import { migrateLegacyCredentialsCodemod } from '#worker/package-codemods/codemods/0022-migrate-legacy-credentials.ts'
import { runWithRequestContext } from '#worker/request-context.ts'
import { runWithDeferredWork } from '#worker/deferred-work.ts'
import {
	PackageServingUpdateQueue,
	pendingServingJobSyncStorageKey,
	servingJobSyncRetryDelaysMs,
	type PackageServingJobSyncStorage,
	type PackageServingUpdate,
} from '#worker/repo/package-serving-update.ts'
import { resolveInternetVisibleApprovedCommit } from '#app/package-app-internet-visible.ts'
import { resolveSavedPackageForPackageAppSlug } from '#worker/package-invocations/module-artifacts.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { approvedCommitCache } from './approved-commit-cache.ts'
import {
	buildCapabilitySet,
	type CapabilitySetEntry,
} from './capability-set.ts'
import { insertPackageCapabilityApproval } from './capability-approvals-repo.ts'
import { emptyDependencySnapshot } from './dependency-snapshot.ts'
import {
	heldForApprovalFromSource,
	listHeldForApprovalPackages,
	loadHeldForApproval,
} from './held-for-approval.ts'
import {
	approvePackageCapabilitySet,
	clearInternetVisible,
	refreshStaleCapabilityApprovalPin,
} from './capability-approval-service.ts'
import {
	advanceServingCommit,
	releaseHeldServingCommit,
} from './serving-commit-advance.ts'

const projection = vi.hoisted(() => ({
	PackageProjectionSupersededError: class PackageProjectionSupersededError extends Error {},
	refreshSavedPackageProjection: vi.fn(async () => undefined),
}))

test('a non-app package can restore its previous serving snapshot without inheriting the abandoned revision approval', async () => {
	const { env, publish } = await setUp({})
	const db = env.APP_DB
	await db
		.prepare(
			'UPDATE saved_packages SET has_app = 0, is_internet_visible = 0 WHERE id = ?',
		)
		.bind(packageId)
		.run()
	const readSource = async () => (await readEntitySourceById(db, sourceId))!
	const original = {
		'package.json': JSON.stringify({
			name: '@owner/site',
			kody: {
				description: 'Site',
				credentials: {
					mail: { kind: 'secret', description: 'Mail' },
					other: { kind: 'secret', description: 'Other' },
				},
			},
		}),
		'index.ts':
			'export const run = () => fetch("https://mail.example", { headers: { Authorization: "Bearer {{secret:mail}}" } })',
	}
	const write = async (
		published_commit: string,
		files: Record<string, string>,
	) =>
		writePublishedSourceSnapshot({
			env,
			source: { ...(await readSource()), published_commit },
			files,
		})
	const advance = (commit: string) =>
		advanceServingCommit({ env, sourceId, userId: ownerId, commit })
	const pending = () =>
		loadLegacyMigrationApprovalKeys({ db, orgId: ownerId, packageId })

	await write('commit-a', original)
	await db
		.prepare(`INSERT INTO legacy_credential_migration_approvals
			(org_id, package_id, source_id, commit_sha, need_key, baseline_commit_sha)
			VALUES (?, ?, ?, 'commit-a', 'other', 'earlier')`)
		.bind(ownerId, packageId, sourceId)
		.run()
	await publish('commit-b')
	await write('commit-b', {
		...original,
		'index.ts':
			'import { credential } from "kody:runtime"; export const run = async () => (await credential("mail")).fetch("https://mail.example")',
	})
	expect((await readSource()).previous_serving_commit).toBeNull()
	await expect(advance('commit-b')).resolves.toBe(true)
	await expect(pending()).resolves.toEqual(new Set(['mail', 'other']))

	const source = await readSource()
	expect(source.previous_serving_commit).toBe('commit-a')
	await expect(
		checkLegacyPlaceholderPublish({
			env,
			source,
			files: original,
			nextCommit: 'commit-c',
		}),
	).resolves.toMatchObject({ block: false })
	await expect(
		checkLegacyPlaceholderPublish({
			env,
			source,
			files: {
				...original,
				'index.ts': original['index.ts'] + '\nexport const extra = 1',
			},
			nextCommit: 'commit-c',
		}),
	).resolves.toMatchObject({ block: true })
	await publish('commit-c')
	await write('commit-c', original)
	await expect(advance('commit-c')).resolves.toBe(true)
	await expect(pending()).resolves.toEqual(new Set(['other']))
})

const prewarmPublishedPackageApp = vi.hoisted(() => vi.fn())
vi.mock('#worker/package-runtime/package-app-prewarm.ts', () => ({
	prewarmPublishedPackageApp,
}))

vi.mock('#worker/package-registry/service.ts', () => projection)

const jobs = vi.hoisted(() => ({
	syncPublishedPackageJobs: vi.fn(async (_input: unknown) => false),
}))

type JobSyncCall = { commit: string; checkOnly: boolean; actorUserId?: string }

/** The commits the job rows were written for, in order. A check writes none. */
function jobRowCommits() {
	return jobs.syncPublishedPackageJobs.mock.calls
		.map(([call]) => call as JobSyncCall)
		.filter((call) => !call.checkOnly)
		.map((call) => call.commit)
}

vi.mock('#worker/jobs/service.ts', () => jobs)

const credentialPruning = vi.hoisted(() => ({
	pruneCredentialMappingsAfterPublish: vi.fn(async (_input: unknown) => {}),
}))

vi.mock(
	'#worker/repo/prune-published-credential-mappings.ts',
	() => credentialPruning,
)

const ownerNotice = vi.hoisted(() => ({
	notifyOwnersOfHeldPublish: vi.fn(async (_input: unknown) => ({
		recipients: 1,
		delivered: 1,
	})),
}))

vi.mock('./held-for-approval-notice.ts', () => ownerNotice)

const compute = vi.hoisted(() => ({
	entriesByCommit: new Map<string, Array<unknown>>(),
	onCompute: undefined as undefined | ((commit: string) => Promise<void>),
}))

vi.mock('./compute-package-capability-set.ts', () => ({
	computePackageCapabilitySet: async (input: {
		packageId: string
		packageKodyId: string
		sourceId: string
		publishedCommit: string
	}) => {
		await compute.onCompute?.(input.publishedCommit)
		const entries = compute.entriesByCommit.get(input.publishedCommit)
		if (!entries)
			throw new Error(`no capability set for ${input.publishedCommit}`)
		return {
			capabilitySet: await buildCapabilitySet(
				entries as Array<CapabilitySetEntry>,
			),
			dependencySnapshot: emptyDependencySnapshot({
				packageId: input.packageId,
				kodyId: input.packageKodyId,
				sourceId: input.sourceId,
				publishedCommit: input.publishedCommit,
			}),
			declarations: { unboundNeeds: [], manifestFields: [] },
		}
	},
}))

const profileGrants = vi.hoisted(() => ({
	applyApprovedPackageAppProfileGrants: vi.fn(async () => ({
		status: 'skipped' as const,
	})),
}))
vi.mock(
	'#worker/package-runtime/package-app-profile-publish.ts',
	() => profileGrants,
)

vi.mock(
	'#worker/test-support/apply-all-migrations.ts',
	async (importOriginal) =>
		(
			await import('#worker/credentials/cached-migrations.test-support.ts')
		).withCachedMigrations(await importOriginal()),
)

const ownerId = ownerIdFromStored('org-owner')
const packageId = 'pkg-site'
const sourceId = 'source-site'
const now = '2026-11-14T00:00:00.000Z'

const storage: CapabilitySetEntry = {
	kind: 'storage',
	storageId: packageId,
	hosts: [],
	via: ['site'],
}
const mailCredential: CapabilitySetEntry = {
	kind: 'credential',
	credentialId: 'cred-mail',
	credentialKind: 'secret',
	hosts: ['api.mail.example'],
	placement: 'header',
	via: ['site'],
}

beforeEach(() => {
	prewarmPublishedPackageApp.mockReset()
	credentialPruning.pruneCredentialMappingsAfterPublish.mockClear()
	compute.entriesByCommit.clear()
	compute.onCompute = undefined
	projection.refreshSavedPackageProjection.mockClear()
	ownerNotice.notifyOwnersOfHeldPublish.mockClear()
	jobs.syncPublishedPackageJobs.mockReset()
	jobs.syncPublishedPackageJobs.mockResolvedValue(false)
	approvedCommitCache.delete(packageId)
	profileGrants.applyApprovedPackageAppProfileGrants.mockClear()
	vi.spyOn(console, 'warn').mockImplementation(() => {})
})

async function setUp(input: { approvedEntries?: Array<CapabilitySetEntry> }) {
	const sqlite = new DatabaseSync(':memory:')
	const auditSqlite = new DatabaseSync(':memory:')
	applyAllMigrations(
		auditSqlite,
		new URL('../../audit-migrations/', import.meta.url),
	)
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	sqlite
		.prepare(
			`INSERT INTO entity_sources (
				id, user_id, entity_kind, entity_id, repo_id, published_commit,
				serving_commit, manifest_path, source_root, created_at, updated_at
			) VALUES (?, ?, 'package', ?, 'repo-site', 'commit-a', 'commit-a',
				'package.json', '/', ?, ?)`,
		)
		.run(sourceId, ownerId, packageId, now, now)
	sqlite
		.prepare(
			`INSERT INTO saved_packages (
				id, user_id, name, kody_id, description, source_id, has_app,
				is_internet_visible, created_at, updated_at
			) VALUES (?, ?, '@owner/site', 'site', 'A public site', ?, 1, 1, ?, ?)`,
		)
		.run(packageId, ownerId, sourceId, now, now)
	if (input.approvedEntries) {
		const approved = await buildCapabilitySet(input.approvedEntries)
		sqlite
			.prepare(
				`INSERT INTO package_capability_approvals (
					id, package_id, owner_user_id, published_commit, fingerprint,
					capability_set_json, dependency_snapshot_json,
					approved_by_user_id, approved_at, created_at, served_at
				) VALUES ('approval-a', ?, ?, 'commit-a', ?, ?, '{}', 'person-owner', ?, ?, ?)`,
			)
			.run(
				packageId,
				ownerId,
				approved.fingerprint,
				JSON.stringify(approved.entries),
				now,
				now,
				now,
			)
	}
	const queue = new PackageServingUpdateQueue()
	const env = {
		APP_DB: db,
		AUDIT_DB: createD1FromSqlite(auditSqlite),
		BUNDLE_ARTIFACTS_KV: createMemoryKvNamespace().kv,
		REPO_SESSION: {
			idFromName: (name: string) => name,
			get: () => ({
				updatePackageServing: (update: PackageServingUpdate) =>
					queue.run(env, update),
			}),
		},
	} as unknown as Env
	const savedPackage = {
		id: packageId,
		userId: ownerId,
		kodyId: 'site',
		sourceId,
		hasApp: true,
		isInternetVisible: true,
	} as SavedPackageRecord
	const publicCommit = async () => {
		approvedCommitCache.delete(packageId)
		return await resolveInternetVisibleApprovedCommit({
			env,
			lookup: { savedPackage, retired: false },
		})
	}
	const publish = async (commit: string) => {
		await updateEntitySource(db, {
			id: sourceId,
			userId: ownerId,
			publishedCommit: commit,
			manifestPath: 'package.json',
			sourceRoot: '/',
			externalCheckUntil: null,
		})
	}
	const approvalCommits = () =>
		sqlite
			.prepare(
				`SELECT published_commit FROM package_capability_approvals
				ORDER BY approved_at, published_commit`,
			)
			.all()
			.map((row) => row['published_commit'])
	const servingCommit = () =>
		sqlite
			.prepare('SELECT serving_commit FROM entity_sources WHERE id = ?')
			.get(sourceId)?.['serving_commit']
	const heldCommit = () =>
		sqlite
			.prepare('SELECT held_commit FROM entity_sources WHERE id = ?')
			.get(sourceId)?.['held_commit']
	// The owner approves the live capability set from the approval page.
	const approveLive = async () => {
		const commit = sqlite
			.prepare('SELECT published_commit FROM entity_sources WHERE id = ?')
			.get(sourceId)?.['published_commit']
		const entries = compute.entriesByCommit.get(String(commit))
		const capabilitySet = await buildCapabilitySet(
			(entries ?? []) as Array<CapabilitySetEntry>,
		)
		return await approvePackageCapabilitySet({
			env,
			ownerUserId: ownerId,
			actorUserId: 'person-owner',
			savedPackage,
			requestUrl: 'https://kody.test/',
			expectedFingerprint: capabilitySet.fingerprint,
			recordPin: true,
		})
	}
	// Members, the owner and jobs read the serving commit; anonymous
	// visitors read the approved commit. On an internet-visible app they
	// must always match.
	const expectEveryoneOn = async (commit: string) => {
		expect(servingCommit()).toBe(commit)
		await expect(publicCommit()).resolves.toBe(commit)
	}
	return {
		heldCommit,
		approveLive,
		expectEveryoneOn,
		db,
		env,
		savedPackage,
		sqlite,
		publicCommit,
		publish,
		approvalCommits,
		servingCommit,
	}
}

test('approval schedules prewarm when the public commit already serves', async () => {
	const site = await setUp({})
	compute.entriesByCommit.set('commit-a', [storage])
	await expect(site.publicCommit()).resolves.toBeNull()
	const work: Array<Promise<unknown>> = []
	await runWithDeferredWork((promise) => work.push(promise), site.approveLive)
	await site.expectEveryoneOn('commit-a')
	expect(work).toHaveLength(1)
	await Promise.all(work)
	expect(prewarmPublishedPackageApp).toHaveBeenCalledExactlyOnceWith({
		env: site.env,
		userId: ownerId,
		packageId,
		sourceId,
		commit: 'commit-a',
	})
})

test('disabling internet visibility drops warm admission before writing the settings audit', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	const lookup = () =>
		resolveSavedPackageForPackageAppSlug({
			db: site.db,
			userId: ownerId,
			slug: 'site',
		})
	await expect(lookup()).resolves.toMatchObject({
		savedPackage: { isInternetVisible: true },
	})
	await expect(site.publicCommit()).resolves.toBe('commit-a')
	const auditStarted = Promise.withResolvers<void>()
	const finishAudit = Promise.withResolvers<void>()
	const prepare = site.db.prepare.bind(site.db)
	const auditSpy = vi.spyOn(site.db, 'prepare').mockImplementation((sql) => {
		const statement = prepare(sql)
		if (!sql.startsWith('INSERT INTO org_audit_outbox')) return statement
		return {
			...statement,
			bind(...values: Array<unknown>) {
				const bound = statement.bind(...values)
				return {
					...bound,
					async run() {
						auditStarted.resolve()
						await finishAudit.promise
						return await bound.run()
					},
				} as D1PreparedStatement
			},
		} as D1PreparedStatement
	})
	const clearing = clearInternetVisible({
		env: { ...site.env, AUDIT_DB: site.db },
		ownerUserId: ownerId,
		packageId,
	})
	try {
		await Promise.race([
			auditStarted.promise,
			clearing.then(() => {
				throw new Error('Visibility update completed before the audit started')
			}),
		])
		expect(approvedCommitCache.get(packageId)).toBeNull()
		await expect(lookup()).resolves.toMatchObject({
			savedPackage: { isInternetVisible: false },
		})
	} finally {
		finishAudit.resolve()
		await clearing
		auditSpy.mockRestore()
	}
})

test('a republish with the same capabilities carries its approval forward with no gap', async () => {
	const site = await setUp({ approvedEntries: [storage, mailCredential] })
	compute.entriesByCommit.set('commit-b', [mailCredential, storage])

	// The pointer moves before the build finishes: visitors keep commit-a.
	await site.publish('commit-b')
	await expect(site.publicCommit()).resolves.toBe('commit-a')

	await expect(
		advanceServingCommit({
			env: site.env,
			sourceId,
			userId: ownerId,
			commit: 'commit-b',
		}),
	).resolves.toBe(true)
	expect(site.servingCommit()).toBe('commit-b')
	expect(site.approvalCommits()).toEqual(['commit-a', 'commit-b'])
	await expect(site.publicCommit()).resolves.toBe('commit-b')
	// The carried approval re-applies its profile grants to the new commit.
	expect(
		profileGrants.applyApprovedPackageAppProfileGrants,
	).toHaveBeenCalledWith(
		expect.objectContaining({ orgId: ownerId, packageId, commit: 'commit-b' }),
	)
})

test('a narrower republish is carried forward too', async () => {
	const site = await setUp({ approvedEntries: [storage, mailCredential] })
	compute.entriesByCommit.set('commit-b', [storage])
	await site.publish('commit-b')

	await advanceServingCommit({
		env: site.env,
		sourceId,
		userId: ownerId,
		commit: 'commit-b',
	})
	await expect(site.publicCommit()).resolves.toBe('commit-b')
	// Publish already projected commit-b; nothing needs settling.
	expect(projection.refreshSavedPackageProjection).not.toHaveBeenCalled()
})

test('records migration approvals only when the held revision becomes serving', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	compute.entriesByCommit.set('commit-b', [storage, mailCredential])
	const source = (await readEntitySourceById(site.db, sourceId))!
	const write = (commit: string, sourceText: string, credentials = {}) =>
		writePublishedSourceSnapshot({
			env: site.env,
			source: { ...source, published_commit: commit },
			files: {
				'package.json': JSON.stringify({
					name: '@owner/site',
					kody: { description: 'A public site', credentials },
				}),
				'index.ts': sourceText,
			},
		})
	await write(
		'commit-a',
		`export const run = () => fetch('https://api.mail.example', {
		headers: { 'x-key': '{{secret:mail}}' },
	})`,
	)
	await write('commit-b', `export const run = () => credential('mail')`, {
		mail: { kind: 'secret', description: 'Mail API Key' },
	})
	const keysAt = (commit: string) =>
		loadLegacyMigrationApprovalKeys({
			db: site.db,
			orgId: ownerId,
			packageId,
			commit,
		})
	const advance = () =>
		advanceServingCommit({
			env: site.env,
			sourceId,
			userId: ownerId,
			commit: 'commit-b',
		})
	await site.publish('commit-b')
	await expect(advance()).resolves.toBe(false)
	await expect(keysAt('commit-b')).resolves.toEqual(new Set())
	await site.approveLive()
	await site.expectEveryoneOn('commit-b')
	await expect(keysAt('commit-b')).resolves.toEqual(new Set(['mail']))
	await expect(advance()).resolves.toBe(true)
	await expect(keysAt('commit-b')).resolves.toEqual(new Set(['mail']))
	await expect(keysAt('commit-a')).resolves.toEqual(new Set())
	await write('commit-c', `export const run = () => credential('mail')`, {
		mail: { kind: 'secret', description: 'Updated description' },
	})
	compute.entriesByCommit.set('commit-c', [storage, mailCredential])
	await site.publish('commit-c')
	await expect(
		advanceServingCommit({
			env: site.env,
			sourceId,
			userId: ownerId,
			commit: 'commit-c',
		}),
	).resolves.toBe(true)
	await expect(keysAt('commit-c')).resolves.toEqual(new Set(['mail']))
})

test.each([
	'positive',
	'literal integration token',
	'literal integration helper',
	'computed integration helper',
	'lookalike integration helper',
	'already declared',
	'providerless Key',
	'providerless Key with explicit provider',
	'renamed need',
	'unchanged need',
	'unique need mode',
	'ambiguous need mode',
	'ambiguous compatible references',
	'exact name among compatible references',
	'removed mapping',
	'previously removed mapping',
	'declined mapping',
	'revoked mapping',
	'different credential',
	'existing mapping',
	'pending owner approval',
	'ambiguous',
	'new credential',
	'policy changed during proof',
	'blank baseline',
	'incomplete',
	'wider host',
	'new literal destination',
	'wildcard',
	'different placement',
	'signing',
	'trigger change',
	'first publish',
	'superseded',
] as const)('restricted migration: %s', async (scenario) => {
	const site = await setUp({ approvedEntries: [storage] })
	const { db } = site
	const host = 'api.mail.example'
	const helper = scenario.endsWith('integration helper')
	const oauth = helper || scenario === 'literal integration token'
	const inject = oauth
		? { kind: 'header', name: 'Authorization', format: 'Bearer {value}' }
		: { kind: 'header', name: 'x-key', format: '{value}' }
	const hosts =
		scenario === 'wider host'
			? ['other.example']
			: scenario === 'wildcard'
				? ['*.mail.example']
				: [host]
	const makeKey = async (
		bucket: string,
		scope: string,
		binding: string,
		id: string,
		name = 'mail',
	) => {
		await db
			.prepare(`INSERT INTO secret_buckets
			(id, user_id, scope, binding_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
			.bind(bucket, ownerId, scope, binding, now, now)
			.run()
		await db
			.prepare(`INSERT INTO secret_entries
			(id, bucket_id, name, encrypted_value, provider, allowed_hosts, allowed_packages, inject_json, created_at, updated_at)
			VALUES (?, ?, ?, 'test-value', ?, ?, ?, ?, ?, ?)`)
			.bind(
				id,
				bucket,
				name,
				scenario.startsWith('providerless Key') ? null : 'mail',
				JSON.stringify(hosts),
				JSON.stringify(scenario === 'already declared' ? [] : [packageId]),
				JSON.stringify(inject),
				scenario === 'new credential' && id === 'legacy-mail'
					? '2999-01-01T00:00:00Z'
					: now,
				now,
			)
			.run()
	}
	if (oauth) {
		await db
			.prepare(`INSERT INTO user_oauth_apps (user_id, slug, provider, client_id, token_url, api_base_url, flow)
			VALUES (?, 'mail-app', 'mail', 'test-client', ?, ?, 'pkce')`)
			.bind(ownerId, `https://${host}/token`, `https://${host}`)
			.run()
		await db
			.prepare(`INSERT INTO user_integrations
			(id, user_id, name, app_slug, provider, required_hosts_json, access_token_encrypted, usage_mode, connected_at, created_at, updated_at)
			VALUES ('legacy-mail', ?, 'mail', 'mail-app', 'mail', ?, 'test-value', 'any', ?, ?, ?)`)
			.bind(ownerId, JSON.stringify([host]), now, now, '2999-01-01T00:00:00Z')
			.run()
	} else {
		await makeKey('org-keys', 'user', '', 'legacy-mail')
	}
	if (scenario === 'different placement')
		await db
			.prepare(
				'UPDATE secret_entries SET placement_json = \'{"headers":["x-other"]}\' WHERE id = \'legacy-mail\'',
			)
			.run()
	if (scenario === 'ambiguous')
		await makeKey('package-keys', 'package', packageId, 'also-mail')
	const twoCompatible =
		scenario === 'ambiguous compatible references' ||
		scenario === 'exact name among compatible references' ||
		scenario === 'new credential'
	if (twoCompatible)
		await makeKey(
			'alternate-package-keys',
			'package',
			packageId,
			'other-mail',
			'backup',
		)
	const picks =
		scenario === 'unique need mode' || scenario === 'removed mapping'
			? ['legacy-mail']
			: scenario === 'ambiguous need mode'
				? ['legacy-mail', 'another-key']
				: scenario === 'revoked mapping'
					? ['deleted-key']
					: scenario === 'different credential'
						? ['alternate-key']
						: scenario === 'existing mapping'
							? []
							: null
	if (picks)
		await db
			.prepare(`INSERT INTO credential_mappings
			(id, org_id, package_id, target, need_key, credential_ids_json, created_at, updated_at)
			VALUES ('explicit', ?, ?, 'org', 'mail', ?, ?, ?)`)
			.bind(ownerId, packageId, JSON.stringify(picks), now, now)
			.run()
	if (scenario === 'removed mapping')
		await db
			.prepare("DELETE FROM credential_mappings WHERE id = 'explicit'")
			.run()
	if (scenario === 'previously removed mapping')
		await site.env.AUDIT_DB.prepare(
			`INSERT INTO org_audit_events (id, org_id, action, resource_type, resource_id, result, details_json, created_at)
			VALUES ('past-removal', ?, 'credential.mapping.update', 'package', ?, 'success', '{"needKey":"mail","afterCredentialIds":null}', ?)`,
		)
			.bind(ownerId, packageId, now)
			.run()
	if (scenario === 'declined mapping') {
		await db
			.prepare(`INSERT INTO credential_mapping_proposals
			(id, org_id, package_id, person_user_id, agent_credential_kind, agent_credential_id, proposal_json, created_at)
			VALUES ('proposal', ?, ?, 'person-owner', 'cli', 'agent', '{}', ?)`)
			.bind(ownerId, packageId, now)
			.run()
		await db
			.prepare(`INSERT INTO approval_bundles (id, org_id, person_user_id, items_json, created_at)
			VALUES ('bundle', ?, 'person-owner', '[]', ?)`)
			.bind(ownerId, now)
			.run()
		await db
			.prepare(`INSERT INTO approval_bundle_decisions
			(bundle_id, item_key, decision, decided_by_user_id, decided_at, finalized_at)
			VALUES ('bundle', 'credential-picks:proposal', 'denied', 'person-owner', ?, ?)`)
			.bind(now, now)
			.run()
	}
	if (scenario === 'pending owner approval')
		await db
			.prepare(
				`INSERT INTO legacy_credential_migration_approvals
				(org_id, package_id, source_id, commit_sha, need_key, baseline_commit_sha)
				VALUES (?, ?, ?, 'commit-a', 'mail', 'prior-legacy')`,
			)
			.bind(ownerId, packageId, sourceId)
			.run()
	const source = (await readEntitySourceById(db, sourceId))!
	const files: Record<string, string> = {
		'package.json': JSON.stringify({
			name: '@owner/site',
			kody: {
				description: 'A public site',
				...(oauth
					? { credentials: { mail: { kind: 'oauth', description: 'Mail' } } }
					: {}),
				...([
					'already declared',
					'unchanged need',
					'unique need mode',
					'ambiguous need mode',
					'removed mapping',
					'previously removed mapping',
					'declined mapping',
					'revoked mapping',
					'different credential',
				].includes(scenario)
					? { credentials: { mail: { kind: 'secret', description: 'Mail' } } }
					: {}),
			},
		}),
		'index.ts': helper
			? `${scenario === 'lookalike integration helper' ? 'const createAuthenticatedFetch = async (_name: string) => fetch' : 'import { createAuthenticatedFetch } from "kody:runtime"'}
				const connection = 'mail'
				export const run = async (url: string) => (await createAuthenticatedFetch(${scenario === 'computed integration helper' ? 'connection' : '"mail"'}))(url)`
			: `export async function run() {
			return fetch('https://${host}/email', { headers: {
				${oauth ? "'Authorization': 'Bearer {{integration-token:mail}}'" : "'x-key': '{{secret:mail}}'"}
			} })
		}`,
	}
	const write = (commit: string, files: Record<string, string>) =>
		writePublishedSourceSnapshot({
			env: site.env,
			source: { ...source, published_commit: commit },
			files,
		})
	const migrated = helper
		? {
				changed: true,
				files: {
					...files,
					'index.ts': `import { credential } from "kody:runtime"
					export const run = async (url: string) => (await credential("mail")).fetch(url)`,
				},
			}
		: await migrateLegacyCredentialsCodemod.transform(files, {
				packageName: '@owner/site',
				checkLegacyCredentialPlacement: async () => 'match',
			})
	expect(migrated.changed).toBe(true)
	if (scenario === 'incomplete') files['broken.ts'] = 'function {'
	if (twoCompatible)
		files['backup.ts'] =
			`export const backup = () => fetch("https://${host}/backup", { headers: { "x-key": "{{secret:backup}}" } })`
	if (scenario !== 'blank baseline') await write('commit-a', files)
	if (scenario === 'first publish')
		await db
			.prepare('UPDATE entity_sources SET serving_commit = NULL WHERE id = ?')
			.bind(sourceId)
			.run()
	const nextFiles: Record<string, string> = { ...migrated.files }
	if (scenario === 'providerless Key with explicit provider') {
		const manifest = JSON.parse(nextFiles['package.json']!)
		manifest.kody.credentials.mail.provider = 'mail'
		nextFiles['package.json'] = JSON.stringify(manifest)
	}
	if (
		[
			'renamed need',
			'unique need mode',
			'ambiguous need mode',
			'ambiguous compatible references',
		].includes(scenario)
	) {
		nextFiles['index.ts'] = nextFiles['index.ts']!.replace(
			'("mail")',
			'("mailApi")',
		)
		const manifest = JSON.parse(nextFiles['package.json']!)
		manifest.kody.credentials = {
			mailApi: { ...manifest.kody.credentials.mail, provider: 'mail' },
		}
		nextFiles['package.json'] = JSON.stringify(manifest)
	}
	if (scenario === 'unchanged need') {
		const call =
			'import { credential } from "kody:runtime"\nexport const open = () => credential("mail")'
		await write('commit-a', {
			...files,
			'index.ts': files['index.ts'] + '\n' + call,
		})
		nextFiles['index.ts'] = call
	}
	if (scenario === 'signing' || scenario === 'new literal destination')
		nextFiles['index.ts'] += `\nimport { credential } from "kody:runtime"
			export async function extra(path: string) {
				const client = await credential("mail")
				${scenario === 'signing' ? 'return client.sign()' : 'const send = client.fetch; return send(\x60https://other.example/\x24{path}\x60)'}
			}`
	if (scenario === 'trigger change') {
		const manifest = JSON.parse(nextFiles['package.json']!)
		manifest.kody.jobs = { later: { cron: '0 0 * * *', tool: 'run' } }
		nextFiles['package.json'] = JSON.stringify(manifest)
	}
	await write('commit-b', nextFiles)
	compute.entriesByCommit.set('commit-b', [storage])
	await site.publish('commit-b')
	if (scenario === 'superseded') await site.publish('commit-c')
	if (scenario === 'policy changed during proof') {
		const prepare = db.prepare.bind(db)
		const spy = vi.spyOn(db, 'prepare').mockImplementation((sql) => {
			if (sql.startsWith('SELECT COUNT(*) AS count FROM credentials')) {
				spy.mockRestore()
				site.sqlite.exec(
					"UPDATE secret_entries SET inject_json = NULL WHERE id = 'legacy-mail'",
				)
			}
			return prepare(sql)
		})
	}
	const advance = () =>
		advanceServingCommit({
			env: site.env,
			sourceId,
			userId: ownerId,
			commit: 'commit-b',
		})
	if (scenario === 'superseded') {
		await expect(advance()).resolves.toBe(false)
	} else {
		if (!(await advance())) await site.approveLive()
		await site.expectEveryoneOn('commit-b')
	}
	const query = (sql: string) => db.prepare(sql).all()
	const mappings = () =>
		query(
			'SELECT id, credential_ids_json, grandfathered_json FROM credential_mappings',
		)
	const approvals: Partial<Record<typeof scenario, Array<string>>> = {
		'pending owner approval': ['mail'],
		'removed mapping': ['mail'],
		'previously removed mapping': ['mail'],
		'declined mapping': ['mail'],
		'revoked mapping': ['mail'],
		'different credential': ['mail'],
		'providerless Key with explicit provider': ['mail'],
		'policy changed during proof': ['mail'],
		'blank baseline': [],
		incomplete: [],
		'unchanged need': [],
		'ambiguous need mode': ['mailApi'],
	}
	if (approvals[scenario]) {
		const input = { db, orgId: ownerId, packageId, commit: 'commit-b' }
		const keys = await loadLegacyMigrationApprovalKeys(input)
		expect(keys).toEqual(new Set(approvals[scenario]))
	}
	const audit = () =>
		query(
			"SELECT payload_json FROM org_audit_outbox WHERE json_extract(payload_json, '$.action') = 'credential.mapping.update'",
		)
	if (
		[
			'positive',
			'literal integration token',
			'literal integration helper',
			'exact name among compatible references',
			'already declared',
			'providerless Key',
			'renamed need',
			'unique need mode',
		].includes(scenario)
	) {
		expect(
			(await mappings()).results.filter((row) => row.grandfathered_json),
		).toEqual([
			{
				id: expect.any(String),
				credential_ids_json: '["legacy-mail"]',
				grandfathered_json: JSON.stringify({ hosts: [host], inject }),
			},
		])
		const audited = (await audit()).results
		expect(audited).toEqual([
			{
				payload_json: expect.stringContaining('legacy_migration_grandfathered'),
			},
		])
		expect(audited[0]?.payload_json).not.toContain('legacy-mail')
		await advance()
		const count = scenario === 'unique need mode' ? 2 : 1
		expect((await mappings()).results).toHaveLength(count)
		expect((await audit()).results).toHaveLength(1)
	} else {
		expect((await audit()).results).toHaveLength(0)
		expect((await mappings()).results).toEqual(
			picks && scenario !== 'removed mapping'
				? [
						{
							id: 'explicit',
							credential_ids_json: JSON.stringify(picks),
							grandfathered_json: null,
						},
					]
				: [],
		)
	}
})

test('a wider republish holds everyone on the approved version until it is approved', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	compute.entriesByCommit.set('commit-b', [storage, mailCredential])
	await site.publish('commit-b')

	await expect(
		advanceServingCommit({
			env: site.env,
			sourceId,
			userId: ownerId,
			commit: 'commit-b',
		}),
	).resolves.toBe(false)
	// Members, the owner and visitors all keep commit-a.
	await site.expectEveryoneOn('commit-a')
	expect(
		credentialPruning.pruneCredentialMappingsAfterPublish,
	).not.toHaveBeenCalled()
	expect(site.heldCommit()).toBe('commit-b')
	expect(site.approvalCommits()).toEqual(['commit-a'])
	// Jobs, subscriptions and skills settle back to the commit everyone runs.
	expect(projection.refreshSavedPackageProjection).toHaveBeenCalledTimes(1)
	expect(projection.refreshSavedPackageProjection).toHaveBeenCalledWith(
		expect.objectContaining({
			packageId,
			sourceId,
			rebuildArtifacts: false,
		}),
	)
	projection.refreshSavedPackageProjection.mockClear()
	// Held: the job rows stay on the commit everyone runs.
	expect(jobRowCommits().every((commit) => commit === 'commit-a')).toBe(true)

	// A rebuild of the held commit keeps holding it without a new check.
	compute.entriesByCommit.delete('commit-b')
	await advanceServingCommit({
		env: site.env,
		sourceId,
		userId: ownerId,
		commit: 'commit-b',
	})
	await site.expectEveryoneOn('commit-a')

	// Approving releases everyone to commit-b at once, definitions included.
	compute.entriesByCommit.set('commit-b', [storage, mailCredential])
	projection.refreshSavedPackageProjection.mockClear()
	await site.approveLive()
	await site.expectEveryoneOn('commit-b')
	expect(
		credentialPruning.pruneCredentialMappingsAfterPublish,
	).toHaveBeenCalledWith(
		expect.objectContaining({
			publishedCommit: 'commit-b',
			actorUserId: 'person-owner',
		}),
	)
	expect(site.heldCommit()).toBeNull()
	expect(projection.refreshSavedPackageProjection).toHaveBeenCalledTimes(1)
	// Jobs switch with the code, enabled as the approver.
	expect(jobs.syncPublishedPackageJobs).toHaveBeenLastCalledWith(
		expect.objectContaining({
			packageId,
			sourceId,
			commit: 'commit-b',
			checkOnly: false,
			actorUserId: 'person-owner',
		}),
	)
})

test('republishing a historical approved commit holds when its current set widens', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	compute.entriesByCommit.set('commit-b', [storage])
	await site.publish('commit-b')
	await advanceServingCommit({
		env: site.env,
		sourceId,
		userId: ownerId,
		commit: 'commit-b',
	})
	await site.expectEveryoneOn('commit-b')
	compute.entriesByCommit.set('commit-a', [storage, mailCredential])
	await site.publish('commit-a')
	await expect(
		advanceServingCommit({
			env: site.env,
			sourceId,
			userId: ownerId,
			commit: 'commit-a',
		}),
	).resolves.toBe(false)
	await site.expectEveryoneOn('commit-b')
	expect(site.heldCommit()).toBe('commit-a')
})

test('republishing a historical commit pins its new set when the serving approval covers it', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	const reviewed = await buildCapabilitySet([storage, mailCredential])
	compute.entriesByCommit.set('commit-b', reviewed.entries)
	await site.publish('commit-b')
	await advanceServingCommit({
		env: site.env,
		sourceId,
		userId: ownerId,
		commit: 'commit-b',
	})
	await site.approveLive()
	await site.expectEveryoneOn('commit-b')
	compute.entriesByCommit.set('commit-a', reviewed.entries)
	await site.publish('commit-a')
	await expect(
		advanceServingCommit({
			env: site.env,
			sourceId,
			userId: ownerId,
			commit: 'commit-a',
		}),
	).resolves.toBe(true)
	expect(
		site.sqlite
			.prepare(
				"SELECT fingerprint FROM package_capability_approvals WHERE published_commit = 'commit-a' ORDER BY approved_at DESC LIMIT 1",
			)
			.get(),
	).toMatchObject({ fingerprint: reviewed.fingerprint })
})

test('a job sync that fails on approval keeps the hold so approving again releases it', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	compute.entriesByCommit.set('commit-b', [storage, mailCredential])
	await site.publish('commit-b')
	await advanceServingCommit({
		env: site.env,
		sourceId,
		userId: ownerId,
		commit: 'commit-b',
	})
	jobs.syncPublishedPackageJobs.mockRejectedValueOnce(new Error('d1 busy'))

	await expect(site.approveLive()).rejects.toThrow('d1 busy')
	await site.expectEveryoneOn('commit-a')
	expect(site.heldCommit()).toBe('commit-b')

	await site.approveLive()
	await site.expectEveryoneOn('commit-b')
	expect(site.heldCommit()).toBeNull()
})

test('a job sync that fails after approval moved the pointer is finished by approving again', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	compute.entriesByCommit.set('commit-b', [storage, mailCredential])
	await site.publish('commit-b')
	await advanceServingCommit({
		env: site.env,
		sourceId,
		userId: ownerId,
		commit: 'commit-b',
	})
	// The check passes and the pointer moves, then the sync fails.
	jobs.syncPublishedPackageJobs
		.mockResolvedValueOnce(false)
		.mockRejectedValueOnce(new Error('jobs store busy'))
	await expect(site.approveLive()).rejects.toThrow('jobs store busy')
	await site.expectEveryoneOn('commit-b')
	expect(site.heldCommit()).toBeNull()
	projection.refreshSavedPackageProjection.mockClear()

	// Nothing is held any more. Approving again settles the definitions
	// (jobs included) of the commit that serves.
	await site.approveLive()
	expect(projection.refreshSavedPackageProjection).toHaveBeenCalledWith(
		expect.objectContaining({ packageId, sourceId, rebuildArtifacts: false }),
	)
	await site.expectEveryoneOn('commit-b')
})

test('a commit that loses the pointer to a newer publish never has job rows written for it', async () => {
	const site = await setUp({})
	const started = Promise.withResolvers<void>()
	const finish = Promise.withResolvers<boolean>()
	const advance = (commit: string) =>
		advanceServingCommit({ env: site.env, sourceId, userId: ownerId, commit })
	// commit-b is being checked when commit-c is published.
	jobs.syncPublishedPackageJobs.mockImplementationOnce(async () => {
		started.resolve()
		return await finish.promise
	})
	await site.publish('commit-b')
	const older = advance('commit-b')
	await started.promise

	await site.publish('commit-c')
	const newer = advance('commit-c')
	await new Promise<void>((resolve) => setImmediate(resolve))
	// The newer advance waits its turn on the source's queue.
	expect(jobs.syncPublishedPackageJobs).toHaveBeenCalledTimes(1)
	expect(site.servingCommit()).toBe('commit-a')
	finish.resolve(false)

	await expect(older).resolves.toBe(false)
	// commit-b did not serve: the rows were only brought to what serves,
	// so a job commit-b removed is never deleted and keeps its enabled state.
	expect(site.servingCommit()).toBe('commit-a')
	expect(jobRowCommits()).toEqual(['commit-a'])

	await expect(newer).resolves.toBe(true)
	expect(site.servingCommit()).toBe('commit-c')
	expect(jobRowCommits()).toEqual(['commit-a', 'commit-c'])
})

test('job rows are written for a commit only after it serves', async () => {
	const site = await setUp({})
	const servingAtSync: Array<[boolean, unknown]> = []
	jobs.syncPublishedPackageJobs.mockImplementation(async (input) => {
		servingAtSync.push([(input as JobSyncCall).checkOnly, site.servingCommit()])
		return false
	})
	await site.publish('commit-b')
	await advanceServingCommit({
		env: site.env,
		sourceId,
		userId: ownerId,
		commit: 'commit-b',
	})
	expect(servingAtSync).toEqual([
		[true, 'commit-a'],
		[false, 'commit-b'],
	])
})

test('a commit whose jobs the plan refuses does not serve and writes no job rows', async () => {
	const site = await setUp({})
	jobs.syncPublishedPackageJobs.mockRejectedValueOnce(
		new Error('too many scheduled jobs'),
	)
	await site.publish('commit-b')
	await expect(
		advanceServingCommit({
			env: site.env,
			sourceId,
			userId: ownerId,
			commit: 'commit-b',
		}),
	).rejects.toThrow('too many scheduled jobs')
	expect(site.servingCommit()).toBe('commit-a')
	expect(jobRowCommits()).toEqual([])
})

test('a job sync that fails after its commit serves is finished by the next advance, even one that is superseded', async () => {
	const site = await setUp({})
	const advance = (commit: string) =>
		advanceServingCommit({ env: site.env, sourceId, userId: ownerId, commit })
	await site.publish('commit-b')
	jobs.syncPublishedPackageJobs
		.mockResolvedValueOnce(false)
		.mockRejectedValueOnce(new Error('jobs store busy'))
	await expect(advance('commit-b')).rejects.toThrow('jobs store busy')
	expect(site.servingCommit()).toBe('commit-b')
	jobs.syncPublishedPackageJobs.mockClear()

	// commit-c is published before the retry: commit-b keeps serving.
	await site.publish('commit-c')
	await expect(advance('commit-b')).resolves.toBe(false)
	expect(site.servingCommit()).toBe('commit-b')
	expect(jobRowCommits()).toEqual(['commit-b'])
})

test('a first publish superseded before it serves has no job rows', async () => {
	const site = await setUp({})
	site.sqlite
		.prepare('UPDATE entity_sources SET serving_commit = NULL WHERE id = ?')
		.run(sourceId)
	await site.publish('commit-b')
	await expect(
		advanceServingCommit({
			env: site.env,
			sourceId,
			userId: ownerId,
			commit: 'commit-a',
		}),
	).resolves.toBe(false)
	expect(site.servingCommit()).toBeNull()
	// Nothing serves, so there is no build to read jobs from.
	expect(jobs.syncPublishedPackageJobs).not.toHaveBeenCalled()
})

test('an approval that lands while a wider build is being checked still releases it', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	compute.entriesByCommit.set('commit-b', [storage, mailCredential])
	await site.publish('commit-b')
	let approving = false
	compute.onCompute = async () => {
		if (approving) return
		approving = true
		await site.approveLive()
	}

	await expect(
		advanceServingCommit({
			env: site.env,
			sourceId,
			userId: ownerId,
			commit: 'commit-b',
		}),
	).resolves.toBe(true)
	await site.expectEveryoneOn('commit-b')
	expect(site.heldCommit()).toBeNull()
})

test('approval after the hold decision does not leave the approved build held', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	compute.entriesByCommit.set('commit-b', [storage, mailCredential])
	await site.publish('commit-b')
	const prepare = site.db.prepare.bind(site.db)
	let approvedBeforeHold = false
	vi.spyOn(site.db, 'prepare').mockImplementation((sql) => {
		const statement = prepare(sql)
		if (!sql.includes('SET held_commit = ?,') || approvedBeforeHold)
			return statement
		const bind = statement.bind.bind(statement)
		statement.bind = (...args) => {
			const bound = bind(...args)
			const run = bound.run.bind(bound)
			bound.run = async () => {
				expect(site.heldCommit()).toBeNull()
				await site.approveLive()
				expect(site.heldCommit()).toBeNull()
				await site.expectEveryoneOn('commit-a')
				approvedBeforeHold = true
				return run()
			}
			return bound
		}
		return statement
	})

	await expect(
		advanceServingCommit({
			env: site.env,
			sourceId,
			userId: ownerId,
			commit: 'commit-b',
		}),
	).resolves.toBe(true)
	expect(approvedBeforeHold).toBe(true)
	await site.expectEveryoneOn('commit-b')
	expect(site.heldCommit()).toBeNull()
	expect(ownerNotice.notifyOwnersOfHeldPublish).not.toHaveBeenCalled()
})

test('approval releases a hold written after the review read the source', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	compute.entriesByCommit.set('commit-b', [storage, mailCredential])
	await site.publish('commit-b')
	compute.onCompute = async () => {
		compute.onCompute = undefined
		await expect(
			advanceServingCommit({
				env: site.env,
				sourceId,
				userId: ownerId,
				commit: 'commit-b',
			}),
		).resolves.toBe(false)
		expect(site.heldCommit()).toBe('commit-b')
	}

	await runWithRequestContext(
		new Request('https://kody.test/'),
		site.approveLive,
	)
	await site.expectEveryoneOn('commit-b')
	expect(site.heldCommit()).toBeNull()
})

test('turning internet-visible off releases a held republish', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	compute.entriesByCommit.set('commit-b', [storage, mailCredential])
	await site.publish('commit-b')
	await advanceServingCommit({
		env: site.env,
		sourceId,
		userId: ownerId,
		commit: 'commit-b',
	})
	expect(site.servingCommit()).toBe('commit-a')

	site.sqlite
		.prepare('UPDATE saved_packages SET is_internet_visible = 0 WHERE id = ?')
		.run(packageId)
	await expect(
		releaseHeldServingCommit({ env: site.env, sourceId, userId: ownerId }),
	).resolves.toBe(true)
	expect(site.servingCommit()).toBe('commit-b')
	expect(site.heldCommit()).toBeNull()
	expect(projection.refreshSavedPackageProjection).toHaveBeenCalledTimes(2)
})

test('an app that is not internet-visible serves a wider republish right away', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	site.sqlite
		.prepare('UPDATE saved_packages SET is_internet_visible = 0 WHERE id = ?')
		.run(packageId)
	compute.entriesByCommit.set('commit-b', [storage, mailCredential])
	await site.publish('commit-b')
	await expect(
		advanceServingCommit({
			env: site.env,
			sourceId,
			userId: ownerId,
			commit: 'commit-b',
		}),
	).resolves.toBe(true)
	expect(site.servingCommit()).toBe('commit-b')
	expect(site.heldCommit()).toBeNull()
})

test('members never run a different commit from the public across republishes', async () => {
	const site = await setUp({ approvedEntries: [storage, mailCredential] })
	const republish = async (commit: string, entries: Array<unknown>) => {
		compute.entriesByCommit.set(commit, entries)
		await site.publish(commit)
		// Building: nobody moves yet.
		await site.expectEveryoneOn(String(site.servingCommit()))
		await advanceServingCommit({
			env: site.env,
			sourceId,
			userId: ownerId,
			commit,
		})
	}
	await republish('commit-b', [storage])
	await site.expectEveryoneOn('commit-b')
	await republish('commit-c', [storage, mailCredential])
	await site.expectEveryoneOn('commit-b')
	// A newer narrower publish replaces the hold and goes live for everyone.
	await republish('commit-d', [storage])
	await site.expectEveryoneOn('commit-d')
	expect(site.heldCommit()).toBeNull()
	await republish('commit-e', [storage, mailCredential])
	await site.expectEveryoneOn('commit-d')
	await site.approveLive()
	await site.expectEveryoneOn('commit-e')
})

test('a failed capability check holds everyone on the approved version', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	await site.publish('commit-b')

	await advanceServingCommit({
		env: site.env,
		sourceId,
		userId: ownerId,
		commit: 'commit-b',
	})
	await site.expectEveryoneOn('commit-a')
	expect(site.heldCommit()).toBe('commit-b')
})

test('a superseded commit neither serves nor gets an approval', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	compute.entriesByCommit.set('commit-b', [storage])
	await site.publish('commit-b')
	await site.publish('commit-c')

	await expect(
		advanceServingCommit({
			env: site.env,
			sourceId,
			userId: ownerId,
			commit: 'commit-b',
		}),
	).resolves.toBe(false)
	expect(site.servingCommit()).toBe('commit-a')
	expect(site.approvalCommits()).toEqual(['commit-a'])
	// commit-c is still building, so visitors keep commit-a.
	await expect(site.publicCommit()).resolves.toBe('commit-a')
})

test('an app approved for the first time keeps today’s behavior', async () => {
	const site = await setUp({})
	compute.entriesByCommit.set('commit-b', [storage])
	await site.publish('commit-b')

	await advanceServingCommit({
		env: site.env,
		sourceId,
		userId: ownerId,
		commit: 'commit-b',
	})
	expect(site.servingCommit()).toBe('commit-b')
	expect(site.approvalCommits()).toEqual([])
	await expect(site.publicCommit()).resolves.toBe(null)

	// The owner's first approval pins the serving commit.
	site.sqlite
		.prepare(
			`INSERT INTO package_capability_approvals (
				id, package_id, owner_user_id, published_commit, fingerprint,
				capability_set_json, dependency_snapshot_json,
				approved_by_user_id, approved_at, created_at
			) VALUES ('approval-b', ?, ?, 'commit-b', 'first', '[]', '{}',
				'person-owner', ?, ?)`,
		)
		.run(packageId, ownerId, now, now)
	await expect(site.publicCommit()).resolves.toBe('commit-b')
})

test('an approval for a commit superseded before it served never reaches visitors', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	compute.entriesByCommit.set('commit-b', [storage])
	compute.entriesByCommit.set('commit-c', [storage, mailCredential])
	const approve = (commit: string, approvedAt: string) =>
		insertPackageCapabilityApproval(site.db, {
			id: `approval-${commit}`,
			package_id: packageId,
			owner_user_id: ownerId,
			published_commit: commit,
			fingerprint: `fingerprint-${commit}`,
			capability_set_json: '[]',
			dependency_snapshot_json: '{}',
			approved_by_user_id: 'person-owner',
			approved_at: approvedAt,
		})

	// The owner approves commit-b while it builds, then commit-c (wider and
	// unapproved) supersedes it before commit-b serves.
	await site.publish('commit-b')
	await approve('commit-b', '2026-11-14T00:05:00.000Z')
	await site.publish('commit-c')
	await expect(
		advanceServingCommit({
			env: site.env,
			sourceId,
			userId: ownerId,
			commit: 'commit-b',
		}),
	).resolves.toBe(false)
	await advanceServingCommit({
		env: site.env,
		sourceId,
		userId: ownerId,
		commit: 'commit-c',
	})
	// Everyone stays on commit-a, the last approved commit that served.
	await site.expectEveryoneOn('commit-a')
	expect(site.heldCommit()).toBe('commit-c')

	// Approving commit-c releases it and marks it served.
	const approvedC = await site.approveLive()
	await site.expectEveryoneOn('commit-c')
	const servedAt = (id: string) =>
		site.sqlite
			.prepare(
				'SELECT served_at FROM package_capability_approvals WHERE id = ?',
			)
			.get(id)?.['served_at']
	expect(servedAt('approval-commit-b')).toBeNull()
	expect(servedAt(approvedC.approval.id)).toEqual(expect.any(String))
})

test('an approval recorded while its commit builds is marked served when it serves', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	compute.entriesByCommit.set('commit-b', [storage, mailCredential])
	await site.publish('commit-b')
	const reviewed = await buildCapabilitySet([storage, mailCredential])
	await insertPackageCapabilityApproval(site.db, {
		id: 'approval-b',
		package_id: packageId,
		owner_user_id: ownerId,
		published_commit: 'commit-b',
		fingerprint: reviewed.fingerprint,
		capability_set_json: JSON.stringify(reviewed.entries),
		dependency_snapshot_json: '{}',
		approved_by_user_id: 'person-owner',
		approved_at: '2026-11-14T00:05:00.000Z',
	})
	// Still building: visitors stay on commit-a.
	await expect(site.publicCommit()).resolves.toBe('commit-a')
	await advanceServingCommit({
		env: site.env,
		sourceId,
		userId: ownerId,
		commit: 'commit-b',
	})
	await expect(site.publicCommit()).resolves.toBe('commit-b')

	// A later wider republish that serves unapproved falls back to commit-b,
	// the commit that served most recently.
	compute.entriesByCommit.set('commit-c', [
		storage,
		{
			...mailCredential,
			hosts: [...mailCredential.hosts, 'another.example.com'],
		},
	])
	await site.publish('commit-c')
	await advanceServingCommit({
		env: site.env,
		sourceId,
		userId: ownerId,
		commit: 'commit-c',
	})
	await site.expectEveryoneOn('commit-b')
})

test('approving a first build before it serves does not mark it served', async () => {
	const site = await setUp({})
	site.sqlite
		.prepare('UPDATE entity_sources SET serving_commit = NULL WHERE id = ?')
		.run(sourceId)
	await insertPackageCapabilityApproval(site.db, {
		id: 'approval-first',
		package_id: packageId,
		owner_user_id: ownerId,
		published_commit: 'commit-a',
		fingerprint: 'first',
		capability_set_json: '[]',
		dependency_snapshot_json: '{}',
		approved_by_user_id: 'person-owner',
		approved_at: now,
	})
	expect(
		site.sqlite
			.prepare(
				"SELECT served_at FROM package_capability_approvals WHERE id = 'approval-first'",
			)
			.get()?.['served_at'],
	).toBeNull()
})

test('a commit that serves again counts as the most recently served', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	compute.entriesByCommit.set('commit-a', [storage])
	compute.entriesByCommit.set('commit-b', [storage])
	compute.entriesByCommit.set('commit-c', [storage, mailCredential])
	const serve = async (commit: string) => {
		await site.publish(commit)
		await advanceServingCommit({
			env: site.env,
			sourceId,
			userId: ownerId,
			commit,
		})
		expect(site.servingCommit()).toBe(commit)
	}
	await serve('commit-b')
	await new Promise((resolve) => setTimeout(resolve, 5))
	await serve('commit-a')
	await site.publish('commit-c')
	await advanceServingCommit({
		env: site.env,
		sourceId,
		userId: ownerId,
		commit: 'commit-c',
	})
	await site.expectEveryoneOn('commit-a')
})

test('the owner is told everyone is held only while a wider republish waits', async () => {
	const held = (env: Env) =>
		loadHeldForApproval({ env, packageId, ownerUserId: ownerId })

	const firstTime = await setUp({})
	await expect(held(firstTime.env)).resolves.toBe(null)

	const same = await setUp({ approvedEntries: [storage] })
	compute.entriesByCommit.set('commit-b', [storage])
	await same.publish('commit-b')
	await advanceServingCommit({
		env: same.env,
		sourceId,
		userId: ownerId,
		commit: 'commit-b',
	})
	await expect(held(same.env)).resolves.toBe(null)

	const wider = await setUp({ approvedEntries: [storage] })
	compute.entriesByCommit.set('commit-b', [storage, mailCredential])
	await wider.publish('commit-b')
	// Still building: nothing is held yet.
	await expect(held(wider.env)).resolves.toBe(null)
	await advanceServingCommit({
		env: wider.env,
		sourceId,
		userId: ownerId,
		commit: 'commit-b',
	})
	await expect(held(wider.env)).resolves.toEqual({
		servingCommit: 'commit-a',
		heldCommit: 'commit-b',
	})

	wider.sqlite
		.prepare('UPDATE saved_packages SET is_internet_visible = 0 WHERE id = ?')
		.run(packageId)
	await expect(held(wider.env)).resolves.toBe(null)
	wider.sqlite
		.prepare('UPDATE saved_packages SET is_internet_visible = 1 WHERE id = ?')
		.run(packageId)

	// A newer publish that is still building replaces the notice.
	await wider.publish('commit-c')
	await expect(held(wider.env)).resolves.toBe(null)
	await wider.publish('commit-b')

	await wider.approveLive()
	await expect(held(wider.env)).resolves.toBe(null)
})

test('the owners are told once when a commit is held, whoever caused the publish', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	const advance = (commit: string) =>
		advanceServingCommit({
			env: site.env,
			sourceId,
			userId: ownerId,
			commit,
			// An automatic republish or a teammate, not the package owner.
			actor: { userId: personIdFromStored('person-someone-else') },
		})

	// A republish that serves right away notifies nobody.
	compute.entriesByCommit.set('commit-b', [storage])
	await site.publish('commit-b')
	await advance('commit-b')
	expect(ownerNotice.notifyOwnersOfHeldPublish).not.toHaveBeenCalled()

	compute.entriesByCommit.set('commit-c', [storage, mailCredential])
	await site.publish('commit-c')
	await advance('commit-c')
	expect(ownerNotice.notifyOwnersOfHeldPublish).toHaveBeenCalledTimes(1)
	expect(ownerNotice.notifyOwnersOfHeldPublish).toHaveBeenCalledWith({
		env: site.env,
		ownerUserId: ownerId,
		packageId,
	})

	// Rebuilding the same held commit does not send a second notice.
	await advance('commit-c')
	expect(ownerNotice.notifyOwnersOfHeldPublish).toHaveBeenCalledTimes(1)

	// A newer commit that is held too is a new thing to approve.
	compute.entriesByCommit.set('commit-d', [storage, mailCredential])
	await site.publish('commit-d')
	await advance('commit-d')
	expect(ownerNotice.notifyOwnersOfHeldPublish).toHaveBeenCalledTimes(2)
})

test('the held list names the serving and held commits until approval clears it', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	const packages = [
		{
			id: packageId,
			name: '@owner/site',
			kodyId: 'site',
			sourceId,
			hasApp: true,
			isInternetVisible: true,
		},
	]
	await expect(listHeldForApprovalPackages(site.db, packages)).resolves.toEqual(
		[],
	)

	compute.entriesByCommit.set('commit-b', [storage, mailCredential])
	await site.publish('commit-b')
	await advanceServingCommit({
		env: site.env,
		sourceId,
		userId: ownerId,
		commit: 'commit-b',
	})
	await expect(listHeldForApprovalPackages(site.db, packages)).resolves.toEqual(
		[
			{
				packageId,
				name: '@owner/site',
				kodyId: 'site',
				servingCommit: 'commit-a',
				heldCommit: 'commit-b',
			},
		],
	)
	// Only internet-visible apps hold a commit.
	await expect(
		listHeldForApprovalPackages(
			site.db,
			packages.map((pkg) => ({ ...pkg, isInternetVisible: false })),
		),
	).resolves.toEqual([])

	await site.approveLive()
	await expect(listHeldForApprovalPackages(site.db, packages)).resolves.toEqual(
		[],
	)
	await site.expectEveryoneOn('commit-b')
})

test('a source is held only while its held commit is the latest publish and not serving', () => {
	expect(
		heldForApprovalFromSource({
			published_commit: 'b',
			serving_commit: 'a',
			held_commit: 'b',
		}),
	).toEqual({ servingCommit: 'a', heldCommit: 'b' })
	// A live publish reports no held commit.
	expect(
		heldForApprovalFromSource({
			published_commit: 'b',
			serving_commit: 'b',
			held_commit: null,
		}),
	).toBeNull()
	// A newer publish replaced the held commit.
	expect(
		heldForApprovalFromSource({
			published_commit: 'c',
			serving_commit: 'a',
			held_commit: 'b',
		}),
	).toBeNull()
	// Nothing served before, so there is nothing to stay on.
	expect(
		heldForApprovalFromSource({
			published_commit: 'b',
			serving_commit: null,
			held_commit: 'b',
		}),
	).toBeNull()
	expect(heldForApprovalFromSource(null)).toBeNull()
})

function createMemoryJobSyncStorage() {
	const store = new Map<string, unknown>()
	const alarms: Array<number> = []
	const storage: PackageServingJobSyncStorage = {
		get: async <T>(key: string) => store.get(key) as T | undefined,
		put: async (key: string, value: unknown) => {
			store.set(key, value)
		},
		delete: async (key: string) => store.delete(key),
		setAlarm: async (scheduledTime: number) => {
			alarms.push(scheduledTime)
		},
	}
	return { store, alarms, storage }
}

test('post-approval job sync failure schedules durable alarm recovery without re-approving', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	const {
		store,
		alarms,
		storage: jobSyncStorage,
	} = createMemoryJobSyncStorage()
	let nowMs = 1_700_000_000_000
	const queue = new PackageServingUpdateQueue(jobSyncStorage, () => nowMs)
	const env = {
		...site.env,
		REPO_SESSION: {
			idFromName: (name: string) => name,
			get: () => ({
				updatePackageServing: (update: PackageServingUpdate) =>
					queue.run(env, update),
			}),
		},
	} as unknown as Env

	compute.entriesByCommit.set('commit-b', [storage, mailCredential])
	await site.publish('commit-b')
	await advanceServingCommit({
		env,
		sourceId,
		userId: ownerId,
		commit: 'commit-b',
	})

	// Approval moves the serving pointer and clears the hold, then job sync fails.
	jobs.syncPublishedPackageJobs
		.mockResolvedValueOnce(false)
		.mockRejectedValueOnce(new Error('jobs store busy'))
	const expectedFingerprint = (
		await buildCapabilitySet([storage, mailCredential])
	).fingerprint
	await expect(
		runWithRequestContext(new Request('https://kody.codes/approve'), () =>
			runWithDeferredWork(undefined, () =>
				approvePackageCapabilitySet({
					env,
					ownerUserId: ownerId,
					actorUserId: 'person-owner',
					savedPackage: site.savedPackage,
					requestUrl: 'https://kody.codes/approve',
					expectedFingerprint,
					recordPin: true,
				}),
			),
		),
	).rejects.toThrow('jobs store busy')
	expect(site.servingCommit()).toBe('commit-b')
	expect(site.heldCommit()).toBeNull()
	expect(store.get(pendingServingJobSyncStorageKey)).toMatchObject({
		sourceId,
		userId: ownerId,
		commit: 'commit-b',
		attempts: 0,
	})
	expect(alarms).toEqual([nowMs + servingJobSyncRetryDelaysMs[0]])

	// The Durable Object alarm finishes job sync and settles projection with no
	// re-approve click.
	projection.refreshSavedPackageProjection.mockClear()
	jobs.syncPublishedPackageJobs.mockClear()
	await expect(queue.retryPendingJobSync(env)).resolves.toBe(true)
	expect(jobs.syncPublishedPackageJobs).toHaveBeenCalledWith(
		expect.objectContaining({
			packageId,
			sourceId,
			commit: 'commit-b',
			checkOnly: false,
		}),
	)
	expect(projection.refreshSavedPackageProjection).toHaveBeenCalledWith(
		expect.objectContaining({
			packageId,
			sourceId,
			rebuildArtifacts: false,
		}),
	)
	expect(store.has(pendingServingJobSyncStorageKey)).toBe(false)
	await expect(queue.retryPendingJobSync(env)).resolves.toBe(false)
})

test('durable job sync recovery backs off on repeated failure and clears when superseded', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	const {
		store,
		alarms,
		storage: jobSyncStorage,
	} = createMemoryJobSyncStorage()
	let nowMs = 1_700_000_000_000
	const queue = new PackageServingUpdateQueue(jobSyncStorage, () => nowMs)
	const env = {
		...site.env,
		REPO_SESSION: {
			idFromName: (name: string) => name,
			get: () => ({
				updatePackageServing: (update: PackageServingUpdate) =>
					queue.run(env, update),
			}),
		},
	} as unknown as Env

	compute.entriesByCommit.set('commit-b', [storage])
	await site.publish('commit-b')
	jobs.syncPublishedPackageJobs
		.mockResolvedValueOnce(false)
		.mockRejectedValueOnce(new Error('transient outage 1'))
	await expect(
		advanceServingCommit({
			env,
			sourceId,
			userId: ownerId,
			commit: 'commit-b',
		}),
	).rejects.toThrow('transient outage 1')
	expect(alarms).toEqual([nowMs + servingJobSyncRetryDelaysMs[0]])

	// First alarm retry still fails → backs off to attempt 1 delay.
	nowMs += servingJobSyncRetryDelaysMs[0]
	jobs.syncPublishedPackageJobs.mockRejectedValueOnce(
		new Error('transient outage 2'),
	)
	await expect(queue.retryPendingJobSync(env)).resolves.toBe(false)
	expect(store.get(pendingServingJobSyncStorageKey)).toMatchObject({
		attempts: 1,
		scheduledAt: nowMs + servingJobSyncRetryDelaysMs[1],
	})
	expect(alarms).toEqual([
		1_700_000_000_000 + servingJobSyncRetryDelaysMs[0],
		nowMs + servingJobSyncRetryDelaysMs[1],
	])

	// A newer publish succeeds → clears the pending recovery record.
	compute.entriesByCommit.set('commit-c', [storage])
	await site.publish('commit-c')
	await advanceServingCommit({
		env,
		sourceId,
		userId: ownerId,
		commit: 'commit-c',
	})
	expect(store.has(pendingServingJobSyncStorageKey)).toBe(false)
	await expect(queue.retryPendingJobSync(env)).resolves.toBe(false)
})

test('serving advance refreshes a stale approval pin when the fingerprint matches', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	const approved = await buildCapabilitySet([storage])
	const earlier = '2026-04-01T00:00:00.000Z'
	// Pre-existing legacy pin for commit-b has the matching fingerprint but an
	// empty '{}' dependency snapshot.
	await insertPackageCapabilityApproval(site.db, {
		id: 'approval-b-legacy',
		package_id: packageId,
		owner_user_id: ownerId,
		published_commit: 'commit-b',
		fingerprint: approved.fingerprint,
		capability_set_json: JSON.stringify(approved.entries),
		dependency_snapshot_json: '{}',
		approved_by_user_id: 'person-owner',
		approved_at: earlier,
	})
	compute.entriesByCommit.set('commit-b', [storage])
	await site.publish('commit-b')
	await expect(
		advanceServingCommit({
			env: site.env,
			sourceId,
			userId: ownerId,
			commit: 'commit-b',
		}),
	).resolves.toBe(true)

	const latest = site.sqlite
		.prepare(
			`SELECT dependency_snapshot_json, approved_by_user_id, served_at
			FROM package_capability_approvals
			WHERE package_id = ? AND published_commit = 'commit-b'
			ORDER BY approved_at DESC LIMIT 1`,
		)
		.get(packageId)
	expect(latest?.['dependency_snapshot_json']).not.toBe('{}')
	expect(latest?.['approved_by_user_id']).toBe('person-owner')
	expect(latest?.['served_at']).toBeTruthy()
})

test('refreshStaleCapabilityApprovalPin repairs empty and drifted pins without re-approval and leaves wider changes untouched', async () => {
	const site = await setUp({ approvedEntries: [storage] })
	compute.entriesByCommit.set('commit-a', [storage])

	// 1. Legacy empty '{}' snapshot on the serving commit is backfilled in place.
	const first = await refreshStaleCapabilityApprovalPin({
		env: site.env,
		ownerUserId: ownerId,
		packageId,
		sourceId,
		publishedCommit: 'commit-a',
		requestUrl: 'https://kody.codes/approve',
	})
	expect(first.refreshed).toBe(true)
	expect(first.approval?.dependencySnapshotJson).not.toBe('{}')
	expect(first.approval?.approvedByUserId).toBe('person-owner')

	// 2. Running again when fresh is an idempotent no-op.
	const second = await refreshStaleCapabilityApprovalPin({
		env: site.env,
		ownerUserId: ownerId,
		packageId,
		sourceId,
		publishedCommit: 'commit-a',
		requestUrl: 'https://kody.codes/approve',
	})
	expect(second.refreshed).toBe(false)

	// 3. A drifted capability_set_json with the same fingerprint inserts a fresh pin.
	site.sqlite
		.prepare(
			`UPDATE package_capability_approvals
			SET capability_set_json = '[]'
			WHERE package_id = ? AND published_commit = 'commit-a'`,
		)
		.run(packageId)
	const third = await refreshStaleCapabilityApprovalPin({
		env: site.env,
		ownerUserId: ownerId,
		packageId,
		sourceId,
		publishedCommit: 'commit-a',
		requestUrl: 'https://kody.codes/approve',
	})
	expect(third.refreshed).toBe(true)
	expect(third.approval?.capabilitySetJson).toBe(
		JSON.stringify((await buildCapabilitySet([storage])).entries),
	)

	// 4. A wider capability fingerprint is never auto-approved.
	compute.entriesByCommit.set('commit-a', [storage, mailCredential])
	const wider = await refreshStaleCapabilityApprovalPin({
		env: site.env,
		ownerUserId: ownerId,
		packageId,
		sourceId,
		publishedCommit: 'commit-a',
		requestUrl: 'https://kody.codes/approve',
	})
	expect(wider.refreshed).toBe(false)

	// 5. A commit with no existing approval row is left to serving-advance carry-forward.
	compute.entriesByCommit.set('commit-b', [storage])
	const unapproved = await refreshStaleCapabilityApprovalPin({
		env: site.env,
		ownerUserId: ownerId,
		packageId,
		sourceId,
		publishedCommit: 'commit-b',
		requestUrl: 'https://kody.codes/approve',
	})
	expect(unapproved.refreshed).toBe(false)
})
