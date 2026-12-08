import { DatabaseSync } from 'node:sqlite'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { jwkThumbprint, type Jwk } from '#worker/oidc-external/jwt.ts'
import {
	exchangeCiOidcToken,
	jwtSubjectTokenType,
	tokenExchangeGrantType,
} from './exchange.ts'

vi.mock('./flag.ts', () => ({
	isCiOidcExchangeEnabledFor: vi.fn(async () => true),
}))

const github = 'https://token.actions.githubusercontent.com'
const jwksUri = `${github}/.well-known/jwks`
const appOrigin = 'https://kody.codes'
const audience = `${appOrigin}/@ada`
const nowMs = Date.parse('2026-12-07T12:00:00.000Z')
const nowSeconds = nowMs / 1000

type SigningKey = { kid: string; privateKey: CryptoKey; publicJwk: JsonWebKey }

async function rsaKey(kid: string): Promise<SigningKey> {
	const pair = (await crypto.subtle.generateKey(
		{
			name: 'RSASSA-PKCS1-v1_5',
			modulusLength: 2048,
			publicExponent: new Uint8Array([1, 0, 1]),
			hash: 'SHA-256',
		},
		true,
		['sign', 'verify'],
	)) as CryptoKeyPair
	return {
		kid,
		privateKey: pair.privateKey,
		publicJwk: await crypto.subtle.exportKey('jwk', pair.publicKey),
	}
}

function base64Url(bytes: Uint8Array | string) {
	const data =
		typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes
	let binary = ''
	for (const byte of data) binary += String.fromCharCode(byte)
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function signJwt(key: SigningKey, claims: Record<string, unknown>) {
	const signingInput = `${base64Url(JSON.stringify({ alg: 'RS256', kid: key.kid, typ: 'JWT' }))}.${base64Url(JSON.stringify(claims))}`
	const signature = await crypto.subtle.sign(
		{ name: 'RSASSA-PKCS1-v1_5' },
		key.privateKey,
		new TextEncoder().encode(signingInput),
	)
	return `${signingInput}.${base64Url(new Uint8Array(signature))}`
}

const signingKey = await rsaKey('gh-1')
const impostorKey = await rsaKey('gh-1')
const customIssuer = 'https://ci.example.com'
const customJwksUri = `${customIssuer}/jwks`
const pinnedKey = await rsaKey('ci-pinned')
const unpinnedKey = await rsaKey('ci-unpinned')

let jtiCounter = 0
function githubClaims(overrides: Record<string, unknown> = {}) {
	jtiCounter += 1
	return {
		iss: github,
		aud: audience,
		iat: nowSeconds - 10,
		nbf: nowSeconds - 10,
		exp: nowSeconds + 300,
		jti: `jti-${String(jtiCounter)}`,
		sub: 'repo:example/app:ref:refs/heads/main',
		repository_id: '1001',
		repository_owner_id: '2002',
		ref: 'refs/heads/main',
		event_name: 'push',
		run_id: '777',
		...overrides,
	}
}

beforeEach(() => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string | URL | Request) => {
			const url = String(input instanceof Request ? input.url : input)
			if (url === `${github}/.well-known/openid-configuration`) {
				return Response.json({ issuer: github, jwks_uri: jwksUri })
			}
			if (url === jwksUri) {
				return Response.json({
					keys: [{ ...signingKey.publicJwk, kid: signingKey.kid, use: 'sig' }],
				})
			}
			if (url === `${customIssuer}/.well-known/openid-configuration`) {
				return Response.json({ issuer: customIssuer, jwks_uri: customJwksUri })
			}
			if (url === customJwksUri) {
				return Response.json({
					keys: [pinnedKey, unpinnedKey].map((key) => ({
						...key.publicJwk,
						kid: key.kid,
						use: 'sig',
					})),
				})
			}
			throw new Error(`unexpected fetch ${url}`)
		}),
	)
})

afterEach(() => {
	vi.unstubAllGlobals()
})

