import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, test, vi } from 'vitest'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	createIssuer,
	createTrustRule,
	deleteIssuer,
	listIssuers,
	listTrustRules,
	maxCustomIssuersPerOrg,
	updateTrustRule,
	type CiOidcCaller,
} from './service.ts'

vi.mock('./notices.ts', () => ({
	notifyOwnersOfCiOidcTrust: vi.fn(async () => ({
		recipients: 0,
		delivered: 0,
	})),
}))

const customIssuer = 'https://ci.example.com'

afterEach(() => {
	vi.unstubAllGlobals()
})

function stubIssuerFetch() {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string | URL | Request) => {
			const url = String(input instanceof Request ? input.url : input)
			if (url.endsWith('/.well-known/openid-configuration')) {
				const issuer = url.replace('/.well-known/openid-configuration', '')
				return Response.json({ issuer, jwks_uri: `${issuer}/jwks` })
			}
			if (url.endsWith('/jwks')) {
				return Response.json({
					keys: [
						{
							kty: 'EC',
							crv: 'P-256',
							x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU',
							y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0',
							kid: 'k1',
						},
					],
				})
			}
			throw new Error(`unexpected fetch ${url}`)
		}),
	)
}

function setup() {
	const sqlite = new DatabaseSync(':memory:', {
		enableForeignKeyConstraints: false,
	})
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const audit = createAuditTestDb()
	const at = '2026-12-01T00:00:00.000Z'
	sqlite
		.prepare(
			`INSERT INTO profiles (id, org_id, owner_kind, acting_user_id, parent_profile_id, name, depth, created_by_user_id, created_at, updated_at)
			 VALUES ('prf_mine', 'org_acme', 'person', 'user_ada', NULL, 'release-bot', 1, 'user_ada', ?, ?),
			        ('prf_theirs', 'org_acme', 'person', 'user_gus', NULL, 'other-bot', 1, 'user_gus', ?, ?)`,
		)
		.run(at, at, at, at)
	const callerFor = (
		input: {
			userId?: string
			profileId?: string | null
			scopes?: Array<string>
		} = {},
	): CiOidcCaller => ({
		env: { APP_DB: db, AUDIT_DB: audit } as unknown as Env,
		request: {
			org: { id: 'org_acme', slug: 'acme' },
			actor: { userId: input.userId ?? 'user_ada' },
			credential: {
				kind: 'session',
				id: null,
				profileId: input.profileId ?? null,
				...(input.scopes ? { scopes: input.scopes } : {}),
			},
		} as unknown as RequestContext,
		waitUntil: () => {},
	})
	const auditActions = async () =>
		(
			await audit
				.prepare(`SELECT action FROM org_audit_events ORDER BY created_at`)
				.all<{ action: string }>()
		).results.map((row) => row.action)
	return { sqlite, callerFor, auditActions }
}

const identity = [
	{ claim: 'repository_id', op: 'equals' as const, value: '1001' },
	{ claim: 'ref', op: 'equals' as const, value: 'refs/heads/main' },
]

test('lists the built-in GitHub issuer for every org', async () => {
	const { callerFor } = setup()
	const issuers = await listIssuers(callerFor())
	expect(issuers).toEqual([
		expect.objectContaining({
			id: 'github-actions',
			kind: 'builtin',
			issuer_url: 'https://token.actions.githubusercontent.com',
		}),
	])
})

test('a scoped credential cannot put scopes it lacks on a trust rule', async () => {
	const { callerFor } = setup()
	await expect(
		createTrustRule(callerFor({ scopes: ['profile:manage'] }), {
			profile_id: 'prf_mine',
			issuer: 'github-actions',
			conditions: identity,
			scopes: ['org:execute'],
		}),
	).rejects.toMatchObject({ status: 403, code: 'insufficient_scope' })
	await expect(
		createTrustRule(callerFor({ scopes: ['profile:manage', 'org:execute'] }), {
			profile_id: 'prf_mine',
			issuer: 'github-actions',
			conditions: identity,
			scopes: ['org:execute'],
		}),
	).resolves.toMatchObject({ scopes: ['org:execute'] })
})

