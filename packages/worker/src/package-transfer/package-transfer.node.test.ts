import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import { getWebhookEnablementPresence } from '#worker/enablements/repo.ts'
import {
	insertSavedPackage,
	resolveSavedPackageRef,
	getSavedPackageWithCommunityProvenanceById,
} from '#worker/package-registry/repo.ts'
import { resolvePackageForkSource } from '#worker/community/package-fork-source.ts'
import { getCommunityListingById } from '#worker/community/repo.ts'
import {
	readPackageOwnerRedirect,
	restorePackageOwnerRedirect,
	resolveCommunityPackageUrl,
} from '#worker/community/package-url.ts'
import { narrowOrgTransferSnapshotToPackages } from '#worker/package-transfer/narrow.ts'
import {
	type PackageOwnerRedirectRow,
	type PackageTransferDetails,
	reviewPackageTransfer,
} from '#worker/package-transfer/review.ts'
import {
	buildPackageTransferStatements,
	packageTransferDryRunBudgetMs,
	packageTransferScope,
	packageTransferSourceScanBudget,
	runPackageTransfer,
	scanPackageTransferSourceReferences,
	withSubscriberEdges,
} from '#worker/package-transfer/run.ts'
import { loadPackageTransferSnapshot } from '#worker/package-transfer/snapshot.ts'
import { reviewSubscriptionRepoints } from './subscription-repoints.ts'
import { planOrgTransfer } from '#worker/org-transfer/plan.ts'
import { scanPackagesCredentialUse } from './credential-use.ts'
import type { DatabaseSync } from 'node:sqlite'
import {
	type OrgTransferScope,
	runOrgResourceTransfer,
} from '#worker/org-transfer/apply.ts'
import { runOrgTransferPostCommit } from '#worker/org-transfer/post-commit.ts'

import {
	createEffects,
	dst,
	dumpOwnedRows,
	insertEnablement,
	now,
	packageJob,
	pkgA,
	pkgB,
	pkgC,
	seed,
	src,
} from '#worker/test-support/org-transfer.ts'

const jobsMock = vi.hoisted(() => ({ jobs: [] as Array<unknown> }))

test('a slow package transfer plan returns a budget refusal before the execute deadline', async () => {
	let finishLookup!: (value: {
		id: string
		slug: string
		suspended_at: null
	}) => void
	const first = vi.fn(
		() =>
			new Promise((resolve) => {
				finishLookup = resolve
			}),
	)
	const prepare = vi.fn(() => ({ bind: () => ({ first }) }))
	vi.useFakeTimers()
	try {
		const plan = runPackageTransfer({
			env: { APP_DB: { prepare } } as unknown as Env,
			baseUrl: 'https://kody.test',
			actor: { userId: 'person-brad', username: null },
			fromOrgId: src,
			toOrgId: dst,
			packageIds: [pkgA],
			mode: 'dry-run',
		})
		await Promise.all([
			expect(plan).rejects.toThrow(
				`Transfer refused: the dry run did not complete within the ${packageTransferDryRunBudgetMs / 1000}s planning budget. No fingerprint was issued. Phase timings: [{"phase":"graph","elapsed_ms":${packageTransferDryRunBudgetMs},"completed":false}]`,
			),
			vi.advanceTimersByTimeAsync(packageTransferDryRunBudgetMs),
		])
		finishLookup({ id: src, slug: 'bradhave', suspended_at: null })
		await vi.advanceTimersByTimeAsync(0)
		expect(prepare).toHaveBeenCalledTimes(1)
	} finally {
		vi.useRealTimers()
	}
})
const servingEmits = new Map<string, Record<string, { description: string }>>()
const servingSubscriptions = new Map<
	string,
	Record<string, { handler: string }>
>()

const memoryVectorMock = vi.hoisted(() => ({
	deleteMemoryVector: vi.fn(async () => {}),
	upsertMemoryVector: vi.fn(async () => {}),
}))

vi.mock('#mcp/memory/memory-vectorize.ts', () => ({
	memoryVectorId: (memoryId: string) => `memory_${memoryId}`,
	deleteMemoryVector: memoryVectorMock.deleteMemoryVector,
	upsertMemoryVector: memoryVectorMock.upsertMemoryVector,
}))

vi.mock('#worker/package-registry/source.ts', async (importOriginal) => ({
	...(await importOriginal<
		typeof import('#worker/package-registry/source.ts')
	>()),
	loadServingPackageManifestBySourceId: async ({
		sourceId,
	}: {
		sourceId: string
	}) => ({
		source: { published_commit: 'commit-1' },
		manifest: {
			kody: {
				emits: servingEmits.get(sourceId),
				subscriptions: servingSubscriptions.get(sourceId),
			},
		},
	}),
}))

vi.mock('#worker/jobs/jobs-data.ts', () => ({
	jobsData: () => ({
		listJobsForUser: async () => jobsMock.jobs,
	}),
}))

const hubMock = vi.hoisted(() => ({
	serverIds: {} as Record<string, Array<string>>,
}))

vi.mock('#worker/mcp-client/hub-transfer.ts', () => ({
	mcpClientHubTransferStub: ({ userId }: { userId: string }) => ({
		listServerIdsForTransfer: async () => hubMock.serverIds[userId] ?? [],
	}),
}))

beforeEach(() => {
	servingEmits.clear()
	servingSubscriptions.clear()
	jobsMock.jobs = []
	hubMock.serverIds = { [src]: ['server-1'] }
	memoryVectorMock.deleteMemoryVector.mockClear()
	memoryVectorMock.upsertMemoryVector.mockClear()
})

function packageScope(input: {
	db: D1Database
	packageIds: Array<string>
	emittedTopics?: Map<string, Array<string>>
	freezes?: Array<string>
}): OrgTransferScope {
	const packageIds = new Set(input.packageIds)
	return {
		loadSnapshot: ({ from, to }) =>
			loadPackageTransferSnapshot({
				env: { APP_DB: input.db } as Env,
				from,
				to,
				packageIds,
			}),
		narrow: (snapshot) =>
			narrowOrgTransferSnapshotToPackages(snapshot, packageIds),
		async review({ plan, snapshot }) {
			const { results } = await input.db
				.prepare(
					`SELECT old_owner_id, old_slug, package_id FROM package_owner_redirects
					 WHERE old_owner_id IN (?, ?)`,
				)
				.bind(plan.from.id, plan.to.id)
				.all<PackageOwnerRedirectRow>()
			return reviewPackageTransfer({
				snapshot: await withSubscriberEdges({
					db: input.db,
					snapshot,
					packageIds,
					topics: [...(input.emittedTopics ?? new Map()).values()].flat(),
				}),
				plan,
				packageIds,
				emittedTopics: input.emittedTopics ?? new Map(),
				firstParty: { from: false, to: false },
				credentialMappings: [],
				ownerRedirects: results ?? [],
				followCounts: new Map(),
				baseUrl: 'https://kody.test',
			})
		},
		cleanupOrphans: true,
		keepInternetVisibility: false,
		statements: ({
			db,
			plan,
			details,
			backupKey,
			actorUserId,
			fingerprint,
			now,
		}) =>
			buildPackageTransferStatements({
				db,
				transferId: `transfer-${plan.from.id}`,
				fromOrgId: plan.from.id,
				toOrgId: plan.to.id,
				actorUserId,
				fingerprint,
				backupKey,
				details: details as PackageTransferDetails,
				now,
			}),
		auditActions: {
			out: 'org.packages_transferred_out',
			in: 'org.packages_transferred_in',
		},
		freezeStorage: {
			freeze: async ({ storageId }) => {
				input.freezes?.push(`freeze:${storageId}`)
			},
			unfreeze: async ({ storageId }) => {
				input.freezes?.push(`unfreeze:${storageId}`)
			},
		},
	}
}

