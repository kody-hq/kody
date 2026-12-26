import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import {
	loadAccountWebhooksData,
	loadPackageWebhooksData,
} from '#app/package-webhooks-data.ts'
import { webhookListCapability } from '#mcp/capabilities/webhooks/webhook-list.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	insertEnablement,
	listEnablementsForInstance,
	listInstanceIdsWithLiveEnablement,
} from '#worker/enablements/repo.ts'
import { createOrganization } from '#worker/orgs/create-organization.ts'
import { putPublishedPayload } from '#worker/package-runtime/published-payload-kv.ts'
import { persistPublishedSourceManifestSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { transferArtifactKey } from '#worker/package-runtime/transfer-artifact-keys.ts'
import {
	listEntitySourcesByIds,
	listEntitySourcesWithArtifactPublicationForUser,
} from '#worker/repo/entity-sources.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { provisionPersonalOrgForSqliteUser } from '#worker/test-support/personal-org-seed.ts'
import { listWebhooksForUser } from './service.ts'

const now = '2026-07-24T00:00:00.000Z'
const baseUrl = 'https://heykody.dev'
const people = {
	ada: 'a'.repeat(64),
	bob: 'b'.repeat(64),
	dan: 'd'.repeat(64),
	erin: 'e'.repeat(64),
}

type PackageShape = {
	/** Webhook names the published manifest declares. */
	declares?: Array<string>
	/** Minted URLs: the webhook name, and whether a person approved it. */
	mints?: Array<{ name: string; approved?: 'on' | 'off'; label?: string }>
	/** `none`: never published. `missing`: published, snapshot not stored. */
	snapshot?: 'stored' | 'none' | 'missing'
}

function manifestContent(kodyId: string, declares: Array<string>) {
	return JSON.stringify({
		name: `@zeta-co/${kodyId}`,
		exports: { './hook': './src/hook.ts' },
		kody: {
			id: kodyId,
			description: 'Webhook list fixture',
			webhooks: declares.map((name) => ({
				name,
				export: './hook',
				responseMode: 'ack',
			})),
		},
	})
}

/**
 * A team org on a migrated database, with D1 and KV wrapped to count round
 * trips. Depth follows `binding-round-trip-timing.ts`: a trip that starts
 * after another settled sits one level below it.
 */
async function createAccount(options: { maxBindings?: number } = {}) {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const realDb = createD1FromSqlite(sqlite, {
		maxBindings: options.maxBindings,
	})
	const { kv: realKv, store } = createMemoryKvNamespace()
	const counts = { d1: 0, kv: 0, kvKeys: 0, depth: 0 }
	const faults = {
		bulkKvReads: false,
		sourceReads: false,
		// Only the two reads that answer for every package or URL at once.
		sharedReads: false,
		approvalReads: false,
	}
	const statements: Array<string> = []
	async function trip<T>(run: () => Promise<T>) {
		const level = counts.depth + 1
		try {
			// One turn of the event loop, so trips started together overlap.
			await new Promise((resolve) => setImmediate(resolve))
			return await run()
		} finally {
			counts.depth = Math.max(counts.depth, level)
		}
	}
	function countStatement<S extends object>(statement: S, sql: string): S {
		return new Proxy(statement, {
			get(target, prop) {
				const value = Reflect.get(target, prop, target) as unknown
				if (typeof value !== 'function') return value
				if (prop === 'bind') {
					return (...args: Array<unknown>) =>
						countStatement(Reflect.apply(value, target, args) as S, sql)
				}
				return (...args: Array<unknown>) => {
					counts.d1 += 1
					statements.push(sql)
					if (
						(faults.sourceReads &&
							/FROM entity_sources WHERE (entity_sources\.)?id IN/.test(sql)) ||
						(faults.sharedReads && sql.includes('json_each(?)')) ||
						(faults.approvalReads && sql.includes('FROM enablements'))
					) {
						return trip(() => Promise.reject(new Error('D1 is overloaded')))
					}
					return trip(
						() => Reflect.apply(value, target, args) as Promise<unknown>,
					)
				}
			},
		})
	}
	const db = {
		...realDb,
		prepare: (sql: string) =>
			countStatement(realDb.prepare(sql), sql.replace(/\s+/g, ' ').trim()),
	} as D1Database
	const kv = {
		...realKv,
		get(key: string | Array<string>, type: 'json') {
			counts.kv += 1
			counts.kvKeys += Array.isArray(key) ? key.length : 1
			if (Array.isArray(key) && faults.bulkKvReads) {
				return trip(() => Promise.reject(new Error('KV is overloaded')))
			}
			return trip(() => realKv.get(key as string, type))
		},
	} as unknown as KVNamespace
	const env = {
		APP_DB: db,
		BUNDLE_ARTIFACTS_KV: kv,
		APP_BASE_URL: baseUrl,
		SENTRY_ENVIRONMENT: 'test',
	} as unknown as Env
	const setupEnv = { ...env, APP_DB: realDb, BUNDLE_ARTIFACTS_KV: realKv }

	for (const [username, personId] of Object.entries(people)) {
		sqlite
			.prepare(
				`INSERT INTO users (username, email, password_hash, stable_user_id)
				 VALUES (?, ?, 'hash', ?)`,
			)
			.run(username, `${username}@example.com`, personId)
		await provisionPersonalOrgForSqliteUser(sqlite, {
			stableUserId: personId,
			username,
			createdAt: now,
		})
	}
	const created = await createOrganization(realDb, setupEnv, {
		personId: people.ada,
		audit: createTestOrgAuditWriter(),
		slug: 'zeta-co',
		displayName: 'Zeta Co',
	})
	if (!created.ok) throw new Error(created.error)
	const orgId = (await realDb
		.prepare(`SELECT id FROM orgs WHERE slug = 'zeta-co'`)
		.first<{ id: string }>())!.id
	sqlite
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', ?)`,
		)
		.run(orgId, people.bob, now)

	let serial = 0
	async function addPackages(shapes: Record<string, PackageShape>) {
		const insertSource = sqlite.prepare(
			`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, indexed_commit, serving_commit, manifest_path, source_root, created_at, updated_at)
			 VALUES (?, ?, 'package', ?, ?, ?, ?, ?, 'package.json', '/', ?, ?)`,
		)
		const insertPackage = sqlite.prepare(
			`INSERT INTO saved_packages (id, user_id, name, kody_id, description, tags_json, search_text, source_id, has_app, has_skills, hidden, is_private, is_internet_visible, created_at, updated_at)
			 VALUES (?, ?, ?, ?, 'Webhook list fixture', '[]', ?, ?, 0, 0, 0, 1, 0, ?, ?)`,
		)
		const insertMint = sqlite.prepare(
			`INSERT INTO webhook_endpoints (id, user_id, package_id, webhook_name, url_secret_hash, instance_label, created_at, rotated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		const stored: Array<{ sourceId: string; content: string }> = []
		sqlite.exec('BEGIN')
		for (const [kodyId, shape] of Object.entries(shapes)) {
			const sourceId = `src-${kodyId}`
			const packageId = `pkg-${kodyId}`
			const snapshot = shape.snapshot ?? 'stored'
			const commit =
				snapshot === 'none' ? null : `${kodyId}-c1`.padEnd(40, '0').slice(0, 40)
			insertSource.run(
				sourceId,
				orgId,
				packageId,
				`repo-${kodyId}`,
				commit,
				commit,
				commit,
				now,
				now,
			)
			insertPackage.run(
				packageId,
				orgId,
				`@zeta-co/${kodyId}`,
				kodyId,
				kodyId,
				sourceId,
				now,
				now,
			)
			if (snapshot === 'stored') {
				stored.push({
					sourceId,
					content: manifestContent(kodyId, shape.declares ?? []),
				})
			}
			for (const mint of shape.mints ?? []) {
				serial += 1
				// Created out of id order, so the list has to sort by age.
				const createdAt = new Date(
					Date.parse(now) + (1000 - serial) * 1000,
				).toISOString()
				insertMint.run(
					`whk-${kodyId}-${serial}`,
					orgId,
					packageId,
					mint.name,
					`hash-${serial}`,
					mint.label ?? null,
					createdAt,
					createdAt,
				)
			}
		}
		sqlite.exec('COMMIT')
		const rows = await listEntitySourcesByIds(
			realDb,
			stored.map((entry) => entry.sourceId),
		)
		const contentBySource = new Map(
			stored.map((entry) => [entry.sourceId, entry.content]),
		)
		for (const source of rows) {
			await persistPublishedSourceManifestSnapshot({
				env: setupEnv,
				userId: orgId,
				source,
				snapshot: { manifestContent: contentBySource.get(source.id)! },
			})
		}
		for (const [kodyId, shape] of Object.entries(shapes)) {
			for (const mint of shape.mints ?? []) {
				if (!mint.approved) continue
				const endpoint = sqlite
					.prepare(
						`SELECT id FROM webhook_endpoints
						 WHERE package_id = ? AND webhook_name = ? AND instance_label IS ?`,
					)
					.get(`pkg-${kodyId}`, mint.name, mint.label ?? null) as {
					id: string
				}
				const enablement = await insertEnablement({
					db: realDb,
					enablement: {
						orgId: ownerIdFromStored(orgId),
						packageId: `pkg-${kodyId}`,
						triggerKind: 'webhook',
						triggerName: mint.name,
						instanceId: endpoint.id,
						enablerUserId: personIdFromStored(people.ada),
						origin: 'enabled',
					},
				})
				if (mint.approved === 'off') {
					sqlite
						.prepare(
							`UPDATE enablements SET state = 'off', disabled_at = ? WHERE id = ?`,
						)
						.run(now, enablement.id)
				}
			}
		}
	}

	function requestFor(person: keyof typeof people, role: OrgRole | null) {
		return deriveRequestContext({
			user: { userId: personIdFromStored(people[person]), username: person },
			source: { kind: 'session' },
			orgBinding: {
				org: { id: ownerIdFromStored(orgId), slug: 'zeta-co' },
				role,
			},
		})
	}

	async function page(person: keyof typeof people, role: OrgRole | null) {
		counts.d1 = counts.kv = counts.kvKeys = counts.depth = 0
		statements.length = 0
		const data = await loadAccountWebhooksData({
			env,
			requestUrl: `${baseUrl}/@zeta-co/-/webhooks`,
			user: {
				username: person,
				mcpUser: {} as never,
				request: requestFor(person, role),
			},
		})
		return { data, reads: { ...counts }, statements: [...statements] }
	}

	return {
		sqlite,
		realDb,
		store,
		statements,
		env,
		setupEnv,
		orgId,
		counts,
		faults,
		addPackages,
		requestFor,
		page,
	}
}

/** `count` packages: every third declares a webhook, half of those are minted, half of the minted approved. */
function manyPackages(prefix: string, count: number) {
	return Object.fromEntries(
		Array.from({ length: count }, (_, index): [string, PackageShape] => [
			`${prefix}-${String(index).padStart(4, '0')}`,
			index % 3 === 0
				? {
						declares: ['events'],
						mints:
							index % 6 === 0
								? [
										{
											name: 'events',
											...(index % 12 === 0 ? { approved: 'on' as const } : {}),
										},
									]
								: [],
					}
				: {},
		]),
	)
}

/**
 * Packages in every state the list tells apart, and three people beside the
 * owner: bob, a member granted `zulu`; dan, outside the org and granted
 * `alpha`; erin, with no access.
 */
async function addMixedPackages(
	account: Awaited<ReturnType<typeof createAccount>>,
) {
	await account.addPackages({
		// Sorts after `alpha`, and is inserted first.
		zulu: { declares: ['push'], mints: [{ name: 'push', approved: 'on' }] },
		alpha: {
			declares: ['zeta', 'beta'],
			mints: [
				{ name: 'beta', label: 'second' },
				{ name: 'beta', label: 'first', approved: 'on' },
				{ name: 'gone', approved: 'on' },
			],
		},
		'turned-off': {
			declares: ['push'],
			mints: [{ name: 'push', approved: 'off' }],
		},
		plain: {},
		unminted: { declares: ['push'] },
		unpublished: {
			snapshot: 'none',
			declares: ['push'],
			mints: [{ name: 'push' }],
		},
		unreadable: {
			snapshot: 'missing',
			declares: ['push'],
			mints: [{ name: 'push', approved: 'on' }],
		},
		moved: { declares: ['push'], mints: [{ name: 'push' }] },
		held: { declares: ['new-hook'] },
		foreign: { declares: ['push'], mints: [{ name: 'push' }] },
	})
	// `foreign` points at a source another owner holds.
	account.sqlite
		.prepare(`UPDATE entity_sources SET user_id = ? WHERE id = 'src-foreign'`)
		.run(people.erin)
	// `moved` came in with an org transfer: its snapshot lives under the
	// transfer's key, and the plain key holds what the transfer replaced.
	const movedCommit = (
		account.sqlite
			.prepare(`SELECT published_commit FROM entity_sources WHERE id = ?`)
			.get('src-moved') as { published_commit: string }
	).published_commit
	const movedKey = `source-manifest-snapshot:v1:src-moved:${movedCommit}`
	const movedSnapshot = JSON.parse(account.store.get(movedKey) as string) as {
		manifestContent: string
	}
	account.store.set(
		transferArtifactKey(movedKey, 'transfer-1'),
		JSON.stringify(movedSnapshot),
	)
	account.store.set(
		movedKey,
		JSON.stringify({
			...movedSnapshot,
			manifestContent: manifestContent('moved', ['replaced']),
		}),
	)
	account.sqlite.exec(`
		INSERT INTO org_transfer_staging (transfer_id, source_owner_id, target_owner_id, fingerprint, storage_ids_json, expires_at_ms, state)
		VALUES ('transfer-1', 'elsewhere', '${account.orgId}', 'fp', '[]', 0, 'committed');
		INSERT INTO org_transfer_artifact_publications (source_id, published_commit, transfer_id)
		VALUES ('src-moved', '${movedCommit}', 'transfer-1');
	`)
	// `held` has a newer publish waiting for approval: the list follows the
	// commit that is still serving.
	const servingCommit = 'held-c0'.padEnd(40, '0')
	const heldRow = account.sqlite
		.prepare(`SELECT published_commit FROM entity_sources WHERE id = ?`)
		.get('src-held') as { published_commit: string }
	account.sqlite
		.prepare(
			`UPDATE entity_sources SET serving_commit = ?, held_commit = ? WHERE id = ?`,
		)
		.run(servingCommit, heldRow.published_commit, 'src-held')
	account.store.set(
		`source-manifest-snapshot:v1:src-held:${servingCommit}`,
		JSON.stringify({
			...movedSnapshot,
			sourceId: 'src-held',
			publishedCommit: servingCommit,
			manifestContent: manifestContent('held', ['old-hook']),
		}),
	)
	// bob is a member and dan is outside the org; each was granted one package.
	for (const [person, packageId] of [
		['bob', 'pkg-zulu'],
		['dan', 'pkg-alpha'],
	] as const) {
		account.sqlite.exec(`
			INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type, subject_id, preset, created_by_user_id, created_at, updated_at)
			VALUES ('grant-${person}', '${account.orgId}', 'package', '${packageId}', 'user', '${people[person]}', 'read', '${people.ada}', '${now}', '${now}');
			INSERT INTO grant_permissions (grant_id, permission) VALUES ('grant-${person}', 'package:read');
		`)
	}
}

test('the webhooks page lists the same rows in the same order for each kind of viewer', async () => {
	consoleWarn.mockImplementation(() => {})
	const account = await createAccount({ maxBindings: 100 })
	await addMixedPackages(account)

	const rows = async (person: keyof typeof people, role: OrgRole | null) =>
		(await account.page(person, role)).data.webhooks.map(
			(webhook) =>
				`${webhook.packageKodyId}/${webhook.name}` +
				`${webhook.instanceLabel ? `#${webhook.instanceLabel}` : ''} ` +
				(webhook.minted
					? webhook.approved
						? 'approved'
						: 'needs approval'
					: 'not minted'),
		)
	const everything = [
		'alpha/beta#first approved',
		'alpha/beta#second needs approval',
		'alpha/zeta not minted',
		'held/old-hook not minted',
		'moved/push needs approval',
		'turned-off/push needs approval',
		'unminted/push not minted',
		'zulu/push approved',
	]
	expect(await rows('ada', 'owner')).toEqual(everything)
	expect(await rows('bob', 'member')).toEqual(everything.slice(-1))
	expect(await rows('dan', null)).toEqual(everything.slice(0, 3))
	expect(await rows('erin', null)).toEqual([])
	// A package whose manifest cannot be read is left out, and said so.
	expect(
		consoleWarn.mock.calls.flatMap(([message, detail]) =>
			message === 'Failed to load package manifest for webhooks'
				? [(detail as { packageId: string }).packageId]
				: [],
		),
	).toEqual(
		expect.arrayContaining([
			'pkg-unpublished',
			'pkg-unreadable',
			'pkg-foreign',
		]),
	)

	// The full row, for an approved URL and for one that still needs approval.
	const { data } = await account.page('ada', 'owner')
	const approved = data.webhooks.find(
		(webhook) => webhook.packageKodyId === 'zulu',
	)!
	expect(approved).toEqual({
		id: `zulu/push/${approved.endpointId}`,
		packageId: 'pkg-zulu',
		packageKodyId: 'zulu',
		packageName: '@zeta-co/zulu',
		name: 'push',
		exportName: './hook',
		description: null,
		responseMode: 'ack',
		inputMode: 'request',
		rateLimitPerMinute: expect.any(Number),
		verification: null,
		replay: null,
		challenge: null,
		minted: true,
		endpointId: expect.stringMatching(/^whk-zulu-/),
		instanceLabel: null,
		handle: expect.any(String),
		urlHost: 'heykody.dev',
		approved: true,
		approvalUrl: null,
		urlRecoverable: false,
		createdAt: expect.any(String),
		rotatedAt: expect.any(String),
		previousUrlActiveUntil: null,
	})
	expect(
		data.webhooks.find((webhook) => webhook.packageKodyId === 'moved'),
	).toMatchObject({
		approved: false,
		approvalUrl: expect.stringContaining('/@zeta-co/'),
	})

	// One package's page also lists the URL its manifest no longer declares.
	const onePackage = await listWebhooksForUser({
		env: account.env,
		request: account.requestFor('ada', 'owner'),
		baseUrl,
		userId: ownerIdFromStored(account.orgId),
		kodyId: 'alpha',
	})
	expect(onePackage.webhooks.map((webhook) => webhook.name)).toEqual([
		'beta',
		'beta',
		'zeta',
	])
	expect(onePackage.orphanedEndpoints).toEqual([
		expect.objectContaining({
			packageKodyId: 'alpha',
			name: 'gone',
			approved: true,
		}),
	])
})

test('an account with no packages, or none that declare a webhook, has an empty webhooks page', async () => {
	const account = await createAccount()
	expect((await account.page('ada', 'owner')).data).toEqual({
		ok: true,
		username: 'zeta-co',
		webhooks: [],
	})
	await account.addPackages({ one: {}, two: {} })
	expect((await account.page('ada', 'owner')).data.webhooks).toEqual([])
})

test('the webhooks page reads the same number of times for a few packages as for hundreds', async () => {
	const account = await createAccount({ maxBindings: 100 })
	await account.addPackages(manyPackages('few', 3))
	const few = await account.page('ada', 'owner')
	expect(few.data.webhooks).toHaveLength(1)

	// Past one chunk of bound parameters and past one bulk KV read.
	await account.addPackages(manyPackages('many', 250))
	const many = await account.page('ada', 'owner')
	expect(many.data.webhooks).toHaveLength(1 + 84)
	expect(many.data.webhooks.filter((webhook) => webhook.approved)).toHaveLength(
		1 + 21,
	)
	expect(many.data.webhooks.filter((webhook) => webhook.minted)).toHaveLength(
		1 + 42,
	)

	expect(many.reads.d1).toBe(few.reads.d1)
	expect(many.reads.depth).toBe(few.reads.depth)
	// One bulk KV read per 100 manifests not already in this isolate's cache.
	expect(few.reads.kv).toBe(1)
	expect(many.reads.kv).toBe(3)
})

test('the webhooks page is unchanged when a manifest is stored in chunks or the bulk manifest read fails', async () => {
	const account = await createAccount()
	await account.addPackages({
		...manyPackages('fallback', 12),
		chunked: { declares: ['big'] },
	})
	const expected = [
		'chunked/big',
		...[0, 3, 6, 9].map((index) => `fallback-000${index}/events`),
	]
	const names = (listing: Awaited<ReturnType<typeof account.page>>) =>
		listing.data.webhooks.map(
			(webhook) => `${webhook.packageKodyId}/${webhook.name}`,
		)

	// A snapshot past one KV value is stored in parts behind a small pointer.
	const [chunkedKey] = [...account.store.keys()].filter((key) =>
		key.includes('src-chunked'),
	)
	const snapshot = JSON.parse(account.store.get(chunkedKey!) as string) as {
		manifestContent: string
	}
	const manifest = {
		...(JSON.parse(snapshot.manifestContent) as object),
		padding: 'x'.repeat(26 * 1024 * 1024),
	}
	await putPublishedPayload(
		account.setupEnv.BUNDLE_ARTIFACTS_KV,
		chunkedKey!,
		JSON.stringify({ ...snapshot, manifestContent: JSON.stringify(manifest) }),
	)
	expect(String(account.store.get(chunkedKey!)).length).toBeLessThan(1024)

	// Nothing cached yet: the bulk read asks for all 13 and gets the pointer
	// for `chunked`, which is then read on its own, parts included.
	const bulk = await account.page('ada', 'owner')
	expect(names(bulk)).toEqual(expected)
	expect(bulk.reads.kvKeys).toBeGreaterThan(13)
	expect(bulk.reads.kv).toBeLessThan(13)

	// A second account, so nothing is cached for it either.
	const other = await createAccount()
	await other.addPackages(manyPackages('fallback', 12))
	other.faults.bulkKvReads = true
	const failed = await other.page('ada', 'owner')
	expect(names(failed)).toEqual(expected.slice(1))
	// The failed bulk read, then one read per manifest.
	expect(failed.reads.kv).toBe(13)
})

test('the webhooks page lists nothing, and says why, when the package sources cannot be read', async () => {
	consoleWarn.mockImplementation(() => {})
	const account = await createAccount()
	await account.addPackages(manyPackages('down', 4))
	account.faults.sourceReads = true
	expect((await account.page('ada', 'owner')).data.webhooks).toEqual([])
	expect(
		consoleWarn.mock.calls.map(([message, detail]) => [
			message,
			(detail as { packageId: string; error: Error }).packageId,
			(detail as { packageId: string; error: Error }).error.message,
		]),
	).toEqual(
		[0, 1, 2, 3].map((index) => [
			'Failed to load package manifest for webhooks',
			`pkg-down-000${index}`,
			'D1 is overloaded',
		]),
	)
	account.faults.sourceReads = false
	expect((await account.page('ada', 'owner')).data.webhooks).toHaveLength(2)
})

test('the page, one package and the webhookList capability answer the same from the shared reads as from one read per package', async () => {
	consoleWarn.mockImplementation(() => {})
	// Two accounts with the same packages, so neither is answered from the
	// other's cached manifests. In `single` the two shared reads fail, which
	// leaves one manifest load per package and one approval read per URL: the
	// reads the list made before.
	const shared = await createAccount({ maxBindings: 100 })
	const single = await createAccount({ maxBindings: 100 })
	for (const account of [shared, single]) {
		await addMixedPackages(account)
		await account.addPackages(manyPackages('more', 30))
	}
	single.faults.sharedReads = true

	type Account = typeof shared
	type Person = keyof typeof people
	const user = (account: Account, person: Person, role: OrgRole | null) => ({
		username: person,
		mcpUser: {} as never,
		request: account.requestFor(person, role),
	})
	const capability = (
		account: Account,
		person: Person,
		role: OrgRole | null,
		args: { packageId?: string; kodyId?: string },
	) =>
		webhookListCapability.handler(args, {
			env: account.env,
			callerContext: createMcpCallerContext({
				source: { kind: 'mcp-oauth' },
				baseUrl,
				executionOrigin: 'interactive',
				user: {
					userId: personIdFromStored(people[person]),
					email: `${person}@example.com`,
					displayName: person,
					username: person,
				},
				orgBinding: {
					org: { id: ownerIdFromStored(account.orgId), slug: 'zeta-co' },
					role,
				},
			}),
		} as Parameters<typeof webhookListCapability.handler>[1])
	const onePackage = (
		account: Account,
		person: Person,
		role: OrgRole | null,
		kodyId: string,
	) =>
		loadPackageWebhooksData({
			env: account.env,
			requestUrl: `${baseUrl}/@zeta-co/${kodyId}/webhooks`,
			user: user(account, person, role),
			kodyId,
		})
	const callers: Record<
		string,
		(account: Account, person: Person, role: OrgRole | null) => Promise<unknown>
	> = {
		'the page': async (account, person, role) =>
			(await account.page(person, role)).data,
		'one package with an undeclared URL': (...who) =>
			onePackage(...who, 'alpha'),
		'one package moved in by a transfer': (...who) =>
			onePackage(...who, 'moved'),
		'one package that cannot be read': (...who) =>
			onePackage(...who, 'unreadable'),
		'one package nobody saved': (...who) => onePackage(...who, 'nowhere'),
		webhookList: (...who) => capability(...who, {}),
		'webhookList by kodyId': (...who) =>
			capability(...who, { kodyId: 'alpha' }),
		'webhookList by packageId': (...who) =>
			capability(...who, { packageId: 'pkg-zulu' }),
		'webhookList for a package nobody saved': (...who) =>
			capability(...who, { kodyId: 'nowhere' }),
	}
	// What a caller got and which packages it reported as unreadable.
	async function answer(run: () => Promise<unknown>) {
		consoleWarn.mockClear()
		const [settled] = await Promise.allSettled([run()])
		return {
			result:
				settled.status === 'fulfilled'
					? settled.value
					: { failed: String(settled.reason) },
			unreadable: consoleWarn.mock.calls
				.flatMap(([message, detail]) =>
					message === 'Failed to load package manifest for webhooks'
						? [
								(detail as { packageId: string }).packageId +
									': ' +
									String((detail as { error: unknown }).error),
							]
						: [],
				)
				.toSorted(),
		}
	}

	// The first load of each account, before anything is cached.
	const cold = {
		shared: await shared.page('ada', 'owner'),
		single: await single.page('ada', 'owner'),
	}
	expect(cold.shared.data).toEqual(cold.single.data)
	expect(cold.shared.data.webhooks.length).toBeGreaterThan(15)
	// `single` did read once per package and per URL.
	expect(cold.single.reads.d1).toBeGreaterThan(cold.shared.reads.d1 + 30)
	expect(cold.single.reads.kv).toBeGreaterThan(cold.shared.reads.kv + 30)

	let compared = 0
	for (const [person, role] of [
		['ada', 'owner'],
		['bob', 'member'],
		['dan', null],
		['erin', null],
	] as const) {
		for (const [caller, call] of Object.entries(callers)) {
			const who = `${caller}, for ${person}`
			const fromShared = await answer(() => call(shared, person, role))
			const fromSingle = await answer(() => call(single, person, role))
			expect({ who, ...fromShared }).toEqual({ who, ...fromSingle })
			compared += 1
		}
	}
	expect(compared).toBe(4 * 9)
	// The comparison saw full lists, unreadable packages, an empty page and a
	// refusal.
	const owner = await answer(() => callers.webhookList!(shared, 'ada', 'owner'))
	expect(
		(owner.result as { webhooks: Array<unknown> }).webhooks.length,
	).toBeGreaterThan(15)
	expect(owner.unreadable.map((line) => line.split(':')[0])).toEqual([
		'pkg-foreign',
		'pkg-unpublished',
		'pkg-unreadable',
	])
	expect(
		(await answer(() => callers['the page']!(shared, 'erin', null))).result,
	).toMatchObject({ webhooks: [] })
	expect(
		(await answer(() => callers.webhookList!(shared, 'erin', null))).result,
	).toEqual({ failed: expect.stringContaining('Missing package:read') })
})

test('the list fails as it did before when the approval reads fail, and lists every package when only the shared reads fail', async () => {
	consoleWarn.mockImplementation(() => {})
	const account = await createAccount()
	await account.addPackages(manyPackages('down', 14))
	const healthy = (await account.page('ada', 'owner')).data
	expect(healthy.webhooks).toHaveLength(5)

	// The shared reads fail and the single reads still work: nothing is lost.
	const other = await createAccount()
	await other.addPackages(manyPackages('down', 14))
	other.faults.sharedReads = true
	expect((await other.page('ada', 'owner')).data).toEqual(healthy)

	// No approval can be read at all. Before, one failed read failed the list.
	account.faults.approvalReads = true
	await expect(account.page('ada', 'owner')).rejects.toThrow('D1 is overloaded')
	other.faults.approvalReads = true
	await expect(other.page('ada', 'owner')).rejects.toThrow('D1 is overloaded')
})

test('the two shared reads answer what the reads they replace answer, by primary key, at 1,000 and 10,000 packages', async () => {
	const account = await createAccount({ maxBindings: 100 })
	await addMixedPackages(account)
	const { sqlite, realDb, orgId } = account
	const insertSource = sqlite.prepare(
		`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, indexed_commit, serving_commit, manifest_path, source_root, created_at, updated_at)
		 VALUES (?, ?, 'package', ?, ?, ?, ?, ?, 'package.json', '/', ?, ?)`,
	)
	const insertEnablementRow = sqlite.prepare(
		`INSERT INTO enablements (id, org_id, package_id, trigger_kind, trigger_name, instance_id, enabler_user_id, state, origin, enabled_at, updated_at)
		 VALUES (?, ?, ?, 'webhook', 'events', ?, ?, ?, 'enabled', ?, ?)`,
	)
	sqlite.exec('BEGIN')
	for (let index = 0; index < 10_000; index += 1) {
		// Ids as long as the real ones, so the parameter is as large.
		const id = `${String(index).padStart(8, '0')}-0000-4000-8000-000000000000`
		const commit = String(index).padStart(40, '0')
		// Every seventh belongs to another owner, every fifth was deleted.
		insertSource.run(
			id,
			index % 7 === 0 ? people.erin : orgId,
			`pkg-${id}`,
			`repo-${id}`,
			commit,
			commit,
			commit,
			now,
			now,
		)
		if (index % 5 === 0)
			sqlite
				.prepare(`UPDATE entity_sources SET deleted_at = ? WHERE id = ?`)
				.run(now, id)
		if (index % 3 === 0)
			insertEnablementRow.run(
				`enb-${id}`,
				index % 11 === 0 ? people.erin : orgId,
				`pkg-${id}`,
				`whk-${id}`,
				people.ada,
				index % 2 === 0 ? 'on' : 'off',
				now,
				now,
			)
	}
	sqlite.exec('COMMIT')
	const allIds = (
		sqlite.prepare(`SELECT id FROM entity_sources ORDER BY id`).all() as Array<{
			id: string
		}>
	).map((row) => row.id)
	const byId = (left: { id: string }, right: { id: string }) =>
		left.id.localeCompare(right.id)

	for (const size of [10, 1_000, 10_000]) {
		// The mixed packages sort last, so every size includes them.
		const ids = [
			...allIds.slice(-10),
			...allIds.slice(0, size - 10),
			'no-such-id',
		]
		// D1 takes a string of at most 2,000,000 bytes.
		expect(JSON.stringify(ids).length).toBeLessThan(500_000)

		const together = await listEntitySourcesWithArtifactPublicationForUser(
			realDb,
			{ userId: orgId, ids },
		)
		const before = (
			await listEntitySourcesByIds(realDb, ids, {
				includeArtifactPublication: true,
			})
		).filter((row) => row.user_id === orgId)
		expect(together.length).toBeGreaterThan(size / 2)
		expect(together.toSorted(byId)).toStrictEqual(before.toSorted(byId))

		const instanceIds = [
			...(
				sqlite.prepare(`SELECT id FROM webhook_endpoints`).all() as Array<{
					id: string
				}>
			).map((row) => row.id),
			...ids.map((id) => `whk-${id}`),
		]
		const approved = await listInstanceIdsWithLiveEnablement({
			db: realDb,
			orgId,
			triggerKind: 'webhook',
			instanceIds,
		})
		// One read per URL, as before, for a sample across the range.
		const sample = instanceIds.filter(
			(_, index) => index % Math.ceil(instanceIds.length / 200) === 0,
		)
		for (const instanceId of sample) {
			const enablements = await listEnablementsForInstance({
				db: realDb,
				orgId,
				triggerKind: 'webhook',
				instanceId,
			})
			expect({ instanceId, approved: approved.has(instanceId) }).toEqual({
				instanceId,
				approved: enablements.length > 0,
			})
		}
		expect(approved.size).toBeGreaterThan(size / 10)
	}

	// Neither statement walks a table: each row is found through an index.
	const plan = (sql: string, ...values: Array<string>) =>
		(
			sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...values) as Array<{
				detail: string
			}>
		).map((row) => row.detail)
	const idsJson = JSON.stringify(allIds)
	const statements = account.statements
	statements.length = 0
	await listEntitySourcesWithArtifactPublicationForUser(account.env.APP_DB, {
		userId: orgId,
		ids: allIds,
	})
	await listInstanceIdsWithLiveEnablement({
		db: account.env.APP_DB,
		orgId,
		triggerKind: 'webhook',
		instanceIds: allIds,
	})
	expect(statements).toHaveLength(2)
	expect(plan(statements[0]!, idsJson)).toEqual([
		'SEARCH entity_sources USING INDEX sqlite_autoindex_entity_sources_1 (id=?)',
		'LIST SUBQUERY 2',
		'SCAN json_each VIRTUAL TABLE INDEX 1:',
		'CORRELATED SCALAR SUBQUERY 1',
		'SEARCH p USING INDEX sqlite_autoindex_org_transfer_artifact_publications_1 (source_id=? AND published_commit=?)',
		'SEARCH t USING INDEX sqlite_autoindex_org_transfer_staging_1 (transfer_id=?)',
	])
	expect(plan(statements[1]!, orgId, 'webhook', idsJson)).toEqual([
		'SEARCH enablements USING INDEX enablements_webhook_instance_all (org_id=? AND trigger_kind=? AND instance_id=?)',
		'LIST SUBQUERY 1',
		'SCAN json_each VIRTUAL TABLE INDEX 1:',
	])
}, 60_000)