test('a trust rule needs an identity claim, and defaults to 15 minutes', async () => {
	const { callerFor, auditActions } = setup()
	await expect(
		createTrustRule(callerFor(), {
			profile_id: 'prf_mine',
			issuer: 'github-actions',
			conditions: [{ claim: 'ref', op: 'equals', value: 'refs/heads/main' }],
			scopes: ['org:execute'],
		}),
	).rejects.toMatchObject({ status: 400 })
	const rule = await createTrustRule(callerFor(), {
		profile_id: 'prf_mine',
		issuer: 'github-actions',
		conditions: identity,
		scopes: ['org:execute'],
	})
	expect(rule).toMatchObject({
		profile_id: 'prf_mine',
		token_lifetime_seconds: 900,
		conditions: identity,
	})
	await expect(
		updateTrustRule(callerFor(), {
			rule_id: rule.id,
			token_lifetime_seconds: 6 * 60 * 60 + 1,
		}),
	).rejects.toMatchObject({ status: 400 })
	expect(
		await updateTrustRule(callerFor(), {
			rule_id: rule.id,
			token_lifetime_seconds: 6 * 60 * 60,
		}),
	).toMatchObject({ token_lifetime_seconds: 21_600 })
	expect(
		await listTrustRules(callerFor(), { profile_id: 'prf_mine' }),
	).toHaveLength(1)
	expect(await auditActions()).toEqual(
		expect.arrayContaining([expect.stringMatching(/oidc/)]),
	)
})

test('only someone who can mint for the profile can add its rules', async () => {
	const { callerFor } = setup()
	await expect(
		createTrustRule(callerFor(), {
			profile_id: 'prf_theirs',
			issuer: 'github-actions',
			conditions: identity,
			scopes: ['org:execute'],
		}),
	).rejects.toMatchObject({ status: 404 })
	await expect(
		createTrustRule(callerFor({ profileId: 'prf_other' }), {
			profile_id: 'prf_mine',
			issuer: 'github-actions',
			conditions: identity,
			scopes: ['org:execute'],
		}),
	).rejects.toMatchObject({ status: 403 })
})

test('custom issuers: labeled custom, no built-in URLs, https and public only, capped per org', async () => {
	stubIssuerFetch()
	const { callerFor } = setup()
	await expect(
		createIssuer(callerFor(), {
			issuer_url: 'https://token.actions.githubusercontent.com/',
			label: 'Fake GitHub',
		}),
	).rejects.toMatchObject({ status: 400 })
	for (const url of [
		'http://ci.example.com',
		'https://127.0.0.1',
		'https://10.0.0.5',
		'https://localhost',
	]) {
		await expect(
			createIssuer(callerFor(), { issuer_url: url, label: 'Bad' }),
		).rejects.toMatchObject({ status: 400 })
	}
	const issuer = await createIssuer(callerFor(), {
		issuer_url: customIssuer,
		label: 'Example CI',
		preset: 'gitlab',
	})
	expect(issuer).toMatchObject({
		kind: 'custom',
		issuer_url: customIssuer,
		label: expect.stringContaining('custom'),
	})
	await expect(
		createIssuer(callerFor(), { issuer_url: customIssuer, label: 'Again' }),
	).rejects.toMatchObject({ status: 400 })
	for (let i = 1; i < maxCustomIssuersPerOrg; i += 1) {
		await createIssuer(callerFor(), {
			issuer_url: `https://ci${String(i)}.example.com`,
			label: `CI ${String(i)}`,
		})
	}
	await expect(
		createIssuer(callerFor(), {
			issuer_url: 'https://one-too-many.example.com',
			label: 'Over',
		}),
	).rejects.toMatchObject({ status: 409 })

	const rule = await createTrustRule(callerFor(), {
		profile_id: 'prf_mine',
		issuer: issuer.id,
		conditions: [{ claim: 'project_id', op: 'equals', value: '42' }],
		scopes: ['org:execute'],
	})
	expect(rule.issuer).toMatchObject({ id: issuer.id, kind: 'custom' })
	await expect(
		deleteIssuer(callerFor(), { issuer_id: issuer.id }),
	).rejects.toMatchObject({ status: 409 })
})
