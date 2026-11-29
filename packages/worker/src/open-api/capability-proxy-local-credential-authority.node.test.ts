// effect-migration: needs packages/worker/src/mcp/secrets/package-access.ts:implicitUserSecretReadAccessKind return the Effect from the access cache's create callback
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
/**
 * Real-boundary: CapabilityProxy (CLI execute --local) must not treat a
 * client-claimed package id as secret authority. Package identity arrives as
 * a binding the package graph signed (GHSA-5fv3-qv7j-rqf5); a bare id is
 * refused, and a valid binding still needs package:execute. A member with package:execute
 * on org package P but without secret:use / integration:use must not expand
 * org credentials by stamping P on gatewayFetch.
 */
import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import { upsertGrant } from '#worker/orgs/access-writes.ts'
import { ensureOrgsTestSchema } from '#worker/orgs/orgs-test-schema.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import * as secretService from '#mcp/secrets/service.ts'
import * as integrationCredentials from '#worker/integrations/credentials.ts'
import * as integrationPackageAccess from '#worker/integrations/package-access.ts'
import * as integrationService from '#worker/integrations/service.ts'
import { insertSavedPackage } from '#worker/package-registry/repo.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { applyAllMigrations as applyRepositoryMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import {
	LocalExecutePackageBindingError,
	signLocalExecutePackageBinding,
} from '#worker/package-runtime/local-execute-package-binding.ts'
import { runCapabilityProxyGatewayFetch } from './capability-proxy-gateway-fetch.ts'

const migrationsDirectory = new URL('../../migrations/', import.meta.url)

async function createOrgDb() {
	const sqlite = new DatabaseSync(':memory:')
	applyRepositoryMigrations(sqlite, migrationsDirectory)
	const db = createD1FromSqlite(sqlite)
	await Effect.runPromise(ensureOrgsTestSchema(db))
	return db
}

function userSecret(
	value: string,
	allowedHosts: Array<string>,
): Effect.Success<ReturnType<typeof secretService.resolveSecret>> {
	return {
		credentialId: 'cred-secret-org-echo',
		found: true,
		value,
		scope: 'user',
		allowedHosts,
		allowedPackages: [],
		placement: null,
		placementOrigin: null,
	}
}