async function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const audit = createAuditTestDb()
	const userId = testStableUserIdFromEmail('ada@example.com')
	await provisionPersonalOrg(db, {
		stableUserId: userId,
		username: 'ada',
		createdAt: new Date(nowMs).toISOString(),
	})
	const at = new Date(nowMs - 60_000).toISOString()
	sqlite
		.prepare(
			`INSERT INTO profiles (id, org_id, owner_kind, acting_user_id, parent_profile_id, name, depth, created_by_user_id, created_at, updated_at)
			 VALUES ('prf_release', ?, 'person', ?, NULL, 'release-bot', 1, ?, ?, ?)`,
		)
		.run(userId, userId, userId, at, at)
	sqlite
		.prepare(
			`INSERT INTO profile_oidc_trust_rules (id, org_id, profile_id, issuer_ref, description, conditions_json, token_lifetime_seconds, scopes_json, created_by_user_id, created_at, updated_at)
			 VALUES ('oidctr_main', ?, 'prf_release', 'builtin:github-actions', '', ?, 900, '["org:execute"]', ?, ?, ?)`,
		)
		.run(
			userId,
			JSON.stringify([
				{ claim: 'repository_id', op: 'equals', value: '1001' },
				{ claim: 'repository_owner_id', op: 'equals', value: '2002' },
				{ claim: 'ref', op: 'equals', value: 'refs/heads/main' },
			]),
			userId,
			at,
			at,
		)
	const pending: Array<Promise<unknown>> = []
	const exchange = async (token: string, profile = 'release-bot') =>
		await exchangeCiOidcToken({
			env: {
				APP_DB: db,
				AUDIT_DB: audit,
				USER_METER: createInMemoryUserMeterEnv().env.USER_METER,
			} as unknown as Env,
			appOrigin,
			params: {
				grant_type: tokenExchangeGrantType,
				subject_token: token,
				subject_token_type: jwtSubjectTokenType,
				org: 'ada',
				profile,
			},
			waitUntil: (promise) => {
				pending.push(promise)
			},
			nowMs,
		})
	const auditRows = async () =>
		(
			await audit
				.prepare(
					`SELECT action, resource_id, details_json FROM org_audit_events ORDER BY created_at`,
				)
				.all<{ action: string; resource_id: string; details_json: string }>()
		).results.map((row) => ({
			action: row.action,
			resource_id: row.resource_id,
			details: JSON.parse(row.details_json) as Record<string, unknown>,
		}))
	return { sqlite, userId, exchange, pending, auditRows }
}

function reasonOf(error: unknown) {
	return (error as { details?: { reason?: string } }).details?.reason
}

async function refusal(promise: Promise<unknown>) {
	try {
		await promise
	} catch (error) {
		return {
			status: (error as { status?: number }).status,
			reason: reasonOf(error),
		}
	}
	throw new Error('expected the exchange to be refused')
}

test('a matching GitHub token becomes a short-lived token bound to the profile', async () => {
	const { sqlite, exchange, userId, auditRows } = await setup()
	const { output, actingUserId } = await exchange(
		await signJwt(signingKey, githubClaims()),
	)
	expect(actingUserId).toBe(userId)
	expect(output).toMatchObject({
		token_type: 'Bearer',
		issued_token_type: 'urn:ietf:params:oauth:token-type:access_token',
		expires_in: 900,
		scopes: ['org:execute'],
		profile: { id: 'prf_release', name: 'release-bot' },
		org: { slug: 'ada' },
		audience,
	})
	expect(output.access_token).toMatch(/^kody_at_/)
	const row = sqlite
		.prepare(
			`SELECT profile_id, created_via, org_id FROM api_tokens WHERE id = ?`,
		)
		.get(output.token_id) as Record<string, string>
	expect(row).toEqual({
		profile_id: 'prf_release',
		created_via: 'oidc-exchange',
		org_id: userId,
	})
	const rule = sqlite
		.prepare(
			`SELECT last_used_at FROM profile_oidc_trust_rules WHERE id = 'oidctr_main'`,
		)
		.get() as { last_used_at: string | null }
	expect(rule.last_used_at).not.toBeNull()
	expect(await auditRows()).toEqual([
		{
			action: 'profile_oidc_token.exchanged',
			resource_id: 'prf_release',
			details: expect.objectContaining({
				rule_id: 'oidctr_main',
				token_id: output.token_id,
				issuer_url: github,
				run_id: '777',
				claims: expect.objectContaining({
					repository_id: '1001',
					ref: 'refs/heads/main',
				}),
			}),
		},
	])
})

test('the profile id works as well as its name', async () => {
	const { exchange } = await setup()
	const { output } = await exchange(
		await signJwt(signingKey, githubClaims()),
		'prf_release',
	)
	expect(output.profile.id).toBe('prf_release')
})

