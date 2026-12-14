/**
 * secretSet with `package_id` creates a package-scoped secret from execute,
 * the API, or the CLI, gated like the website: the package must belong to the
 * caller's org and the caller needs secret create permission.
 */
import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	findSecret,
	resolveSecret,
	setSecretAllowedHosts,
} from '#worker/secrets/service.ts'
import { secretListCapability } from './secret-list.ts'
import { secretSetCapability } from './secret-set.ts'

const now = '2026-11-19T00:00:00.000Z'

async function setup(role: OrgRole = 'owner') {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(
		sqlite,
		new URL('../../../../migrations/', import.meta.url),
	)
	const db = createD1FromSqlite(sqlite)
	const ownerId = testStableUserIdFromEmail('owner@example.com')!
	await db
		.prepare(
			`INSERT INTO users (id, username, email, password_hash, created_at, updated_at, stable_user_id)
			 VALUES (1, 'owneruser', 'owneruser@example.com', 'h', ?, ?, ?)`,
		)
		.bind(now, now, ownerId)
		.run()
	await provisionPersonalOrg(db, {
		stableUserId: ownerId,
		username: 'owneruser',
		createdAt: now,
	})
	const org = ownerIdFromStored(ownerId)
	const packages: Array<[id: string, userId: string, name: string]> = [
		['pkg-rooms', String(org), '@owneruser/rooms'],
		['pkg-elsewhere', 'other-org', '@other/rooms'],
	]
	for (const [id, userId, name] of packages) {
		sqlite
			.prepare(
				`INSERT INTO saved_packages (
					id, user_id, name, kody_id, description, tags_json, search_text,
					source_id, has_app, hidden, is_private, created_at, updated_at
				) VALUES (?, ?, ?, 'rooms', '', '[]', NULL, ?, 1, 0, 0, ?, ?)`,
			)
			.run(id, userId, name, `source-${id}`, now, now)
	}
	const env = {
		APP_DB: db,
		AUDIT_DB: createAuditTestDb(),
		...createInMemoryUserMeterEnv().env,
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	} as unknown as Env
	const ctx = {
		env,
		openApiPrincipal: { kind: 'mcp' } as const,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			user: {
				userId: personIdFromStored(ownerId),
				email: 'owneruser@example.com',
				displayName: 'owneruser',
				username: 'owneruser',
			},
			orgBinding: { org: { id: org, slug: 'owneruser' }, role },
		}),
	}
	return { ctx, env, org }
}

async function failure(promise: Promise<unknown>) {
	return await promise.then(
		() => {
			throw new Error('Expected secretSet to fail.')
		},
		(error: unknown) => error,
	)
}

test('secretSet with package_id outside a package run creates and updates a secret locked to that package', async () => {
	const { ctx, env, org } = await setup()
	const created = await secretSetCapability.handler(
		{
			name: 'roomsWakeKey',
			scope: 'package',
			package_id: 'pkg-rooms',
			value: 'first',
		},
		ctx,
	)
	expect(created).toMatchObject({ name: 'roomsWakeKey', scope: 'package' })
	await secretSetCapability.handler(
		{
			name: 'roomsWakeKey',
			scope: 'package',
			package_id: 'pkg-rooms',
			value: 'second',
		},
		ctx,
	)
	const inPackage = await findSecret({
		env,
		userId: org,
		name: 'roomsWakeKey',
		scope: 'package',
		storageContext: { sessionId: null, appId: null, packageId: 'pkg-rooms' },
	})
	expect(inPackage.found).toBe(true)
	const resolved = await resolveSecret({
		env,
		userId: org,
		name: 'roomsWakeKey',
		scope: 'package',
		storageContext: { sessionId: null, appId: null, packageId: 'pkg-rooms' },
	})
	expect(resolved.value).toBe('second')
	const asOrgKey = await findSecret({
		env,
		userId: org,
		name: 'roomsWakeKey',
		scope: 'user',
		storageContext: null,
	})
	expect(asOrgKey.found).toBe(false)
})

