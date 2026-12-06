import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import {
	apiTokenLifetimeAliases,
	mintApiToken,
} from '#worker/api-tokens/service.ts'
import { runWithRequestPermissions } from '#worker/authorization/authorize.ts'
import { collectPackageStorageGrantIds } from '#mcp/run-kody-registry.ts'
import { insertSavedPackage } from '#worker/package-registry/repo.ts'
import { applyAllMigrations as applyRepositoryMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	insertFixtureGrant,
	insertFixtureOrg,
} from '#worker/test-support/resource-grant-fixture.ts'
import { sessionRequestContext } from '#worker/test-support/request-context.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import {
	missingSavedPackageAdvice,
	resolveSavedPackageImport,
	SavedPackageNotFoundError,
} from './package-import-resolution.ts'

const migrationsDirectory = new URL('../../migrations/', import.meta.url)

function createHarness() {
	const sqlite = new DatabaseSync(':memory:')
	applyRepositoryMigrations(sqlite, migrationsDirectory)
	return { db: createD1FromSqlite(sqlite), sqlite }
}

async function seedPackage(
	db: D1Database,
	input: {
		userId: string
		name: string
		kodyId: string
		hidden?: boolean
		isPrivate?: boolean
	},
) {
	const id = crypto.randomUUID()
	await insertSavedPackage(db, {
		id,
		user_id: ownerIdFromStored(input.userId),
		name: input.name,
		kody_id: input.kodyId,
		description: `${input.name} test package`,
		tags_json: '[]',
		search_text: null,
		source_id: `source-${id}`,
		has_app: 0,
		has_skills: 0,
		hidden: input.hidden ? 1 : 0,
		is_private: input.isPrivate ? 1 : 0,
	})
	return id
}

function resolve(db: D1Database, userId: string, specifier: string) {
	return resolveSavedPackageImport({ db, userId, specifier })
}

test("resolveSavedPackageImport resolves only the caller's own org packages", async () => {
	const { db } = createHarness()
	const ownId = await seedPackage(db, {
		userId: ownerIdFromStored('caller-user'),
		name: '@caller/github',
		kodyId: 'github',
	})
	await seedPackage(db, {
		userId: ownerIdFromStored('kody-org'),
		name: '@kody/github',
		kodyId: 'github',
	})
	await seedPackage(db, {
		userId: ownerIdFromStored('someone-else'),
		name: '@someoneelse/tools',
		kodyId: 'tools',
	})

	const own = await resolve(db, 'caller-user', 'kody:@caller/github/issues')
	expect(own?.row.id).toBe(ownId)
	for (const specifier of [
		'kody:@kody/github/issues',
		'kody:@someoneelse/tools',
	]) {
		await expect(resolve(db, 'caller-user', specifier)).resolves.toBeNull()
	}
})

test('a missing import gets advice for its cause: own scope vs another org', async () => {
	const { db } = createHarness()
	const orgId = ownerIdFromStored('caller-user')
	const env = { APP_DB: db } as Env
	await provisionPersonalOrg(db, { stableUserId: orgId, username: 'caller' })

	const ownScope = await missingSavedPackageAdvice({
		env,
		orgId,
		packageName: '@caller/other',
	})
	expect(ownScope).toBe(
		'No package by that name is saved in @caller: check the name, or save it there first.',
	)
	expect(ownScope).not.toContain('communityFork')
	await expect(
		missingSavedPackageAdvice({ env, orgId, packageName: '@kody/github' }),
	).resolves.toContain('communityFork it into this org')
	expect(new SavedPackageNotFoundError('@caller/other', ownScope).message).toBe(
		`Saved package "@caller/other" was not found in this org. ${ownScope}`,
	)
})