async function transferPackages(input: {
	db: D1Database
	from: OwnerId
	to: OwnerId
	packageIds: Array<string>
	mode: 'dry-run' | 'apply'
	emittedTopics?: Map<string, Array<string>>
	freezes?: Array<string>
}) {
	return await runOrgResourceTransfer({
		db: input.db,
		effects: createEffects({ db: input.db, calls: [], backups: [] }),
		actorUserId: 'person-admin',
		fromOrgId: input.from,
		toOrgId: input.to,
		mode: input.mode,
		skipOrphans: false,
		scope: packageScope(input),
	})
}

test('package transfer dry-run moves only the selected package and no credentials', async () => {
	const { sqlite, db } = await seed()
	jobsMock.jobs = [
		packageJob(pkgA, 'nightly', 'src-alpha'),
		packageJob(pkgB, 'hourly', 'src-beta'),
	]
	const before = dumpOwnedRows(sqlite)
	const result = await transferPackages({
		db,
		from: src,
		to: dst,
		packageIds: [pkgA],
		mode: 'dry-run',
	})
	expect(dumpOwnedRows(sqlite)).toEqual(before)
	expect(result.outcome).toBe('planned')
	expect(result.refusals).toEqual([])
	expect(result.summary.packages).toEqual([
		{ id: pkgA, from_name: '@bradhave/alpha', to_name: '@haveman/alpha' },
	])
	expect(result.summary.jobs.map((job) => job.name)).toEqual(['nightly'])
	expect(result.summary.secrets).toEqual([])
	expect(result.summary.integrations).toEqual([])
	expect(result.summary.oauth_apps).toEqual([])
	expect(result.summary.mcp_servers).toEqual([])
	expect(result.summary.repos).toEqual([])
	const scope = result.summary.scope as PackageTransferDetails
	expect(scope.redirects_added).toEqual([
		{ old_owner_id: src, old_slug: 'alpha', package_id: pkgA },
	])
	expect(scope.package_secrets.map((entry) => entry.name)).toEqual([
		'PKG_TOKEN',
	])
	expect(result.summary.warnings.map((finding) => finding.code)).toContain(
		'package_secret_not_moved',
	)
})

test('package transfer apply keeps the id, forwards the old name, and leaves secrets', async () => {
	const { sqlite, db } = await seed()
	jobsMock.jobs = [packageJob(pkgA, 'nightly', 'src-alpha')]
	const freezes: Array<string> = []
	const result = await transferPackages({
		db,
		from: src,
		to: dst,
		packageIds: [pkgA],
		mode: 'apply',
		freezes,
	})
	expect(result.outcome).toBe('applied')
	const packages = sqlite
		.prepare('SELECT id, user_id, name FROM saved_packages ORDER BY id')
		.all()
	expect(packages).toEqual([
		{ id: pkgA, user_id: dst, name: '@haveman/alpha' },
		{ id: pkgB, user_id: src, name: '@bradhave/beta' },
		{ id: pkgC, user_id: src, name: '@bradhave/gamma' },
	])
	expect(
		sqlite.prepare('SELECT user_id FROM secret_buckets ORDER BY id').all(),
	).toEqual([{ user_id: src }, { user_id: src }])
	expect(
		sqlite
			.prepare('SELECT user_id FROM webhook_endpoints WHERE id = ?')
			.get('hook-1'),
	).toEqual({ user_id: dst })
	expect(freezes).toContain(`freeze:package:${pkgA}`)
	expect(
		sqlite
			.prepare(
				'SELECT old_owner_id, old_slug, package_id FROM package_owner_redirects',
			)
			.all(),
	).toEqual([{ old_owner_id: src, old_slug: 'alpha', package_id: pkgA }])
	expect(
		sqlite
			.prepare(
				'SELECT from_org_id, to_org_id, package_ids_json FROM package_transfers',
			)
			.all(),
	).toEqual([
		{
			from_org_id: src,
			to_org_id: dst,
			package_ids_json: JSON.stringify([pkgA]),
		},
	])

	const followed = await resolveSavedPackageRef(db, {
		userId: src,
		ref: 'alpha',
		match: 'slug',
		followRedirects: true,
	})
	expect(followed).toMatchObject({ id: pkgA, userId: dst })
	expect(
		await resolveSavedPackageRef(db, {
			userId: src,
			ref: 'alpha',
			match: 'slug',
		}),
	).toBeNull()

	// A new package named alpha in the old org takes the name back.
	const ended = await readPackageOwnerRedirect({
		db,
		userId: src,
		slug: 'alpha',
	})
	expect(ended).toMatchObject({ old_owner_id: src, package_id: pkgA })
	await insertSavedPackage(db, {
		id: 'pkg-alpha-claimer',
		user_id: src,
		name: '@src/alpha',
		description: 'claimer',
		tags_json: '[]',
		search_text: null,
		source_id: 'source-alpha-claimer',
		has_app: 0,
		has_skills: 0,
		hidden: 0,
		is_private: 1,
	})
	expect(
		sqlite.prepare('SELECT COUNT(*) AS n FROM package_owner_redirects').get(),
	).toEqual({ n: 0 })

	// While the claimer is live, a rolled-back save cannot revive the redirect.
	await restorePackageOwnerRedirect(db, ended!)
	expect(
		await readPackageOwnerRedirect({ db, userId: src, slug: 'alpha' }),
	).toBeNull()

	// A claiming save that rolls back puts the redirect back.
	sqlite
		.prepare(`DELETE FROM saved_packages WHERE id = 'pkg-alpha-claimer'`)
		.run()
	await restorePackageOwnerRedirect(db, ended!)
	expect(
		await readPackageOwnerRedirect({ db, userId: src, slug: 'alpha' }),
	).toEqual(ended)
})