test.each([
	['user', ''],
	['package', '&scope=package&packageId=pkg-rooms'],
	['session', '&scope=session&sessionId=session-example'],
] as const)(
	'secretSet and secretList return a %s host approval URL without granting hosts',
	async (scope, scopeQuery) => {
		const { ctx } = await setup()
		const scopedCtx =
			scope === 'session'
				? {
						...ctx,
						callerContext: {
							...ctx.callerContext,
							storageContext: {
								sessionId: 'session-example',
								appId: null,
								packageId: null,
								storageId: null,
							},
						},
					}
				: ctx
		const requested_hosts = ['api.example.com', 'upload.example.com']
		const saved = await secretSetCapability.handler(
			{
				name: 'exampleKey',
				scope,
				value: 'example-test-value',
				...(scope === 'package' && { package_id: 'pkg-rooms' }),
				requested_hosts,
			},
			scopedCtx,
		)
		const listed = await secretListCapability.handler(
			{ scope, requested_hosts },
			scopedCtx,
		)
		expect(listed.secrets).toHaveLength(1)
		for (const result of [saved, listed.secrets[0]]) {
			expect(result).toMatchObject({
				allowed_hosts: [],
				host_approval_url: `https://heykody.dev/@owneruser/-/connect/secrets?name=exampleKey&hosts=api.example.com%2Cupload.example.com${scopeQuery}`,
			})
			expect(JSON.stringify(result)).not.toContain('example-test-value')
		}
	},
)

test('secret metadata explains missing hosts and can link with existing approved hosts', async () => {
	const { ctx, env, org } = await setup()
	const secret = { name: 'exampleKey', scope: 'user' } as const
	const saved = await secretSetCapability.handler(
		{ ...secret, value: 'example-test-value' },
		ctx,
	)
	const empty = await secretListCapability.handler({ scope: 'user' }, ctx)
	for (const result of [saved, empty.secrets[0]]) {
		expect(result).toMatchObject({
			host_approval_hint: expect.stringContaining('Pass requested_hosts'),
		})
		expect(result).not.toHaveProperty('host_approval_url')
	}
	await setSecretAllowedHosts({
		env,
		userId: org,
		...secret,
		allowedHosts: ['existing.example.com'],
		removedHosts: [],
		storageContext: null,
		audit: null,
	})
	const requested = await secretSetCapability.handler(
		{
			...secret,
			description: 'Example',
			requested_hosts: ['new.example.com'],
		},
		ctx,
	)
	expect(requested).toMatchObject({
		allowed_hosts: ['existing.example.com'],
		host_approval_url:
			'https://heykody.dev/@owneruser/-/connect/secrets?name=exampleKey&hosts=new.example.com',
	})
	const fallback = await secretListCapability.handler({ scope: 'user' }, ctx)
	expect(fallback.secrets[0]).toMatchObject({
		allowed_hosts: ['existing.example.com'],
		host_approval_url:
			'https://heykody.dev/@owneruser/-/connect/secrets?name=exampleKey&hosts=existing.example.com',
	})
})

test('invalid requested hosts are refused before saving the secret', async () => {
	const { ctx, env, org } = await setup()
	await expect(
		secretSetCapability.handler(
			{
				name: 'exampleKey',
				scope: 'user',
				value: 'example-test-value',
				requested_hosts: ['bad'],
			},
			ctx,
		),
	).rejects.toThrow('Supply valid hostnames')
	await expect(
		findSecret({ env, userId: org, name: 'exampleKey', scope: 'user' }),
	).resolves.toMatchObject({ found: false })
})

test('secretSet package_id must name a package in the caller org and needs scope package', async () => {
	const { ctx } = await setup()
	const elsewhere = await failure(
		secretSetCapability.handler(
			{
				name: 'roomsWakeKey',
				scope: 'package',
				package_id: 'pkg-elsewhere',
				value: 'x',
			},
			ctx,
		),
	)
	expect(elsewhere).toBeInstanceOf(McpCallerError)
	expect((elsewhere as Error).message).toBe(
		'Package "pkg-elsewhere" was not found in this org.',
	)
	const userScope = await failure(
		secretSetCapability.handler(
			{
				name: 'roomsWakeKey',
				scope: 'user',
				package_id: 'pkg-rooms',
				value: 'x',
			},
			ctx,
		),
	)
	expect((userScope as Error).message).toBe('package_id needs scope "package".')
	const noTarget = await failure(
		secretSetCapability.handler(
			{ name: 'roomsWakeKey', scope: 'package', value: 'x' },
			ctx,
		),
	)
	expect((noTarget as Error).message).toContain('Pass `package_id`')
})

test('secretSet package_id needs the same secret create permission as the website', async () => {
	const { ctx } = await setup('billing')
	const denied = await failure(
		secretSetCapability.handler(
			{
				name: 'roomsWakeKey',
				scope: 'package',
				package_id: 'pkg-rooms',
				value: 'x',
			},
			ctx,
		),
	)
	expect((denied as Error).message).toMatch(/Missing secret:(write|create)/)
})