test('only callers with access to a private package see its owning org, without resolving it across orgs', async () => {
	const { db } = createHarness()
	const env = { APP_DB: db } as Env
	const ownerId = ownerIdFromStored('package-owner')
	const callerId = ownerIdFromStored('caller-user')
	const otherId = ownerIdFromStored('other-user')
	await provisionPersonalOrg(db, { stableUserId: ownerId, username: 'owner' })
	await provisionPersonalOrg(db, { stableUserId: callerId, username: 'caller' })
	await provisionPersonalOrg(db, { stableUserId: otherId, username: 'other' })
	await db
		.prepare(
			"INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, 'admin', CURRENT_TIMESTAMP)",
		)
		.bind(ownerId, callerId)
		.run()
	const packageName = '@owner/notes'
	await seedPackage(db, {
		userId: ownerId,
		name: packageName,
		kodyId: 'notes',
		isPrivate: true,
	})
	const advice = (actorId: string, name = packageName) =>
		runWithRequestPermissions(
			{ env, request: sessionRequestContext(actorId) },
			async () => {
				expect(await resolve(db, actorId, `kody:${name}/read`)).toBeNull()
				return missingSavedPackageAdvice({
					env,
					orgId: actorId,
					packageName: name,
				})
			},
		)
	const visible = await advice(callerId)
	expect(visible).toContain('Run with --org owner (or set KODY_ORG=owner)')
	expect(visible).toContain('MCP connection for org "owner"')
	const missing = await advice(callerId, '@owner/nonexistent')
	expect(missing).toContain('--org <slug>')
	expect(await advice(otherId)).toBe(missing)

	const tokenAdvice = async (
		orgBinding: 'org' | 'user',
		scopes: Array<'package:read' | 'package:execute'>,
	) => {
		const token = await mintApiToken({
			db,
			userId: callerId,
			name: `${orgBinding} token`,
			orgBinding,
			scopes,
			idleTtlSeconds: apiTokenLifetimeAliases.short.idleTtlSeconds,
			maxLifetimeSeconds: apiTokenLifetimeAliases.short.maxLifetimeSeconds,
			createdVia: 'api',
		})
		const request = sessionRequestContext(callerId)
		return runWithRequestPermissions(
			{
				env,
				request: {
					...request,
					credential: {
						...request.credential,
						kind: 'api-token',
						id: token.id,
						scopes: token.scopes,
					},
				},
			},
			() => missingSavedPackageAdvice({ env, orgId: callerId, packageName }),
		)
	}
	expect(await tokenAdvice('user', ['package:execute'])).toBe(visible)
	expect(await tokenAdvice('user', ['package:read'])).toContain(
		'This package is saved in org "owner", but you need package:execute access there to import it.',
	)
	expect(await tokenAdvice('org', ['package:read'])).toBe(missing)
})

test("an import resolved under another org's storage is wrong_org for the bound request", async () => {
	const { db, sqlite } = createHarness()
	const packageId = await seedPackage(db, {
		userId: ownerIdFromStored('caller-user'),
		name: '@caller/notes',
		kodyId: 'notes',
	})
	insertFixtureOrg(sqlite, 'caller-user')
	insertFixtureGrant(sqlite, {
		orgId: 'caller-user',
		personId: 'caller-user',
		resourceType: 'package',
		resourceId: packageId,
		permissions: ['package:execute'],
	})
	await seedPackage(db, {
		userId: ownerIdFromStored('other-org'),
		name: '@other/notes',
		kodyId: 'notes',
	})
	const env = { APP_DB: db } as Env
	const request = sessionRequestContext('caller-user')

	const [own, foreign] = await runWithRequestPermissions(
		{ env, request },
		async () =>
			await Promise.all([
				resolve(db, 'caller-user', 'kody:@caller/notes'),
				resolve(db, 'other-org', 'kody:@other/notes'),
			]),
	)
	expect(own?.row.name).toBe('@caller/notes')
	expect(foreign).toBeNull()
})

test('every bundle dependency id joins the packageStorage grant set', () => {
	const granted = collectPackageStorageGrantIds({
		packageContext: { packageId: 'own-package-id', kodyId: 'own' } as never,
		dependencies: [
			{
				sourceId: 's1',
				publishedCommit: 'c1',
				kodyId: 'dep',
				packageId: 'own-dep-id',
			},
			{
				sourceId: 's2',
				publishedCommit: 'c2',
				kodyId: 'nested',
				packageId: 'transitive-dep-id',
				transitive: true,
			},
		],
		dynamicDependencyPackageIds: ['dynamic-dep-id'],
	})
	expect([...granted].sort()).toEqual([
		'dynamic-dep-id',
		'own-dep-id',
		'own-package-id',
		'transitive-dep-id',
	])
})