test('moving a listed package preserves fork lineage and resolves the former name for forks', async () => {
	const { db, sqlite } = await seed()
	sqlite
		.prepare('UPDATE saved_packages SET is_private = 0 WHERE id = ?')
		.run(pkgA)
	sqlite
		.prepare(
			`INSERT INTO community_listings (id, owner_user_id, package_id, source_id, kody_id, name, description, license, pinned_commit, created_at, updated_at, published_at)
		 VALUES ('listing-alpha', ?, ?, 'src-alpha', 'alpha', '@bradhave/alpha', '', 'MIT', 'commit-1', ?, ?, ?)`,
		)
		.run(src, pkgA, now, now, now)
	sqlite
		.prepare(
			`INSERT INTO community_forks (id, listing_id, forker_user_id, origin_commit, forked_package_id, forked_source_id, target_kody_id)
		 VALUES ('fork-beta', 'listing-alpha', ?, 'commit-1', ?, 'src-beta', 'beta')`,
		)
		.run(src, pkgB)
	expect(
		await transferPackages({
			db,
			from: src,
			to: dst,
			packageIds: [pkgA],
			mode: 'apply',
		}),
	).toMatchObject({ outcome: 'applied' })
	expect(
		await getCommunityListingById(db, {
			listingId: 'listing-alpha',
			includeDelisted: false,
		}),
	).toMatchObject({
		ownerUserId: dst,
		name: '@haveman/alpha',
		sourceId: 'src-alpha',
		pinnedCommit: 'commit-1',
	})
	expect(
		await getSavedPackageWithCommunityProvenanceById(db, {
			userId: src,
			packageId: pkgB,
		}),
	).toMatchObject({
		sourceListingId: 'listing-alpha',
		listingName: '@haveman/alpha',
		originCommit: 'commit-1',
	})
	expect(
		await resolveCommunityPackageUrl({
			db,
			username: 'bradhave',
			kodyId: 'alpha',
		}),
	).toMatchObject({
		kind: 'redirect',
		username: 'haveman',
		listingId: 'listing-alpha',
	})
	expect(
		await resolvePackageForkSource({ APP_DB: db } as Env, {
			ownerHandle: 'bradhave',
			kodyId: 'alpha',
		}),
	).toEqual({ ownerId: dst, packageId: pkgA })
})

test('moving a package back restores its name and drops the redirect', async () => {
	const { sqlite, db } = await seed()
	expect(
		(
			await transferPackages({
				db,
				from: src,
				to: dst,
				packageIds: [pkgA],
				mode: 'apply',
			})
		).outcome,
	).toBe('applied')
	const back = await transferPackages({
		db,
		from: dst,
		to: src,
		packageIds: [pkgA],
		mode: 'apply',
	})
	expect(back.outcome).toBe('applied')
	expect(
		sqlite
			.prepare('SELECT user_id, name FROM saved_packages WHERE id = ?')
			.get(pkgA),
	).toEqual({ user_id: src, name: '@bradhave/alpha' })
	expect(
		sqlite
			.prepare(
				'SELECT old_owner_id, old_slug, package_id FROM package_owner_redirects',
			)
			.all(),
	).toEqual([{ old_owner_id: dst, old_slug: 'alpha', package_id: pkgA }])
})

test('an old-org importer and a broken event edge block the package transfer', async () => {
	const { sqlite, db } = await seed()
	sqlite
		.prepare(
			`INSERT INTO published_bundle_artifacts (
				id, user_id, source_id, published_commit, artifact_kind, entry_point,
				kv_key, dependencies_json, created_at, updated_at
			) VALUES ('artifact-beta', ?, 'src-beta', 'commit-1', 'module', 'index.ts', 'kv-beta', ?, ?, ?)`,
		)
		.run(
			src,
			JSON.stringify([{ sourceId: 'src-alpha', publishedCommit: 'commit-1' }]),
			now,
			now,
		)
	sqlite
		.prepare(
			`INSERT INTO enablements (
				id, org_id, package_id, trigger_kind, trigger_name, instance_id,
				enabler_user_id, state, origin, enabled_at, updated_at
			) VALUES ('sub-1', ?, ?, 'subscription', '@bradhave/alpha.done', '', 'person-brad', 'on', 'enabled', ?, ?)`,
		)
		.run(src, pkgC, now, now)
	const result = await transferPackages({
		db,
		from: src,
		to: dst,
		packageIds: [pkgA],
		mode: 'apply',
		emittedTopics: new Map([[pkgA, ['@bradhave/alpha.done']]]),
	})
	expect(result.outcome).toBe('refused')
	expect(result.refusals.map((finding) => finding.code).sort()).toEqual([
		'event_edge_broken',
		'old_org_importer',
	])
	expect(
		sqlite.prepare('SELECT user_id FROM saved_packages WHERE id = ?').get(pkgA),
	).toEqual({ user_id: src })
	const together = await transferPackages({
		db,
		from: src,
		to: dst,
		packageIds: [pkgA, pkgB, pkgC],
		mode: 'dry-run',
		emittedTopics: new Map([[pkgA, ['@bradhave/alpha.done']]]),
	})
	expect(together.refusals).toEqual([])
})

