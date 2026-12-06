import { DatabaseSync } from 'node:sqlite'
import { permissionsForCreator } from '@kody-internal/shared/grant-presets.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import type { McpRegistrationAgent } from '#mcp/mcp-registration-agent.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	addOrgMember,
	createOrg,
	upsertGrant,
} from '#worker/orgs/access-writes.ts'
import { insertSavedPackage } from '#worker/package-registry/repo.ts'
import { createProfile, type ProfilesCaller } from '#worker/profiles/service.ts'
import { insertEntitySource } from '#worker/repo/entity-sources.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { provisionPersonalOrgForSqliteUser } from '#worker/test-support/personal-org-seed.ts'
import { insertFixtureGrant } from '#worker/test-support/resource-grant-fixture.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'

// Source files live in Artifacts; this fake stands in for that store, not for
// any access decision.
vi.mock('#worker/package-registry/source.ts', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	loadPackageSourceBySourceId: async () => ({
		manifest: {
			name: '@rocket-co/pkg',
			exports: { '.': './index.ts' },
			kody: { id: 'pkg', description: 'pkg' },
		},
		files: { 'index.ts': 'export const secretSauce = 42\n' },
		source: { published_commit: 'commit-1' },
	}),
}))

const { resolveEntityDetail } = await import('./search-detail.ts')

const notFound = 'Saved package not found for this user.'

const migrationsDirectory = new URL('../../../migrations/', import.meta.url)

async function insertPackage(db: D1Database, orgId: string, leaf: string) {
	const packageId = crypto.randomUUID()
	const sourceId = crypto.randomUUID()
	const now = '2026-12-01T00:00:00.000Z'
	await insertSavedPackage(
		db,
		{
			id: packageId,
			user_id: ownerIdFromStored(orgId),
			name: `@rocket-co/${leaf}`,
			kody_id: leaf,
			description: `${leaf} for @rocket-co`,
			tags_json: '[]',
			search_text: null,
			source_id: sourceId,
			has_app: 0,
			has_skills: 0,
			hidden: 0,
			is_private: 1,
		},
		null,
		{ stamp: false },
	)
	await insertEntitySource(db, {
		id: sourceId,
		user_id: ownerIdFromStored(orgId),
		entity_kind: 'package',
		entity_id: packageId,
		repo_id: `package-${packageId}`,
		published_commit: 'commit-1',
		indexed_commit: 'commit-1',
		manifest_path: 'package.json',
		source_root: '/',
		last_external_check_at: null,
		external_check_until: null,
		created_at: now,
		updated_at: now,
	})
	return packageId
}

/** `@rocket-co`, owned by kent, holds packages alpha and bravo. */
async function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, migrationsDirectory)
	const db = createD1FromSqlite(sqlite)
	const env = {
		APP_DB: db,
		COOKIE_SECRET: 'test-cookie-secret',
	} as unknown as Env
	const seedPerson = async (username: string) => {
		const id = testStableUserIdFromEmail(`${username}@example.com`)
		sqlite
			.prepare(
				`INSERT INTO users (username, email, password_hash, stable_user_id)
				 VALUES (?, ?, 'hash', ?)`,
			)
			.run(username, `${username}@example.com`, id)
		await provisionPersonalOrgForSqliteUser(sqlite, {
			stableUserId: id,
			username,
		})
		return id
	}
	const kentId = await seedPerson('kentcdodds')
	const memberId = await seedPerson('teammate')
	const audit = createTestOrgAuditWriter({ actorUserId: kentId })
	const org = await createOrg({
		db,
		env: {} as Env,
		slug: 'rocket-co',
		createdByUserId: kentId,
		audit,
	})
	const orgId = org.id as string
	const alpha = await insertPackage(db, orgId, 'alpha')
	const bravo = await insertPackage(db, orgId, 'bravo')
	for (const resourceId of [alpha, bravo]) {
		insertFixtureGrant(sqlite, {
			orgId,
			personId: kentId,
			resourceType: 'package',
			resourceId,
			permissions: permissionsForCreator('package'),
		})
	}
	return { db, env, kentId, memberId, orgId, alpha, bravo, audit }
}