test('a token can be exchanged once', async () => {
	const { exchange, auditRows } = await setup()
	const token = await signJwt(signingKey, githubClaims())
	await exchange(token)
	expect(await refusal(exchange(token))).toEqual({
		status: 401,
		reason: 'replayed',
	})
	expect((await auditRows()).map((row) => row.action)).toEqual([
		'profile_oidc_token.exchanged',
		'profile_oidc_token.refused',
	])
})

test('refuses tokens that fail a check', async () => {
	const { exchange } = await setup()
	const signed =
		(overrides: Record<string, unknown> = {}) =>
		async () =>
			await signJwt(signingKey, githubClaims(overrides))
	const cases: Array<[string, () => Promise<string>, string?]> = [
		['wrong_audience', signed({ aud: 'https://kody.codes' })],
		['wrong_audience', signed({ aud: 'https://kody.codes/@someone-else' })],
		['no_matching_rule', signed({ repository_id: '9999' })],
		['no_matching_rule', signed({ ref: 'refs/heads/feature' })],
		['refused_by_issuer_policy', signed({ event_name: 'pull_request' })],
		['refused_by_issuer_policy', signed({ event_name: 'pull_request_target' })],
		[
			'invalid_signature',
			async () => await signJwt(impostorKey, githubClaims()),
		],
		['unknown_issuer', signed({ iss: 'https://ci.example.test' })],
		['expired', signed({ iat: nowSeconds - 900, exp: nowSeconds - 300 })],
		['lifetime_too_long', signed({ exp: nowSeconds + 86_400 })],
		['missing_jti', signed({ jti: undefined })],
		['malformed_token', async () => 'not-a-jwt'],
		['unknown_org_or_profile', signed(), 'missing-bot'],
	]
	for (const [reason, token, profile] of cases) {
		expect({
			reason,
			got: await refusal(exchange(await token(), profile)),
		}).toEqual({
			reason,
			got: { status: 401, reason },
		})
	}
})

test('a revoked profile cannot exchange', async () => {
	const { sqlite, exchange } = await setup()
	sqlite
		.prepare(
			`UPDATE profiles SET revoked_at = ?, revoked_by_user_id = created_by_user_id WHERE id = 'prf_release'`,
		)
		.run(new Date(nowMs - 1000).toISOString())
	expect(
		await refusal(
			exchange(await signJwt(signingKey, githubClaims()), 'prf_release'),
		),
	).toEqual({ status: 401, reason: 'profile_inactive' })
})

test('a refused pull request does not burn the token id', async () => {
	const { sqlite, exchange } = await setup()
	await refusal(
		exchange(
			await signJwt(signingKey, githubClaims({ event_name: 'pull_request' })),
		),
	)
	expect(
		(
			sqlite.prepare(`SELECT COUNT(*) AS n FROM oidc_exchange_jtis`).get() as {
				n: number
			}
		).n,
	).toBe(0)
})

test('a pinned custom issuer refuses tokens signed by any key outside its pins', async () => {
	const { sqlite, userId, exchange } = await setup()
	const pin = await jwkThumbprint(pinnedKey.publicJwk as Jwk)
	const at = new Date(nowMs - 60_000).toISOString()
	sqlite
		.prepare(
			`INSERT INTO oidc_issuers (id, org_id, issuer_url, label, preset, pinned_key_thumbprints_json, seen_key_thumbprints_json, created_by_user_id, created_at, updated_at)
			 VALUES ('oidci_ci', ?, ?, 'CI', 'generic', ?, NULL, ?, ?, ?)`,
		)
		.run(userId, customIssuer, JSON.stringify([pin]), userId, at, at)
	sqlite
		.prepare(
			`INSERT INTO profile_oidc_trust_rules (id, org_id, profile_id, issuer_ref, description, conditions_json, token_lifetime_seconds, scopes_json, created_by_user_id, created_at, updated_at)
			 VALUES ('oidctr_ci', ?, 'prf_release', 'oidci_ci', '', ?, 900, '["org:execute"]', ?, ?, ?)`,
		)
		.run(
			userId,
			JSON.stringify([{ claim: 'sub', op: 'equals', value: 'ci:deploy' }]),
			userId,
			at,
			at,
		)
	const customClaims = () =>
		githubClaims({ iss: customIssuer, sub: 'ci:deploy' })
	// Both keys are in the issuer's JWKS, so only the pin tells them apart.
	expect(
		await refusal(exchange(await signJwt(unpinnedKey, customClaims()))),
	).toEqual({ status: 401, reason: 'invalid_signature' })
	const { output } = await exchange(await signJwt(pinnedKey, customClaims()))
	expect(output.profile).toMatchObject({ id: 'prf_release' })
})