test('a repoint verifies destination and same-batch emitters but rejects a staying source', async () => {
	const { sqlite, db } = await seed()
	const env = { APP_DB: db } as Env
	const fromTopic = '@bradhave/source.changed'
	const toTopic = '@haveman/source.changed'
	servingSubscriptions.set('src-alpha', {
		[fromTopic]: { handler: 'receive.ts' },
	})
	servingEmits.set('src-beta', { [fromTopic]: { description: 'Updated' } })
	const review = async (
		ids: Array<string>,
		repoint = { packageId: pkgA, fromTopic, toTopic, emitterPackageId: pkgB },
	) => {
		const packageIds = new Set(ids)
		const snapshot = await loadPackageTransferSnapshot({
			env,
			from: { id: src, slug: 'bradhave' },
			to: { id: dst, slug: 'haveman' },
			packageIds,
		})
		const plan = planOrgTransfer(
			narrowOrgTransferSnapshotToPackages(snapshot, packageIds),
		)
		return reviewSubscriptionRepoints({
			env,
			baseUrl: 'https://kody.test',
			plan,
			repoints: [repoint],
		})
	}
	expect((await review([pkgA])).verified).toEqual([])
	expect((await review([pkgA, pkgB])).verified).toEqual([
		{
			packageId: pkgA,
			fromTopic,
			toTopic,
			emitterPackageId: pkgB,
			subscriberCommit: 'commit-1',
			emitterCommit: 'commit-1',
			movingEmitter: true,
		},
	])
	sqlite
		.prepare('UPDATE saved_packages SET user_id = ? WHERE id = ?')
		.run(dst, pkgB)
	sqlite
		.prepare("UPDATE entity_sources SET user_id = ? WHERE id = 'src-beta'")
		.run(dst)
	servingEmits.set('src-beta', { [toTopic]: { description: 'Updated' } })
	expect((await review([pkgA])).verified).toEqual([
		{
			packageId: pkgA,
			fromTopic,
			toTopic,
			emitterPackageId: pkgB,
			subscriberCommit: 'commit-1',
			emitterCommit: 'commit-1',
			movingEmitter: false,
		},
	])
	expect(
		(
			await review([pkgA], {
				packageId: pkgA,
				fromTopic,
				toTopic: '@other/source.changed',
				emitterPackageId: pkgB,
			})
		).blockers,
	).toMatchObject([{ code: 'event_edge_broken' }])

	const verified = (await review([pkgA])).verified
	const emailTopic = 'email.message.received'
	servingSubscriptions.set('src-alpha', {
		[fromTopic]: { handler: 'receive.ts' },
		[emailTopic]: { handler: 'email.ts' },
	})
	const insertEmailRule = sqlite.prepare(
		`INSERT INTO enablements (
			id, org_id, package_id, trigger_kind, trigger_name, instance_id,
			enabler_user_id, state, origin, enabled_at, updated_at, sender_kind, sender_value
		) VALUES (?, ?, ?, 'subscription', ?, ?, 'person-brad', 'on', 'enabled', ?, ?, 'address', ?)`,
	)
	insertEmailRule.run(
		'email-one',
		src,
		pkgA,
		emailTopic,
		pkgA,
		now,
		now,
		'one@example.test',
	)
	insertEmailRule.run(
		'email-two',
		src,
		pkgA,
		emailTopic,
		pkgA,
		now,
		now,
		'two@example.test',
	)
	const emailRepoint = await review([pkgA], {
		packageId: pkgA,
		fromTopic: emailTopic,
		toTopic,
		emitterPackageId: pkgB,
	})
	expect(emailRepoint.verified).toEqual([])
	expect(emailRepoint.blockers).toMatchObject([
		{
			code: 'event_edge_broken',
			message:
				'Inbound-email subscriptions cannot be repointed because their sender rules do not apply to package events.',
		},
	])
	const insertEnablement = sqlite.prepare(
		`INSERT INTO enablements (
			id, org_id, package_id, trigger_kind, trigger_name, instance_id,
			enabler_user_id, state, origin, enabled_at, updated_at
		) VALUES (?, ?, ?, 'subscription', ?, ?, 'person-brad', 'paused', 'enabled', ?, ?)`,
	)
	insertEnablement.run('cutover-match', dst, pkgA, fromTopic, pkgA, now, now)
	insertEnablement.run('cutover-stays', src, pkgA, fromTopic, pkgA, now, now)
	const cutoverStatements = () =>
		buildPackageTransferStatements({
			db,
			transferId: 'repoint-test',
			fromOrgId: src,
			toOrgId: dst,
			actorUserId: 'person-brad',
			fingerprint: 'fixture',
			backupKey: null,
			now,
			details: {
				transfer: 'packages',
				package_ids: [pkgA],
				enablements_mode: 'move',
				enablements: [],
				redirects_added: [],
				redirects_restored: [],
				redirects_ended: [],
				package_secrets: [],
				credentials: [],
				app_hosts: [],
				follows: [],
				forks: 0,
				webhooks_kept: [],
				subscription_repoints: verified,
			},
		})
	const moveSubscriber = () =>
		db
			.prepare('UPDATE saved_packages SET user_id = ? WHERE id = ?')
			.bind(dst, pkgA)
	const publishEmitter = sqlite.prepare(
		"UPDATE entity_sources SET published_commit = ? WHERE id = 'src-beta'",
	)
	const serveEmitter = sqlite.prepare(
		"UPDATE entity_sources SET serving_commit = ? WHERE id = 'src-beta'",
	)
	for (const [publishedCommit, servingCommit] of [
		['commit-2', null],
		['commit-1', 'commit-2'],
	] as const) {
		publishEmitter.run(publishedCommit)
		serveEmitter.run(servingCommit)
		await expect(
			db.batch([moveSubscriber(), ...cutoverStatements()]),
		).rejects.toThrow('malformed JSON')
		expect(
			sqlite
				.prepare('SELECT user_id FROM saved_packages WHERE id = ?')
				.get(pkgA),
		).toEqual({ user_id: src })
		expect(
			sqlite
				.prepare(
					"SELECT trigger_name FROM enablements WHERE id = 'cutover-match'",
				)
				.get(),
		).toEqual({ trigger_name: fromTopic })
		expect(
			sqlite
				.prepare("SELECT id FROM package_transfers WHERE id = 'repoint-test'")
				.get(),
		).toBeUndefined()
		expect(
			sqlite
				.prepare(
					"SELECT published_commit, serving_commit FROM entity_sources WHERE id = 'src-beta'",
				)
				.get(),
		).toEqual({
			published_commit: publishedCommit,
			serving_commit: servingCommit,
		})
	}
	publishEmitter.run('commit-2')
	serveEmitter.run('commit-1')
	await db.batch([moveSubscriber(), ...cutoverStatements()])
	expect(
		sqlite
			.prepare(
				"SELECT id, trigger_name, state FROM enablements WHERE id LIKE 'cutover-%' ORDER BY id",
			)
			.all(),
	).toEqual([
		{ id: 'cutover-match', trigger_name: toTopic, state: 'paused' },
		{ id: 'cutover-stays', trigger_name: fromTopic, state: 'paused' },
	])
})

test('dry run names a verified emitter left behind and calls for a target-org topic', async () => {
	const { sqlite, db } = await seed()
	servingEmits.set('src-beta', {
		'@bradhave/beta.changed': { description: 'Beta changed' },
	})
	const addSubscription = sqlite.prepare(
		`INSERT INTO enablements (
			id, org_id, package_id, trigger_kind, trigger_name, instance_id,
			enabler_user_id, state, origin, enabled_at, updated_at
		) VALUES (?, ?, ?, 'subscription', ?, '', 'person-brad', 'on', 'enabled', ?, ?)`,
	)
	addSubscription.run('sub-1', src, pkgA, '@bradhave/beta.changed', now, now)
	addSubscription.run('sub-2', src, pkgA, '@bradhave/beta.unknown', now, now)
	const result = await runOrgResourceTransfer({
		db,
		effects: createEffects({ db, calls: [], backups: [] }),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'dry-run',
		skipOrphans: false,
		scope: packageTransferScope({
			env: { APP_DB: db } as Env,
			baseUrl: 'https://kody.test',
			packageIds: [pkgA],
			transferId: 'transfer-event-test',
		}),
	})
	const findings = result.refusals.filter(
		({ code }) => code === 'event_edge_broken',
	)
	expect(findings).toHaveLength(2)
	expect(
		findings.find(({ subject }) =>
			subject?.startsWith('@bradhave/beta.changed'),
		)?.message,
	).toContain(
		'Source emitter staying in @bradhave: @bradhave/beta. Repoint the subscription to the equivalent topic emitted by a package owned by @haveman',
	)
	expect(
		findings.find(({ subject }) =>
			subject?.startsWith('@bradhave/beta.unknown'),
		)?.message,
	).not.toContain('Source emitter staying')
})

function fakeKv(values: Record<string, string | Array<string>>) {
	const gets: Array<string> = []
	return {
		gets,
		kv: {
			get: async (key: string, type?: string) => {
				gets.push(key)
				const value = values[key]
				if (value === undefined) return null
				if (type !== 'stream') return value
				const parts = Array.isArray(value) ? value : [value]
				return new ReadableStream<Uint8Array>({
					start(controller) {
						for (const part of parts)
							controller.enqueue(new TextEncoder().encode(part))
						controller.close()
					},
				})
			},
		} as unknown as KVNamespace,
	}
}

function insertArtifact(
	sqlite: DatabaseSync,
	input: {
		id: string
		owner: string
		sourceId: string
		kvKey: string
		dependencies?: Array<unknown>
	},
) {
	sqlite
		.prepare(
			`INSERT INTO published_bundle_artifacts (
				id, user_id, source_id, published_commit, artifact_kind, entry_point,
				kv_key, dependencies_json, created_at, updated_at
			) VALUES (?, ?, ?, 'commit-1', 'module', ?, ?, ?, ?, ?)`,
		)
		.run(
			input.id,
			input.owner,
			input.sourceId,
			input.id,
			input.kvKey,
			JSON.stringify(input.dependencies ?? []),
			now,
			now,
		)
}