function search(
	env: Env,
	input: {
		personId: string
		username: string
		orgId: string
		role: OrgRole
		profileId?: string
	},
) {
	const callerContext = createMcpCallerContext({
		source: input.profileId
			? { kind: 'api-token', tokenId: 'tok_profile' }
			: { kind: 'mcp-oauth' },
		baseUrl: 'https://heykody.dev',
		executionOrigin: 'interactive',
		user: {
			userId: personIdFromStored(input.personId),
			email: `${input.username}@example.com`,
			displayName: input.username,
			username: input.username,
		},
		orgBinding: {
			org: { id: ownerIdFromStored(input.orgId), slug: 'rocket-co' },
			role: input.role,
		},
		...(input.profileId
			? { profileId: input.profileId, profileChain: [input.profileId] }
			: {}),
	})
	const agent = {
		getEnv: () => env,
		getCallerContext: () => callerContext,
	} as unknown as McpRegistrationAgent
	return (entity: string) =>
		resolveEntityDetail({
			agent,
			callerContext,
			userId: ownerIdFromStored(input.orgId),
			username: 'rocket-co',
			entity,
			searchRows: {
				packageRows: [],
				userSecretRows: [],
				userIntegrationRows: [],
				registry: { capabilitySpecs: {} },
				warnings: [],
			} as never,
		})
}

async function rejection(promise: Promise<unknown>) {
	return await promise.then(
		() => null,
		(thrown: unknown) => thrown,
	)
}

async function profileGrantedAlpha(permissions: Array<OrgPermission>) {
	const fixture = await setup()
	const { env, kentId, orgId, alpha } = fixture
	const request = createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://heykody.dev',
		user: {
			userId: personIdFromStored(kentId),
			email: 'kentcdodds@example.com',
			displayName: 'kentcdodds',
		},
		orgBinding: {
			org: { id: ownerIdFromStored(orgId), slug: 'rocket-co' },
			role: 'owner',
		},
	}).request!
	const caller = {
		env,
		request,
		orgId,
		actor: { userId: kentId, profileId: null, isOwner: true },
		holds: () => true,
	} as unknown as ProfilesCaller
	const profile = await createProfile(caller, {
		name: 'alpha-only',
		grants: [
			{ resourceType: 'org', resourceId: orgId, permissions: ['search:read'] },
			{ resourceType: 'package', resourceId: alpha, permissions },
		],
	})
	return {
		...fixture,
		resolve: search(env, {
			personId: kentId,
			username: 'kentcdodds',
			orgId,
			role: 'owner',
			profileId: profile.id,
		}),
	}
}

test('a profile reads source of the package it was granted and is refused every other package', async () => {
	const { alpha, bravo, resolve } = await profileGrantedAlpha([
		'package:read',
		'package:execute',
	])
	expect(await resolve(`package:${alpha}#index.ts`)).toMatchObject({
		type: 'package',
		files: { 'index.ts': expect.stringContaining('secretSauce') },
	})
	for (const ref of [
		`package:${bravo}#index.ts`,
		`package:${bravo}#package.json`,
		`package:${bravo}#.`,
		`package:${bravo}`,
		'package:bravo#index.ts',
		'package:@rocket-co/bravo#.',
	]) {
		const denied = await rejection(resolve(ref))
		expect(denied, ref).toBeInstanceOf(McpCallerError)
		expect(denied, ref).toMatchObject({ message: notFound })
	}
})

test('an ungranted package is indistinguishable from a missing one', async () => {
	const { bravo, resolve } = await profileGrantedAlpha(['package:read'])
	const shape = (error: unknown) =>
		error instanceof Error
			? { type: error.constructor, ...error, message: error.message }
			: error
	for (const [denied, missing] of [
		[`package:${bravo}#index.ts`, `package:${crypto.randomUUID()}#index.ts`],
		['package:bravo', 'package:charlie'],
		['package:@rocket-co/bravo#.', 'package:@rocket-co/charlie#.'],
	] as const) {
		const deniedError = await rejection(resolve(denied))
		expect(deniedError, denied).toBeInstanceOf(McpCallerError)
		expect(shape(deniedError), denied).toEqual(
			shape(await rejection(resolve(missing))),
		)
	}
})

test('an execute-only profile grant does not reveal package source or contracts', async () => {
	const { alpha, resolve } = await profileGrantedAlpha(['package:execute'])
	expect(await rejection(resolve(`package:${alpha}#index.ts`))).toMatchObject({
		message: notFound,
	})
})

test('an org member granted one package cannot read the source of another', async () => {
	const { env, db, kentId, memberId, orgId, alpha, bravo, audit } =
		await setup()
	await addOrgMember({
		db,
		orgId,
		userId: memberId,
		role: 'member',
		invitedByUserId: kentId,
		audit,
	})
	await upsertGrant({
		db,
		orgId,
		resourceType: 'package',
		resourceId: alpha,
		subject: { type: 'user', id: memberId },
		preset: 'use',
		permissions: null,
		createdByUserId: kentId,
		audit,
	})
	const resolve = search(env, {
		personId: memberId,
		username: 'teammate',
		orgId,
		role: 'member',
	})
	expect(await resolve(`package:${alpha}#index.ts`)).toMatchObject({
		type: 'package',
	})
	expect(await rejection(resolve(`package:${bravo}#index.ts`))).toMatchObject({
		message: notFound,
	})
})