test('local CapabilityProxy package stamp does not skip secret:use / integration:use', async () => {
	const db = await createOrgDb()
	const ownerStableId = testStableUserIdFromEmail('owner-a@example.com')
	const ownerId = ownerIdFromStored(ownerStableId)
	const memberId = testStableUserIdFromEmail('member-b@example.com')
	const now = '2026-10-10T00:00:00.000Z'
	await Effect.runPromise(
		provisionPersonalOrg(db, {
			stableUserId: ownerId,
			username: 'ownera',
			createdAt: now,
		}),
	)
	await Effect.runPromise(
		provisionPersonalOrg(db, {
			stableUserId: memberId,
			username: 'memberb',
			createdAt: now,
		}),
	)
	await db
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', ?)`,
		)
		.bind(ownerId, memberId, now)
		.run()
	const packageId = crypto.randomUUID()
	await Effect.runPromise(
		insertSavedPackage(
			db,
			{
				id: packageId,
				user_id: ownerId,
				name: '@ownera/notes',
				kody_id: 'notes',
				description: 'notes',
				tags_json: '[]',
				search_text: null,
				source_id: `source-${packageId}`,
				has_app: 0,
				has_skills: 0,
				hidden: 0,
				is_private: 1,
				created_at: now,
				updated_at: now,
			},
			null,
			{ stamp: false },
		),
	)
	await Effect.runPromise(
		upsertGrant({
			db,
			orgId: ownerId,
			resourceType: 'package',
			resourceId: packageId,
			family: 'package',
			subject: { type: 'user', id: memberId },
			preset: 'use',
			permissions: null,
			createdByUserId: ownerId,
			audit: createTestOrgAuditWriter(),
		}),
	)

	const userMeter = createInMemoryUserMeterEnv()
	const env = {
		APP_DB: db,
		...userMeter.env,
		COOKIE_SECRET: 'test-cookie-secret',
		SECRET_STORE_KEY: 'test-secret-store-key',
		// Opt out of credential-resolution audit writes (#3456).
		SENTRY_ENVIRONMENT: 'test',
	} as unknown as Env

	vi.spyOn(secretService, 'resolveSecret').mockReturnValue(
		Effect.succeed(userSecret('org-secret-value', ['example.com'])),
	)
	vi.spyOn(secretService, 'findSecretForUse').mockImplementation((input) =>
		secretService.resolveSecret(input).pipe(
			Effect.map((resolved) => {
				const { value: _value, ...found } = resolved
				return { found, readValue: () => Effect.succeed(resolved) }
			}),
		),
	)
	vi.spyOn(integrationPackageAccess, 'assertCanUseIntegration').mockReturnValue(
		Effect.succeed(undefined),
	)
	vi.spyOn(
		integrationCredentials,
		'resolveIntegrationAccessToken',
	).mockReturnValue(
		Effect.succeed({
			credentialId: 'cred-integration-org-google',
			accessToken: 'oauth-access',
		}),
	)
	vi.spyOn(integrationService, 'getJoinedIntegration').mockReturnValue(
		Effect.succeed({
			lane: 'user',
			app: { apiBaseUrl: 'https://example.com' },
			connection: { requiredHosts: ['example.com'] },
		} as never),
	)

	const memberRequest = deriveRequestContext({
		user: {
			userId: personIdFromStored(memberId),
			username: 'memberb',
		},
		source: { kind: 'mcp-oauth' },
		orgBinding: {
			org: { id: ownerId, slug: 'ownera' },
			role: 'member',
		},
	})

	const bindingFor = (id: string) =>
		signLocalExecutePackageBinding({
			env,
			packageId: id,
			subject: {
				org: ownerId,
				actor: memberRequest.actor?.userId ?? null,
			},
		})
	const packageBinding = await Effect.runPromise(bindingFor(packageId))

	const buildCtx = (request: typeof memberRequest) =>
		({
			env,
			callerContext: {
				baseUrl: 'https://example.com',
				user: {
					userId: personIdFromStored(memberId),
					email: 'member-b@example.com',
				},
				request,
				storageContext: null,
			},
			waitUntil: undefined,
		}) as never

	const secretDenied = await runEdge(
		runCapabilityProxyGatewayFetch({
			ctx: buildCtx(memberRequest),
			args: [
				{
					packageId: packageBinding,
					request: {
						url: 'https://example.com/',
						headers: {
							authorization: 'Bearer {{secret:orgEcho|scope=user}}',
						},
					},
				},
			],
		}),
	).then(
		() => null,
		(error: unknown) => error,
	)
	expect(secretDenied).toBeInstanceOf(AuthorizationError)
	expect(String(secretDenied)).toMatch(/Missing secret:use/)

	const integrationDenied = await runEdge(
		runCapabilityProxyGatewayFetch({
			ctx: buildCtx(memberRequest),
			args: [
				{
					packageId: packageBinding,
					request: {
						url: 'https://example.com/',
						headers: {
							authorization: 'Bearer {{integration-token:orgGoogle}}',
						},
					},
				},
			],
		}),
	).then(
		() => null,
		(error: unknown) => error,
	)
	expect(integrationDenied).toBeInstanceOf(AuthorizationError)
	expect(String(integrationDenied)).toMatch(/Missing integration:use/)

	// Claiming a package without package:execute still fails closed.
	const otherPackageId = crypto.randomUUID()
	await Effect.runPromise(
		insertSavedPackage(
			db,
			{
				id: otherPackageId,
				user_id: ownerId,
				name: '@ownera/other',
				kody_id: 'other',
				description: 'other',
				tags_json: '[]',
				search_text: null,
				source_id: `source-${otherPackageId}`,
				has_app: 0,
				has_skills: 0,
				hidden: 0,
				is_private: 1,
				created_at: now,
				updated_at: now,
			},
			null,
			{ stamp: false },
		),
	)
	const otherBinding = await Effect.runPromise(bindingFor(otherPackageId))
	const executeDenied = await runEdge(
		runCapabilityProxyGatewayFetch({
			ctx: buildCtx(memberRequest),
			args: [
				{
					packageId: otherBinding,
					request: {
						url: 'https://example.com/',
						headers: {
							authorization: 'Bearer {{secret:orgEcho|scope=user}}',
						},
					},
				},
			],
		}),
	).then(
		() => null,
		(error: unknown) => error,
	)
	expect(executeDenied).toBeInstanceOf(AuthorizationError)
	expect(String(executeDenied)).toMatch(/package:execute/)

	// A bare package id is not package identity, even for a package the
	// member can execute.
	for (const claimed of [packageId, otherPackageId]) {
		const rawDenied = await runEdge(
			runCapabilityProxyGatewayFetch({
				ctx: buildCtx(memberRequest),
				args: [
					{
						packageId: claimed,
						request: {
							url: 'https://example.com/',
							headers: {
								authorization: 'Bearer {{secret:orgEcho|scope=user}}',
							},
						},
					},
				],
			}),
		).then(
			() => null,
			(error: unknown) => error,
		)
		expect(rawDenied).toBeInstanceOf(LocalExecutePackageBindingError)
	}

	await expect(
		runEdge(
			runCapabilityProxyGatewayFetch({
				ctx: buildCtx(memberRequest),
				args: [
					{
						packageId: otherBinding,
						request: {
							url: 'https://example.com/',
							headers: {
								authorization: 'Bearer {{secret:orgEcho|scope=user}}',
							},
						},
					},
				],
			}),
		),
	).rejects.toThrow(/package/i)

	// After a Use grant on the secret's credential id, stamped local hop expands (ad-hoc Use, not package
	// attachment).
	await Effect.runPromise(
		upsertGrant({
			db,
			orgId: ownerId,
			resourceType: 'credential',
			resourceId: 'cred-secret-org-echo',
			family: 'secret',
			subject: { type: 'user', id: memberId },
			preset: 'use',
			permissions: null,
			createdByUserId: ownerId,
			audit: createTestOrgAuditWriter(),
		}),
	)
	// Fresh request context so compiled permissions include the new grant.
	const memberAfterGrant = deriveRequestContext({
		user: {
			userId: personIdFromStored(memberId),
			username: 'memberb',
		},
		source: { kind: 'mcp-oauth' },
		orgBinding: {
			org: { id: ownerId, slug: 'ownera' },
			role: 'member',
		},
	})
	const outbound: Array<Request> = []
	const fetchSpy = vi
		.spyOn(globalThis, 'fetch')
		.mockImplementation(async (input, init) => {
			outbound.push(new Request(input, init))
			return new Response('ok', { status: 200 })
		})
	try {
		const granted = await runEdge(
			runCapabilityProxyGatewayFetch({
				ctx: buildCtx(memberAfterGrant),
				args: [
					{
						packageId: packageBinding,
						request: {
							url: 'https://example.com/',
							headers: {
								authorization: 'Bearer {{secret:orgEcho|scope=user}}',
							},
						},
					},
				],
			}),
		)
		expect(granted.status).toBe(200)
		expect(outbound.at(-1)?.headers.get('authorization')).toBe(
			'Bearer org-secret-value',
		)
	} finally {
		fetchSpy.mockRestore()
	}
})