test('the source reference scan pages through old-org bundles and resumes', async () => {
	const { sqlite, db } = await seed()
	insertArtifact(sqlite, {
		id: 'artifact-beta',
		owner: src,
		sourceId: 'src-beta',
		kvKey: 'kv-beta',
	})
	insertArtifact(sqlite, {
		id: 'artifact-gamma',
		owner: src,
		sourceId: 'src-gamma',
		kvKey: 'kv-gamma',
	})
	const { kv, gets } = fakeKv({
		'kv-beta': ["const m = await import('kody:@bradhave/al", "pha')"],
		'kv-gamma': ["import x from 'kody:@bradhave/alpha", "bet'"],
	})
	const pages = []
	let cursor: string | null = null
	do {
		const page = await scanPackageTransferSourceReferences({
			env: { APP_DB: db, BUNDLE_ARTIFACTS_KV: kv } as Env,
			fromOrgId: src,
			fromSlug: 'bradhave',
			packageIds: [pkgA],
			cursor,
			budget: { ...packageTransferSourceScanBudget, maxArtifacts: 1 },
		})
		pages.push(page)
		cursor = page.next_cursor
	} while (cursor && pages.length < 5)
	expect(pages.map((page) => page.scanned)).toEqual([1, 1, 0])
	expect(gets).toEqual(['kv-beta', 'kv-gamma'])
	expect(pages.flatMap((page) => page.references)).toEqual([
		{
			importer_id: pkgB,
			importer: '@bradhave/beta',
			package_id: pkgA,
			package: '@bradhave/alpha',
		},
	])
	expect(pages[0]!.warnings.map((finding) => finding.code)).toEqual([
		'old_org_source_reference',
	])
})

test('the source reference scan reads the bundle a source without a serving pointer still serves', async () => {
	const { sqlite, db } = await seed()
	insertArtifact(sqlite, {
		id: 'artifact-beta',
		owner: src,
		sourceId: 'src-beta',
		kvKey: 'kv-beta',
	})
	insertArtifact(sqlite, {
		id: 'artifact-gamma',
		owner: src,
		sourceId: 'src-gamma',
		kvKey: 'kv-gamma',
	})
	// beta's newest build lags published_commit and has no serving pointer, so
	// imports still serve it; gamma serves a newer commit than its saved row.
	sqlite.exec(
		`UPDATE entity_sources SET published_commit = 'commit-2', serving_commit = NULL WHERE id = 'src-beta';
		 UPDATE entity_sources SET published_commit = 'commit-2', serving_commit = 'commit-2' WHERE id = 'src-gamma';`,
	)
	const { kv, gets } = fakeKv({
		'kv-beta': `import a from 'kody:@bradhave/alpha'`,
		'kv-gamma': `import a from 'kody:@bradhave/alpha'`,
	})
	const scan = await scanPackageTransferSourceReferences({
		env: { APP_DB: db, BUNDLE_ARTIFACTS_KV: kv } as Env,
		fromOrgId: src,
		fromSlug: 'bradhave',
		packageIds: [pkgA],
		cursor: null,
	})
	expect(gets).toEqual(['kv-beta'])
	expect(scan.references.map((reference) => reference.importer)).toEqual([
		'@bradhave/beta',
	])
})

test('the source reference scan bounds KV concurrency and stops at its budget', async () => {
	const { sqlite, db } = await seed()
	seedLargeOrg(sqlite, { owner: src, slug: 'bradhave', count: 400 })
	let inFlight = 0
	let maxInFlight = 0
	const kv = {
		get: async () => {
			inFlight += 1
			maxInFlight = Math.max(maxInFlight, inFlight)
			await new Promise((resolve) => setTimeout(resolve, 1))
			inFlight -= 1
			return null
		},
	} as unknown as KVNamespace
	const scan = (input: { cursor: string | null; nowMs?: () => number }) =>
		scanPackageTransferSourceReferences({
			env: { APP_DB: db, BUNDLE_ARTIFACTS_KV: kv } as Env,
			fromOrgId: src,
			fromSlug: 'bradhave',
			packageIds: [pkgA],
			...input,
		})
	const first = await scan({ cursor: null })
	expect(first.scanned).toBe(packageTransferSourceScanBudget.maxArtifacts)
	expect(maxInFlight).toBeLessThanOrEqual(
		packageTransferSourceScanBudget.concurrency,
	)
	// Past the wall-clock budget, a scan hands back a cursor after the first wave.
	let clock = 0
	const late = await scan({
		cursor: first.next_cursor,
		nowMs: () => (clock += packageTransferSourceScanBudget.budgetMs),
	})
	expect(late.scanned).toBe(packageTransferSourceScanBudget.concurrency)
	expect(late.next_cursor).not.toBeNull()
})

test('the source reference scan resumes at the contiguous completed prefix of a timed-out wave', async () => {
	const { sqlite, db } = await seed()
	for (const [id, sourceId] of [
		['a', 'src-beta'],
		['b', 'src-beta'],
		['c', 'src-gamma'],
	] as const) {
		insertArtifact(sqlite, { id, owner: src, sourceId, kvKey: id })
	}
	const { kv, gets } = fakeKv({
		a: 'kody:@bradhave/alpha',
		c: 'kody:@bradhave/alpha',
	})
	const read = kv.get.bind(kv)
	let slow = true
	const input = {
		env: {
			APP_DB: db,
			BUNDLE_ARTIFACTS_KV: {
				get: (key: string, type: 'stream') =>
					key === 'b' && slow ? new Promise(() => {}) : read(key, type),
			},
		} as unknown as Env,
		fromOrgId: src,
		fromSlug: 'bradhave',
		packageIds: [pkgA],
		budget: { ...packageTransferSourceScanBudget, budgetMs: 100 },
	}
	vi.useFakeTimers()
	try {
		const first = scanPackageTransferSourceReferences({
			...input,
			cursor: null,
		})
		await vi.advanceTimersByTimeAsync(100)
		expect(await first).toMatchObject({
			scanned: 1,
			next_cursor: 'a',
			references: [{ importer_id: pkgB }],
		})
		slow = false
		expect(
			await scanPackageTransferSourceReferences({ ...input, cursor: 'a' }),
		).toMatchObject({
			scanned: 2,
			next_cursor: null,
			references: [{ importer_id: pkgC }],
		})
		expect(gets).toEqual(['a', 'c', 'b', 'c'])
	} finally {
		await vi.runOnlyPendingTimersAsync()
		vi.useRealTimers()
	}
})

function countingDb(db: D1Database) {
	const counter = { rows: 0, queries: 0 }
	const wrap = (statement: D1PreparedStatement): D1PreparedStatement =>
		new Proxy(statement, {
			get(target, key) {
				if (key === 'bind') {
					return (...values: Array<unknown>) => wrap(target.bind(...values))
				}
				if (key === 'all') {
					return async () => {
						counter.queries += 1
						const result = await target.all()
						counter.rows += result.results?.length ?? 0
						return result
					}
				}
				if (key === 'first') {
					return async (column?: string) => {
						counter.queries += 1
						counter.rows += 1
						return column === undefined
							? await target.first()
							: await target.first(column)
					}
				}
				const value = Reflect.get(target, key)
				return typeof value === 'function' ? value.bind(target) : value
			},
		})
	return {
		counter,
		db: new Proxy(db, {
			get(target, key) {
				if (key === 'prepare') {
					return (sql: string) => wrap(target.prepare(sql))
				}
				const value = Reflect.get(target, key)
				return typeof value === 'function' ? value.bind(target) : value
			},
		}),
	}
}

