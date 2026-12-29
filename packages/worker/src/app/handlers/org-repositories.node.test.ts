import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { insertPackageMergeRequest } from '#worker/package-capabilities/merge-requests-repo.ts'

const mocks = vi.hoisted(() => ({
	readAuthenticatedAppUser: vi.fn(),
}))

vi.mock('#app/authenticated-user.ts', () => ({
	readAuthenticatedAppUser: (...args: Array<unknown>) =>
		mocks.readAuthenticatedAppUser(...args),
}))

const {
	loadWorkspaceWork,
	loadOrgAppListData,
	loadOrgRepositoriesData,
	loadOrgRepositoryCounts,
} = await import('../org-repositories-data.ts')
const { resolvePackageAppLinks } = await import('../package-repo-actions.ts')
const { loadOrgBindingForSlug } = await import('#worker/orgs/repo.ts')

const ownerId = 'person-owner'
const memberId = 'person-member'
const guestId = 'person-guest'
const teamId = 'org-acme'
const now = '2026-01-01T00:00:00.000Z'

function createEnv(packageAppBaseUrl?: string) {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../../migrations/', import.meta.url))
	const insertOrg = sqlite.prepare(
		`INSERT INTO orgs (id, slug, display_name, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?)`,
	)
	insertOrg.run(teamId, 'acme', 'Acme', now, now)
	for (const [id, slug] of [
		[ownerId, 'owner'],
		[memberId, 'member'],
		[guestId, 'guest'],
	] as const) {
		insertOrg.run(id, slug, slug, now, now)
	}
	const insertMembership = sqlite.prepare(
		`INSERT INTO org_memberships (org_id, user_id, role, created_at)
		 VALUES (?, ?, ?, ?)`,
	)
	insertMembership.run(teamId, ownerId, 'owner', now)
	insertMembership.run(teamId, memberId, 'member', now)
	const insertPackage = sqlite.prepare(
		`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
		 VALUES (?, ?, ?, ?, 'pkg', ?)`,
	)
	insertPackage.run('pkg-shared', teamId, '@acme/shared', 'shared', 'src-1')
	insertPackage.run('pkg-secret', teamId, '@acme/secret', 'secret', 'src-2')
	insertPackage.run('pkg-mine', memberId, '@member/mine', 'mine', 'src-3')
	sqlite
		.prepare(
			`INSERT INTO user_repos (id, user_id, name, description, is_private, created_at, updated_at)
			 VALUES (?, ?, ?, 'plain repo', 1, ?, ?)`,
		)
		.run('repo-notes', teamId, 'plain-notes', now, now)
	sqlite
		.prepare(`UPDATE saved_packages SET updated_at = ? WHERE id = ?`)
		.run('2030-01-01T00:00:00.000Z', 'pkg-secret')
	const insertGrant = sqlite.prepare(
		`INSERT INTO grants (
			id, org_id, resource_type, resource_id, subject_type, subject_id,
			preset, created_by_user_id, created_at, updated_at, deleted_at
		) VALUES (?, ?, 'package', ?, 'user', ?, 'use', ?, ?, ?, NULL)`,
	)
	const insertPermission = sqlite.prepare(
		`INSERT INTO grant_permissions (grant_id, permission) VALUES (?, ?)`,
	)
	for (const [grantId, subjectId] of [
		['grant-member', memberId],
		['grant-guest', guestId],
	] as const) {
		insertGrant.run(grantId, teamId, 'pkg-shared', subjectId, ownerId, now, now)
		insertPermission.run(grantId, 'package:read')
		insertPermission.run(grantId, 'package:execute')
	}
	// Execute-only without a listing: listed via canSeeResource, but the owner
	// package page needs read, so the name stays unlinked.
	insertPackage.run('pkg-run', teamId, '@acme/run', 'run', 'src-4')
	insertGrant.run(
		'grant-member-run',
		teamId,
		'pkg-run',
		memberId,
		ownerId,
		now,
		now,
	)
	insertPermission.run('grant-member-run', 'package:execute')
	// Execute-only with a public listing: the canonical URL resolves without
	// package:read, so the name still links.
	insertPackage.run('pkg-listed', teamId, '@acme/listed', 'listed', 'src-5')
	insertGrant.run(
		'grant-member-listed',
		teamId,
		'pkg-listed',
		memberId,
		ownerId,
		now,
		now,
	)
	insertPermission.run('grant-member-listed', 'package:execute')
	sqlite
		.prepare(
			`INSERT INTO community_listings (
				id, owner_user_id, package_id, source_id, kody_id, name, description,
				tags_json, license, pinned_commit, status, created_at, updated_at, published_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
		)
		.run(
			'listing-listed',
			teamId,
			'pkg-listed',
			'src-5',
			'listed',
			'@acme/listed',
			'listed description',
			'[]',
			'MIT',
			'commit-1',
			now,
			now,
			now,
		)
	return {
		APP_DB: createD1FromSqlite(sqlite),
		PACKAGE_APP_BASE_URL: packageAppBaseUrl,
		JOBS: undefined,
	} as unknown as Env
}

async function listAs(env: Env, personId: string, search = '') {
	mocks.readAuthenticatedAppUser.mockResolvedValue({
		username: personId,
		mcpUser: { userId: personId, username: personId },
	})
	const params = new URLSearchParams(search)
	const parsedLimit = Number.parseInt(params.get('limit') ?? '', 10)
	const binding = await loadOrgBindingForSlug(
		env.APP_DB,
		personId as never,
		'acme',
	)
	const user = await mocks.readAuthenticatedAppUser()
	const data = binding?.role
		? await loadOrgRepositoriesData({
				env,
				user,
				binding,
				query: params.get('q') ?? '',
				limit:
					Number.isFinite(parsedLimit) && parsedLimit > 0
						? Math.min(parsedLimit, 100)
						: undefined,
			})
		: { ok: false, error: 'Not found.' }

	return {
		status: binding?.role ? 200 : 404,
		body: data as {
			ok: boolean
			error?: string
			activity?: Array<unknown> | null
			packages?: Array<{
				kodyId: string
				isPrivate?: boolean
				canOpenDetail?: boolean
				hasPackage?: boolean
			}>
			profile?: { username: string; displayName: string }
		},
	}
}

test('team repositories list what each member role can see', async () => {
	const env = createEnv()

	const owner = await listAs(env, ownerId)
	expect(owner.status).toBe(200)
	expect(owner.body.profile).toMatchObject({
		username: 'acme',
		displayName: 'Acme',
	})
	expect(owner.body.activity).toBeNull()
	expect(owner.body.packages?.map((pkg) => pkg.kodyId).sort()).toEqual([
		'listed',
		'plain-notes',
		'run',
		'secret',
		'shared',
	])
	expect(
		owner.body.packages?.find((pkg) => pkg.kodyId === 'plain-notes'),
	).toMatchObject({ hasPackage: false })
	expect(owner.body.packages?.every((pkg) => pkg.canOpenDetail !== false)).toBe(
		true,
	)

	const member = await listAs(env, memberId)
	expect(member.status).toBe(200)
	expect(
		new Map(
			member.body.packages?.map((pkg) => [
				pkg.kodyId,
				{ canOpenDetail: pkg.canOpenDetail, hasPackage: pkg.hasPackage },
			]),
		),
	).toEqual(
		new Map([
			// Execute-only + public listing → link (canonical URL resolves).
			['listed', { canOpenDetail: undefined, hasPackage: true }],
			// Private plain repos need org-wide package:read, not membership.
			// Execute-only, no listing → no link (owner page needs package:read).
			['run', { canOpenDetail: false, hasPackage: true }],
			['shared', { canOpenDetail: undefined, hasPackage: true }],
		]),
	)

	// Org-wide package:read is the one decision that lists private plain repos.
	await env.APP_DB.prepare(
		`INSERT INTO grants (
			id, org_id, resource_type, resource_id, subject_type, subject_id,
			preset, created_by_user_id, created_at, updated_at, deleted_at
		) VALUES ('grant-member-org-read', ?, 'org', ?, 'user', ?, NULL, ?, ?, ?, NULL)`,
	)
		.bind(teamId, teamId, memberId, ownerId, now, now)
		.run()
	await env.APP_DB.prepare(
		`INSERT INTO grant_permissions (grant_id, permission)
		 VALUES ('grant-member-org-read', 'package:read')`,
	).run()
	await env.APP_DB.prepare(
		`UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?`,
	)
		.bind(teamId)
		.run()
	const reader = await listAs(env, memberId)
	expect(
		reader.body.packages?.find((pkg) => pkg.kodyId === 'plain-notes'),
	).toMatchObject({ hasPackage: false })
	await env.APP_DB.prepare(
		`DELETE FROM grant_permissions WHERE grant_id = 'grant-member-org-read'`,
	).run()
	await env.APP_DB.prepare(
		`DELETE FROM grants WHERE id = 'grant-member-org-read'`,
	).run()
	await env.APP_DB.prepare(
		`UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?`,
	)
		.bind(teamId)
		.run()

	// The newest org package is one the member cannot see. The cap applies
	// after the visibility filter, so it does not crowd out theirs.
	const capped = await listAs(env, memberId, '?limit=1')
	expect(capped.body.packages?.map((pkg) => pkg.kodyId)).toEqual(['listed'])
	const ownerCapped = await listAs(env, ownerId, '?limit=1')
	expect(ownerCapped.body.packages?.map((pkg) => pkg.kodyId)).toEqual([
		'secret',
	])

	// A grant-only collaborator is not a member of the workspace.
	const guest = await listAs(env, guestId)
	expect(guest.status).toBe(404)
	expect(guest.body).toEqual({
		ok: false,
		error: 'Not found.',
	})
})

test('repository badges include only requested packages visible to the member', async () => {
	const countJobsBySourceId = vi.fn(async () => [
		{ sourceId: 'src-1', count: 2 },
		{ sourceId: 'src-2', count: 7 },
	])
	const env = {
		...createEnv(),
		JOBS: { countJobsBySourceId } as unknown as Env['JOBS'],
	}
	const binding = await loadOrgBindingForSlug(
		env.APP_DB,
		memberId as never,
		'acme',
	)
	if (!binding?.role) throw new Error('expected a member binding')
	const input = {
		env,
		binding,
		user: { mcpUser: { userId: memberId, username: 'member' } as never },
	}
	await loadOrgRepositoriesData({
		...input,
		query: '',
		includeSignifierCounts: false,
	})
	const shortcuts = await loadWorkspaceWork({
		...input,
		packageSlugs: ['shared', 'secret', 'listed', 'run', 'no-such-package'],
	})
	expect(shortcuts.map((item) => item.kodyId).sort()).toEqual([
		'listed',
		'shared',
	])
	expect(shortcuts.find((item) => item.kodyId === 'listed')).toMatchObject({
		canOpenDetail: true,
		readable: false,
		canShare: false,
		description: '',
		tags: [],
		appHref: null,
	})
	expect(countJobsBySourceId).not.toHaveBeenCalled()
	await expect(
		loadOrgRepositoryCounts({
			...input,
			packageSlugs: ['shared', 'secret', 'no-such-package'],
		}),
	).resolves.toEqual([{ kodyId: 'shared', jobCount: 2, webhookCount: 0 }])
	expect(countJobsBySourceId).toHaveBeenCalledTimes(1)
})

test('the workspace overview lists open requests only from readable packages, independent of repository filters', async () => {
	const env = createEnv()
	for (const [packageSlug, ownerUserId, createdAt] of [
		['shared', teamId, '2026-01-01T00:00:00.000Z'],
		['secret', teamId, '2026-01-03T00:00:00.000Z'],
		['run', teamId, '2026-01-04T00:00:00.000Z'],
		['listed', teamId, '2026-01-04T00:00:00.000Z'],
		['mine', memberId, '2026-01-05T00:00:00.000Z'],
		['deleted', teamId, '2026-01-06T00:00:00.000Z'],
		['closed', teamId, '2026-01-07T00:00:00.000Z'],
		['newer', teamId, '2026-01-02T00:00:00.000Z'],
	] as const) {
		const kodyId = ['closed', 'newer'].includes(packageSlug)
			? 'shared'
			: packageSlug
		if (kodyId === 'deleted') {
			await env.APP_DB.prepare(
				`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id, deleted_at)
				 VALUES (?, ?, ?, ?, '', ?, ?)`,
			)
				.bind('pkg-deleted', teamId, 'Deleted', 'deleted', 'src-deleted', now)
				.run()
		}
		await insertPackageMergeRequest(env.APP_DB, {
			id: `request-${packageSlug}`,
			ownerUserId,
			packageId: `pkg-${kodyId}`,
			branch: `review/${packageSlug}`,
			baseCommit: 'base',
			headCommit: 'head',
			title: `Review ${packageSlug}`,
			description: '',
			requestedByUserId: ownerId,
			now: createdAt,
		})
	}
	await env.APP_DB.prepare(
		`UPDATE package_merge_requests SET status = 'closed' WHERE id = ?`,
	)
		.bind('request-closed')
		.run()

	const load = async (personId: string, includeOpenMergeRequests = true) => {
		const binding = await loadOrgBindingForSlug(
			env.APP_DB,
			personId as never,
			'acme',
		)
		if (!binding) throw new Error('Missing test membership')
		return loadOrgRepositoriesData({
			env,
			user: { mcpUser: { userId: personId, username: personId } as never },
			binding,
			query: 'plain-notes',
			limit: 1,
			includeSignifierCounts: false,
			includeOpenMergeRequests,
		})
	}

	const member = await load(memberId)
	expect(member.packages).toEqual([])
	expect(member.openMergeRequests).toEqual([
		{
			id: 'request-newer',
			title: 'Review newer',
			kodyId: 'shared',
			packageName: '@acme/shared',
		},
		{
			id: 'request-shared',
			title: 'Review shared',
			kodyId: 'shared',
			packageName: '@acme/shared',
		},
	])
	const owner = await load(ownerId)
	expect(owner.packages.map(({ kodyId }) => kodyId)).toEqual(['plain-notes'])
	expect(owner.openMergeRequests?.map(({ id }) => id)).toEqual([
		'request-run',
		'request-listed',
		'request-secret',
		'request-newer',
		'request-shared',
	])
	expect(await load(ownerId, false)).not.toHaveProperty('openMergeRequests')
})

test.each([
	['inline', undefined, '/@acme/packages/secret'],
	['hosted', 'https://packages.isolated.test', '/@acme/packages/secret/open'],
] as const)(
	'Files and Library use the same authorized link for %s apps',
	async (_, origin, href) => {
		const env = createEnv(origin)
		await env.APP_DB.prepare(
			`UPDATE saved_packages SET has_app = 1, app_ids_json = '["admin"]' WHERE id = 'pkg-secret'`,
		).run()
		const binding = await loadOrgBindingForSlug(
			env.APP_DB,
			ownerId as never,
			'acme',
		)
		if (!binding) throw new Error('Missing owner membership')
		const input = {
			env,
			user: { mcpUser: { userId: ownerId, username: 'owner' } } as never,
			binding,
		}
		const files = await loadOrgRepositoriesData({ ...input, query: '' })
		const library = await loadWorkspaceWork(input)
		expect(
			files.packages.find((item) => item.kodyId === 'secret')?.appHref,
		).toBe(href)
		expect(library.find((item) => item.kodyId === 'secret')?.appHref).toBe(href)
		const namedHref = href.replace('secret', 'secret%40admin')
		expect(library.find((item) => item.appId === 'admin')).toMatchObject({
			name: 'Secret (admin)',
			kodyId: 'secret',
			appHref: namedHref,
		})
		const shortcuts = await loadWorkspaceWork({
			...input,
			packageSlugs: ['secret@admin', 'secret@removed'],
		})
		expect(shortcuts.map((item) => item.appHref)).toEqual([namedHref])
		const primary = await loadWorkspaceWork({
			...input,
			packageSlugs: ['secret'],
		})
		expect(primary.map((item) => item.appHref)).toEqual([href])
		expect(
			files.packages.find((item) => item.kodyId === 'shared')?.appHref,
		).toBeUndefined()
	},
)

test('app inventory includes an app-only grant without exposing the package link', async () => {
	const env = createEnv()
	await env.APP_DB.prepare(
		`UPDATE saved_packages SET has_app = 1, is_private = 1 WHERE id = ?`,
	)
		.bind('pkg-secret')
		.run()
	await env.APP_DB.prepare(
		`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, created_at, updated_at) VALUES (?, ?, 'package', ?, ?, ?, ?, ?)`,
	)
		.bind(
			'src-2',
			teamId,
			'pkg-secret',
			'repo-secret',
			'published-commit',
			now,
			now,
		)
		.run()
	await env.APP_DB.prepare(
		`INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type, subject_id, preset, created_by_user_id, created_at, updated_at) VALUES (?, ?, 'app', ?, 'user', ?, 'use', ?, ?, ?)`,
	)
		.bind('grant-app-only', teamId, 'pkg-secret', memberId, ownerId, now, now)
		.run()
	await env.APP_DB.prepare(
		`INSERT INTO grant_permissions (grant_id, permission) VALUES (?, 'app:execute')`,
	)
		.bind('grant-app-only')
		.run()
	const binding = await loadOrgBindingForSlug(
		env.APP_DB,
		memberId as never,
		'acme',
	)
	if (!binding) throw new Error('Missing test membership')
	const user = { mcpUser: { userId: memberId, username: 'member' } } as never
	const repositories = await loadOrgRepositoriesData({
		env,
		user,
		binding,
		query: '',
	})
	expect(repositories.packages.some((pkg) => pkg.kodyId === 'secret')).toBe(
		false,
	)
	const apps = await loadOrgAppListData({
		env,
		user,
		binding,
	})
	const ownerBinding = await loadOrgBindingForSlug(
		env.APP_DB,
		ownerId as never,
		'acme',
	)
	if (!ownerBinding) throw new Error('Missing owner membership')
	const ownerApps = await loadOrgAppListData({
		env,
		user: { mcpUser: { userId: ownerId, username: 'owner' } } as never,
		binding: ownerBinding,
	})
	expect(
		ownerApps.apps.find((pkg) => pkg.kodyId === 'secret')?.iconUrl,
	).toBeTruthy()
	const secretApp = apps.apps.find((pkg) => pkg.kodyId === 'secret')
	expect(apps.executableApps.has('secret')).toBe(true)
	expect(apps.apps.every((app) => app.hasApp)).toBe(true)
	expect(secretApp).toMatchObject({
		hasApp: true,
		canOpenDetail: false,
		iconUrl: null,
	})
	// Same enrichment `loadOrgApps` applies: app:execute without package:read
	// still gets a direct Open link, while the package detail stays closed.
	const envWithAppOrigin = {
		...env,
		PACKAGE_APP_BASE_URL: 'https://packages.isolated.test',
		APP_BASE_URL: 'https://kody.test',
	} as unknown as Env
	const library = await loadWorkspaceWork({
		env: envWithAppOrigin,
		user,
		binding,
	})
	expect(library.find((item) => item.kodyId === 'secret')).toMatchObject({
		name: 'Secret',
		readable: false,
		canOpenDetail: false,
		canShare: false,
		description: '',
		tags: [],
		iconUrl: null,
		jobCount: 0,
		webhookCount: 0,
		appHref: '/@acme/packages/secret/open',
	})
	await expect(
		resolvePackageAppLinks({
			env: envWithAppOrigin,
			username: 'acme',
			kodyId: 'secret',
			viewerMayRun: apps.executableApps.has('secret'),
			ownerUserId: teamId,
			hasPackage: true,
			hasApp: true,
		}),
	).resolves.toMatchObject({
		packageAppHref: '/@acme/packages/secret/open',
	})
	expect(secretApp?.canOpenDetail).toBe(false)
	await env.APP_DB.prepare(
		`UPDATE saved_packages SET is_private = 0 WHERE id = ?`,
	)
		.bind('pkg-secret')
		.run()
	const publicApps = await loadOrgAppListData({
		env,
		user,
		binding,
	})
	expect(
		publicApps.apps.find((pkg) => pkg.kodyId === 'secret')?.iconUrl,
	).toBeTruthy()
})