test('credential digest scan pages through more than 2000 organization metadata rows', async () => {
	const { sqlite, db } = await seed()
	sqlite
		.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n < 2001)
		INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
		SELECT 'large-metadata-' || n, ?, '@bradhave/large-metadata-' || n, 'large-metadata-' || n, 'fixture', 'large-source-' || n
		FROM seq`)
		.run(src)
	const scan = () =>
		scanPackagesCredentialUse({
			env: { APP_DB: db } as Env,
			ownerId: src,
			packages: [{ id: pkgA, name: '@bradhave/alpha', sourceId: 'src-alpha' }],
			credentials: [],
			digestsOnly: true,
		})
	const first = await scan()
	expect(first).toEqual([
		{
			package_id: pkgA,
			package: '@bradhave/alpha',
			status: 'resolved',
			digest: expect.stringMatching(/^credential-use:v\d+:[a-f0-9]{64}$/),
			uses: [],
		},
	])
	expect(await scan()).toEqual(first)
	sqlite
		.prepare('DELETE FROM saved_packages WHERE id = ?')
		.run('large-metadata-999')
	expect((await scan())[0]?.digest).not.toBe(first[0]?.digest)
})

/** Sized like a large personal org: hundreds of packages, two bundles each. */
function seedLargeOrg(
	sqlite: DatabaseSync,
	input: { owner: string; slug: string; count: number },
) {
	const insertPackage = sqlite.prepare(
		`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
		 VALUES (?, ?, ?, ?, 'desc', ?)`,
	)
	const insertSource = sqlite.prepare(
		`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, created_at, updated_at)
		 VALUES (?, ?, 'package', ?, ?, 'commit-1', ?, ?)`,
	)
	const insertStorage = sqlite.prepare(
		`INSERT INTO user_storage_buckets (user_id, storage_id, kind, created_at, last_seen_at)
		 VALUES (?, ?, 'package', ?, ?)`,
	)
	const insertSubscription = sqlite.prepare(
		`INSERT INTO enablements (
			id, org_id, package_id, trigger_kind, trigger_name, instance_id,
			enabler_user_id, state, origin, enabled_at, updated_at
		) VALUES (?, ?, ?, 'subscription', ?, '', 'person-brad', 'on', 'enabled', ?, ?)`,
	)
	sqlite.exec('BEGIN')
	for (let index = 0; index < input.count; index += 1) {
		const id = crypto.randomUUID()
		const kodyId = `bulk-${input.slug}-${index}`
		const sourceId = `src-${kodyId}`
		insertPackage.run(
			id,
			input.owner,
			`@${input.slug}/${kodyId}`,
			kodyId,
			sourceId,
		)
		insertSource.run(sourceId, input.owner, id, `repo-${kodyId}`, now, now)
		insertStorage.run(input.owner, `package:${id}`, now, now)
		insertSubscription.run(
			`sub-${kodyId}`,
			input.owner,
			id,
			`@${input.slug}/bulk.topic-${index}`,
			now,
			now,
		)
		for (const entry of ['index.ts', 'worker.ts']) {
			sqlite
				.prepare(
					`INSERT INTO published_bundle_artifacts (
						id, user_id, source_id, published_commit, artifact_kind, entry_point,
						kv_key, dependencies_json, created_at, updated_at
					) VALUES (?, ?, ?, 'commit-1', 'module', ?, ?, '[]', ?, ?)`,
				)
				.run(
					`artifact-${kodyId}-${entry}`,
					input.owner,
					sourceId,
					entry,
					`kv-${kodyId}-${entry}`,
					now,
					now,
				)
		}
	}
	sqlite.exec('COMMIT')
}

test('a dry run out of a large org reads only the moved packages and their edges', async () => {
	const { sqlite, db } = await seed()
	seedLargeOrg(sqlite, { owner: src, slug: 'bradhave', count: 400 })
	seedLargeOrg(sqlite, { owner: dst, slug: 'haveman', count: 300 })
	const { kv, gets } = fakeKv({})
	const counted = countingDb(db)
	const scope = (scopedDb: D1Database) =>
		packageTransferScope({
			env: { APP_DB: scopedDb, BUNDLE_ARTIFACTS_KV: kv } as Env,
			baseUrl: 'https://kody.test',
			packageIds: [pkgA],
			transferId: 'transfer-large',
		})
	const dryRun = async (scopedDb: D1Database, from: OwnerId, to: OwnerId) =>
		await runOrgResourceTransfer({
			db: scopedDb,
			effects: createEffects({ db: scopedDb, calls: [], backups: [] }),
			actorUserId: 'person-admin',
			fromOrgId: from,
			toOrgId: to,
			mode: 'dry-run',
			skipOrphans: false,
			scope: scope(scopedDb),
		})

	const startedAt = performance.now()
	const planned = await dryRun(counted.db, src, dst)
	const elapsedMs = performance.now() - startedAt
	expect(elapsedMs).toBeLessThan(packageTransferDryRunBudgetMs)
	expect(planned.refusals).toEqual([])
	expect(planned.summary.packages.map((row) => row.id)).toEqual([pkgA])
	// Both orgs hold 700 packages and 1,400 bundles between them.
	expect(counted.counter.rows).toBeLessThan(50)
	// KV: none. The credential-use scan runs outside the fingerprinted plan.
	expect(gets).toEqual([])

	// Unrelated source-org changes leave the fingerprint alone.
	expect((await dryRun(db, src, dst)).fingerprint).toBe(planned.fingerprint)
	seedLargeOrg(sqlite, { owner: src, slug: 'later', count: 5 })
	expect((await dryRun(db, src, dst)).fingerprint).toBe(planned.fingerprint)

	const scan = await scanPackageTransferSourceReferences({
		env: { APP_DB: db, BUNDLE_ARTIFACTS_KV: kv } as Env,
		fromOrgId: src,
		fromSlug: 'bradhave',
		packageIds: [pkgA],
		cursor: null,
	})
	expect(scan.scanned).toBe(packageTransferSourceScanBudget.maxArtifacts)
	expect(scan.next_cursor).not.toBeNull()

	const listed: Array<string> = []
	const postCommitKv = {
		get: async () => null,
		put: async () => {},
		delete: async () => {},
		list: async ({ prefix }: { prefix: string }) => {
			listed.push(prefix)
			return { keys: [], list_complete: true, cacheStatus: null }
		},
	} as unknown as KVNamespace
	const applied = await runOrgResourceTransfer({
		db,
		effects: createEffects({
			db,
			calls: [],
			backups: [],
			overrides: {
				afterCommit: async (afterCommitInput) => {
					expect(afterCommitInput.scoped).toBe(true)
					return await runOrgTransferPostCommit({
						env: { APP_DB: db, BUNDLE_ARTIFACTS_KV: postCommitKv } as Env,
						baseUrl: 'https://kody.test',
						...afterCommitInput,
					})
				},
			},
		}),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'apply',
		skipOrphans: false,
		expectedFingerprint: planned.fingerprint,
		// No StorageRunner binding here; the test effects copy storage.
		scope: { ...scope(db), freezeStorage: undefined },
	})
	expect(applied.failure).toBeNull()
	expect(applied.outcome).toBe('applied')
	// Post-commit cache cleanup lists only the moved package's keys, never
	// a whole-owner prefix.
	expect(listed.length).toBeGreaterThan(0)
	expect(listed.every((prefix) => prefix.includes(pkgA))).toBe(true)
	expect(
		sqlite
			.prepare('SELECT COUNT(*) AS count FROM saved_packages WHERE user_id = ?')
			.get(src),
	).toEqual({ count: 407 })

	// The reverse move reads the same few rows out of the large target.
	const reverse = countingDb(db)
	const back = await dryRun(reverse.db, dst, src)
	expect(back.refusals).toEqual([])
	expect(reverse.counter.rows).toBeLessThan(50)
})

test('apply refuses when a moved package changed since the dry run', async () => {
	const { sqlite, db } = await seed()
	const planned = await transferPackages({
		db,
		from: src,
		to: dst,
		packageIds: [pkgA],
		mode: 'dry-run',
	})
	sqlite
		.prepare(
			`INSERT INTO user_storage_buckets (user_id, storage_id, kind, created_at, last_seen_at)
			 VALUES (?, ?, 'job', ?, ?)`,
		)
		.run(src, 'job-storage-unrelated', now, now)
	expect(
		(
			await transferPackages({
				db,
				from: src,
				to: dst,
				packageIds: [pkgA],
				mode: 'dry-run',
			})
		).fingerprint,
	).toBe(planned.fingerprint)
	sqlite
		.prepare(
			`INSERT INTO enablements (
				id, org_id, package_id, trigger_kind, trigger_name, instance_id,
				enabler_user_id, state, origin, enabled_at, updated_at
			) VALUES ('sub-a', ?, ?, 'subscription', 'platform.tick', '', 'person-brad', 'on', 'enabled', ?, ?)`,
		)
		.run(src, pkgA, now, now)
	const listed: Array<string> = []
	const postCommitKv = {
		get: async () => null,
		put: async () => {},
		delete: async () => {},
		list: async ({ prefix }: { prefix: string }) => {
			listed.push(prefix)
			return { keys: [], list_complete: true, cacheStatus: null }
		},
	} as unknown as KVNamespace
	const applied = await runOrgResourceTransfer({
		db,
		effects: createEffects({
			db,
			calls: [],
			backups: [],
			overrides: {
				afterCommit: async (afterCommitInput) => {
					expect(afterCommitInput.scoped).toBe(true)
					return await runOrgTransferPostCommit({
						env: { APP_DB: db, BUNDLE_ARTIFACTS_KV: postCommitKv } as Env,
						baseUrl: 'https://kody.test',
						...afterCommitInput,
					})
				},
			},
		}),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'apply',
		skipOrphans: false,
		expectedFingerprint: planned.fingerprint,
		scope: packageScope({ db, packageIds: [pkgA] }),
	})
	expect(applied.refusals.map((finding) => finding.code)).toContain(
		'plan_drifted',
	)
})

function planOrApplyEnablements(input: {
	db: D1Database
	mode: 'dry-run' | 'apply'
	enablements?: 'move' | 'leave'
	expectedFingerprint?: string
	beforeCommit?: () => void
}) {
	const { db } = input
	const scope = packageTransferScope({
		env: { APP_DB: db } as Env,
		baseUrl: 'https://kody.test',
		packageIds: [pkgA],
		enablements: input.enablements,
		transferId: 'enablement-transfer',
	})
	return runOrgResourceTransfer({
		db,
		effects: createEffects({
			db,
			calls: [],
			backups: [],
			overrides: input.beforeCommit && {
				writeBackup: async () => input.beforeCommit!(),
			},
		}),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: input.mode,
		skipOrphans: false,
		expectedFingerprint: input.expectedFingerprint,
		scope: { ...scope, freezeStorage: undefined },
	})
}

test('default and explicit move have the same plan and transfer enablements with their states', async () => {
	const { sqlite, db } = await seed()
	insertEnablement(sqlite, { id: 'webhook', enabler: 'person-brad' })
	const insertTrigger = sqlite.prepare(
		`INSERT INTO enablements (
			id, org_id, package_id, trigger_kind, trigger_name, instance_id,
			enabler_user_id, state, origin, enabled_at, updated_at
		) VALUES (?, ?, ?, ?, ?, '', 'person-brad', ?, 'enabled', ?, ?)`,
	)
	insertTrigger.run('cron', src, pkgA, 'cron', 'nightly', 'paused', now, now)
	insertTrigger.run(
		'subscription',
		src,
		pkgA,
		'subscription',
		'example.event',
		'off',
		now,
		now,
	)
	sqlite
		.prepare(
			`INSERT INTO credential_mappings (
				id, org_id, package_id, need_key, target, person_user_id, enablement_id,
				credential_ids_json, created_at, updated_at
			) VALUES ('mapping', ?, ?, 'webhook-signing', 'enablement', 'person-brad', 'webhook', '[]', ?, ?)`,
		)
		.run(src, pkgA, now, now)
	const planned = await planOrApplyEnablements({ db, mode: 'dry-run' })
	expect(planned.refusals).toEqual([])
	expect(planned.summary.scope).toMatchObject({
		enablements_mode: 'move',
		enablements: expect.arrayContaining([
			{
				package: '@bradhave/alpha',
				trigger_kind: 'webhook',
				trigger_name: 'ping',
				state: 'on',
				enabler: 'person-brad',
				enabler_is_target_member: true,
				disposition: 'move',
				reverify_after_apply: {
					mapped_credential_needs: ['webhook-signing'],
					credentials: expect.stringContaining('signing credential'),
					approvals: expect.stringContaining('apply-destination approvals'),
					event_routing: expect.stringContaining('ingress verification'),
				},
			},
			expect.objectContaining({
				trigger_kind: 'cron',
				reverify_after_apply: expect.objectContaining({
					event_routing: expect.stringContaining('schedule'),
				}),
			}),
			expect.objectContaining({
				trigger_kind: 'subscription',
				reverify_after_apply: expect.objectContaining({
					event_routing: expect.stringContaining('emitter'),
				}),
			}),
		]),
	})
	expect(planned.summary.enablements).toHaveLength(3)
	const explicit = await planOrApplyEnablements({
		db,
		mode: 'dry-run',
		enablements: 'move',
	})
	expect(explicit.fingerprint).toBe(planned.fingerprint)
	const applied = await planOrApplyEnablements({
		db,
		mode: 'apply',
		expectedFingerprint: explicit.fingerprint,
	})
	expect(applied.outcome).toBe('applied')
	expect(
		sqlite
			.prepare('SELECT id, org_id, state FROM enablements ORDER BY id')
			.all(),
	).toEqual([
		{ id: 'cron', org_id: dst, state: 'paused' },
		{ id: 'subscription', org_id: dst, state: 'off' },
		{ id: 'webhook', org_id: dst, state: 'on' },
	])
})

function insertCronEnablement(
	sqlite: DatabaseSync,
	input: { id: string; enabler: string; state: 'on' | 'paused' | 'off' },
) {
	sqlite
		.prepare(
			`INSERT INTO enablements (
				id, org_id, package_id, trigger_kind, trigger_name, instance_id,
				enabler_user_id, state, origin, enabled_at, updated_at
			) VALUES (?, ?, ?, 'cron', 'nightly', '', ?, ?, 'enabled', ?, ?)`,
		)
		.run(input.id, src, pkgA, input.enabler, input.state, now, now)
}

test.each(['on', 'paused'] as const)(
	'leave reports and refuses to strand a %s enablement',
	async (state) => {
		const { sqlite, db } = await seed()
		insertCronEnablement(sqlite, { id: 'live', enabler: 'person-brad', state })
		const planned = await planOrApplyEnablements({
			db,
			mode: 'dry-run',
			enablements: 'leave',
		})
		expect(planned.summary.enablements).toEqual([])
		expect(planned.summary.scope).toMatchObject({
			enablements_mode: 'leave',
			enablements: [
				{
					package: '@bradhave/alpha',
					trigger_kind: 'cron',
					trigger_name: 'nightly',
					state,
					enabler: 'person-brad',
					enabler_is_target_member: true,
					disposition: 'stay',
				},
			],
		})
		const applied = await planOrApplyEnablements({
			db,
			mode: 'apply',
			enablements: 'leave',
			expectedFingerprint: planned.fingerprint,
		})
		expect(applied.outcome).toBe('refused')
		expect(applied.refusals).toEqual([
			expect.objectContaining({ code: 'enablements_left_live_in_source' }),
		])
		expect(
			sqlite
				.prepare('SELECT user_id FROM saved_packages WHERE id = ?')
				.get(pkgA),
		).toEqual({ user_id: src })
	},
)

test.each(['off', 'on', 'paused'])(
	'leave refuses to strand a %s webhook enablement',
	async (state) => {
		const { sqlite, db } = await seed()
		insertEnablement(sqlite, { id: 'webhook', enabler: 'person-brad', state })
		if (state === 'off') {
			sqlite
				.prepare("UPDATE enablements SET disabled_at = ? WHERE id = 'webhook'")
				.run(now)
			expect(
				await getWebhookEnablementPresence({
					db,
					orgId: src,
					endpointId: 'hook-1',
				}),
			).toBe('off')
			expect(
				await getWebhookEnablementPresence({
					db,
					orgId: dst,
					endpointId: 'hook-1',
				}),
			).toBe('never')
		}
		const planned = await planOrApplyEnablements({
			db,
			mode: 'dry-run',
			enablements: 'leave',
		})
		expect(planned.refusals).toEqual([
			expect.objectContaining({
				code: 'webhook_enablement_left_in_source',
				message:
					"The webhook endpoint for alpha webhook:ping moves with the package, so its enablement must move too. Use enablements: 'move'.",
			}),
		])
		const applied = await planOrApplyEnablements({
			db,
			mode: 'apply',
			enablements: 'leave',
			expectedFingerprint: planned.fingerprint,
		})
		expect(applied.outcome).toBe('refused')
		expect(applied.refusals).toEqual(planned.refusals)
		expect(
			sqlite
				.prepare("SELECT user_id FROM webhook_endpoints WHERE id = 'hook-1'")
				.get(),
		).toEqual({ user_id: src })
	},
)

test('the choice affects the fingerprint even with no enablements, and leave keeps off rows', async () => {
	const { sqlite, db } = await seed()
	const defaultPlan = await planOrApplyEnablements({ db, mode: 'dry-run' })
	const emptyLeave = await planOrApplyEnablements({
		db,
		mode: 'dry-run',
		enablements: 'leave',
	})
	expect(emptyLeave.fingerprint).not.toBe(defaultPlan.fingerprint)
	const changed = await planOrApplyEnablements({
		db,
		mode: 'apply',
		enablements: 'leave',
		expectedFingerprint: defaultPlan.fingerprint,
	})
	expect(changed.outcome).toBe('refused')
	expect(changed.refusals.map(({ code }) => code)).toEqual(['plan_drifted'])

	insertCronEnablement(sqlite, {
		id: 'off',
		enabler: 'person-outsider',
		state: 'off',
	})
	const planned = await planOrApplyEnablements({
		db,
		mode: 'dry-run',
		enablements: 'leave',
	})
	const applied = await planOrApplyEnablements({
		db,
		mode: 'apply',
		enablements: 'leave',
		expectedFingerprint: planned.fingerprint,
	})
	expect(applied.outcome).toBe('applied')
	expect(
		sqlite.prepare('SELECT user_id FROM saved_packages WHERE id = ?').get(pkgA),
	).toEqual({ user_id: dst })
	expect(sqlite.prepare('SELECT org_id, state FROM enablements').get()).toEqual(
		{
			org_id: src,
			state: 'off',
		},
	)
})

test.each([
	{
		description: 'an enablement turns on',
		change: (sqlite: DatabaseSync) => {
			sqlite
				.prepare("UPDATE enablements SET state = 'on' WHERE id = 'off'")
				.run()
		},
	},
	{
		description: 'an off webhook enablement appears',
		change: (sqlite: DatabaseSync) => {
			insertEnablement(sqlite, {
				id: 'webhook',
				enabler: 'person-brad',
				state: 'off',
			})
		},
	},
])(
	'leave rolls back if $description after the plan was checked',
	async ({ change }) => {
		const { sqlite, db } = await seed()
		insertCronEnablement(sqlite, {
			id: 'off',
			enabler: 'person-brad',
			state: 'off',
		})
		const planned = await planOrApplyEnablements({
			db,
			mode: 'dry-run',
			enablements: 'leave',
		})
		const applied = await planOrApplyEnablements({
			db,
			mode: 'apply',
			enablements: 'leave',
			expectedFingerprint: planned.fingerprint,
			beforeCommit: () => change(sqlite),
		})
		expect(applied.outcome).toBe('failed')
		expect(applied.failure?.failed_step).toBe('commit')
		expect(
			sqlite
				.prepare('SELECT user_id FROM saved_packages WHERE id = ?')
				.get(pkgA),
		).toEqual({ user_id: src })
	},
)

test('a named signing secret the target lacks blocks only when no key is stored', async () => {
	const { sqlite, db } = await seed()
	sqlite
		.prepare(
			`UPDATE webhook_endpoints
			SET hmac_secret_name = 'SIGNING', hmac_secret_encrypted = NULL,
				hmac_verification_secret_encrypted = 'snapshot'
			WHERE id = 'hook-1'`,
		)
		.run()
	const missing = await transferPackages({
		db,
		from: src,
		to: dst,
		packageIds: [pkgA],
		mode: 'dry-run',
	})
	expect(missing.refusals.map((finding) => finding.code)).toEqual([
		'webhook_signing_secret_missing',
	])
	sqlite
		.prepare(
			`UPDATE webhook_endpoints SET hmac_secret_encrypted = 'sealed' WHERE id = 'hook-1'`,
		)
		.run()
	const stored = await transferPackages({
		db,
		from: src,
		to: dst,
		packageIds: [pkgA],
		mode: 'dry-run',
	})
	expect(stored.refusals).toEqual([])
})
