import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { z } from 'zod'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import { mintApiToken } from '#worker/api-tokens/service.ts'
import {
	checkJwtTimes,
	discoverJwksUri,
	jwkThumbprint,
	jwtAudiences,
	parseJwt,
	verifyJwtSignature,
	type Jwk,
	externalOidcClockSkewSeconds,
} from '#worker/oidc-external/jwt.ts'
import { ApiError, invalidRequest } from '#worker/open-api/errors.ts'
import {
	optionalOrgAuditWriter,
	recordCommittedOrgAuditEvent,
} from '#worker/orgs/org-audit.ts'
import { getOrgBySlug } from '#worker/orgs/repo.ts'
import {
	chainExpiry,
	profileStatus,
	type ProfileRow,
} from '#worker/profiles/rules.ts'
import { loadProfileChain } from '#worker/profiles/store.ts'
import { firstUnmatchedCondition } from './conditions.ts'
import { isCiOidcExchangeEnabledFor } from './flag.ts'
import { notifyOwnersOfCiOidcTrust } from './notices.ts'
import {
	ciOidcAuditActions,
	listResolvedIssuers,
	thumbprintsOf,
	type ResolvedIssuer,
} from './service.ts'
import {
	burnJti,
	listProfileRuleRows,
	markRuleUsed,
	parseConditions,
	parseStringList,
	replaceSeenIssuerKeys,
	type TrustRuleRow,
} from './store.ts'

/**
 * RFC 8693 token exchange for CI: a JWT from a trusted OIDC issuer in, a
 * short-lived profile-bound `kody_at_` out. No Bearer: the signed JWT is the
 * credential. Checks, in order: org, JWT shape, issuer, signature (with
 * optional key pins), audience, times, `jti` presence, profile, flag, a
 * matching trust rule, the issuer's refusals (GitHub pull requests), profile
 * chain status, then burns `jti` and mints through `mintApiToken`, so grants,
 * parent caps, and audit apply as for any profile token.
 */

export const tokenExchangeGrantType =
	'urn:ietf:params:oauth:grant-type:token-exchange'
export const jwtSubjectTokenType = 'urn:ietf:params:oauth:token-type:jwt'
const accessTokenType = 'urn:ietf:params:oauth:token-type:access_token'

/** Longest remaining JWT validity Kody accepts, so burned ids stay bounded. */
const maxSubjectTokenRemainingSeconds = 2 * 60 * 60
const maxAuditClaims = 40
const maxAuditClaimChars = 200

export const oidcTokenExchangeInputSchema = z
	.object({
		grant_type: z.literal(tokenExchangeGrantType),
		subject_token: z
			.string()
			.min(1)
			.max(8 * 1024),
		subject_token_type: z.literal(jwtSubjectTokenType),
		org: z.string().trim().min(1).max(100).describe('Org slug.'),
		profile: z
			.string()
			.trim()
			.min(1)
			.max(200)
			.describe('Profile id (prf_...) or a unique profile name in the org.'),
	})
	.strict()

export type OidcTokenExchangeInput = z.infer<
	typeof oidcTokenExchangeInputSchema
>

export const oidcTokenExchangeOutputSchema = z.object({
	access_token: z.string(),
	issued_token_type: z.literal(accessTokenType),
	token_type: z.literal('Bearer'),
	expires_in: z.number().int(),
	expires_at: z.string(),
	token_id: z.string(),
	scopes: z.array(z.string()),
	profile: z.object({ id: z.string(), name: z.string() }),
	org: z.object({ slug: z.string() }),
	audience: z.string(),
})

export type OidcTokenExchangeOutput = z.infer<
	typeof oidcTokenExchangeOutputSchema
>

/** The `aud` a CI job must request: Kody's origin plus the org. */
function ciOidcAudience(appOrigin: string, orgSlug: string) {
	return `${new URL(appOrigin).origin}/@${orgSlug}`
}

type RefusalReason =
	| 'unknown_org_or_profile'
	| 'feature_disabled'
	| 'malformed_token'
	| 'unknown_issuer'
	| 'invalid_signature'
	| 'wrong_audience'
	| 'expired'
	| 'lifetime_too_long'
	| 'missing_jti'
	| 'no_matching_rule'
	| 'refused_by_issuer_policy'
	| 'profile_inactive'
	| 'replayed'

function refused(
	reason: RefusalReason,
	message: string,
	details: Record<string, unknown> = {},
): never {
	throw new ApiError({
		status: reason === 'feature_disabled' ? 403 : 401,
		code: reason === 'feature_disabled' ? 'feature_disabled' : 'unauthorized',
		message,
		details: { reason, ...details },
	})
}

async function resolveProfile(
	db: D1Database,
	input: { orgId: string; profile: string },
): Promise<Array<ProfileRow>> {
	let profileId = input.profile
	if (!profileId.startsWith('prf_')) {
		const matches = await db
			.prepare(
				`SELECT id FROM profiles
				 WHERE org_id = ? AND name = ? AND revoked_at IS NULL AND package_app_id IS NULL
				 LIMIT 2`,
			)
			.bind(input.orgId, input.profile)
			.all<{ id: string }>()
		if (matches.results.length > 1) {
			throw invalidRequest(
				'More than one profile in this org has that name. Pass the profile id (prf_...).',
			)
		}
		const match = matches.results[0]
		if (!match) return []
		profileId = match.id
	}
	const chain = await loadProfileChain(db, { orgId: input.orgId, profileId })
	const target = chain.at(-1)
	if (!target || target.id !== profileId || target.package_app_id) return []
	return chain
}

/** String, number, and boolean claims, capped, for the audit row. */
function auditClaims(claims: Record<string, unknown>) {
	const entries: Array<[string, string | number | boolean]> = []
	for (const [key, value] of Object.entries(claims)) {
		if (entries.length >= maxAuditClaims) break
		if (typeof value === 'string') {
			entries.push([key, value.slice(0, maxAuditClaimChars)])
		} else if (typeof value === 'number' || typeof value === 'boolean') {
			entries.push([key, value])
		}
	}
	return Object.fromEntries(entries)
}

function runIdOf(claims: Record<string, unknown>) {
	for (const claim of [
		'run_id',
		'pipeline_id',
		'build_id',
		'oidc.circleci.com/workflow-id',
		'job_id',
	]) {
		const value = claims[claim]
		if (typeof value === 'string' || typeof value === 'number') {
			const attempt = claims.run_attempt
			return claim === 'run_id' &&
				(typeof attempt === 'string' || typeof attempt === 'number')
				? `${String(value)}/${String(attempt)}`
				: String(value)
		}
	}
	return null
}

/** Alert owners once when a custom issuer starts publishing a new key set. */
async function trackIssuerKeys(input: {
	env: Env
	orgId: string
	issuer: ResolvedIssuer
	keys: ReadonlyArray<Jwk>
	now: string
}) {
	const row = input.issuer.row
	if (!row) return
	const next = await thumbprintsOf(input.keys)
	const previous = parseStringList(row.seen_key_thumbprints_json) ?? []
	if (
		previous.length === next.length &&
		previous.every((print, index) => print === next[index])
	) {
		return
	}
	const swapped = await replaceSeenIssuerKeys(input.env.APP_DB, {
		orgId: input.orgId,
		issuerId: row.id,
		previousJson: row.seen_key_thumbprints_json,
		nextJson: JSON.stringify(next),
		now: input.now,
	})
	if (!swapped) return
	const added = next.filter((print) => !previous.includes(print)).length
	const removed = previous.filter((print) => !next.includes(print)).length
	await recordCommittedOrgAuditEvent(optionalOrgAuditWriter(input.env, null), {
		orgId: input.orgId,
		action: ciOidcAuditActions.issuerKeysChanged,
		resourceType: 'oidc_issuer',
		resourceId: row.id,
		details: { issuer_url: row.issuer_url, added, removed },
	})
	await notifyOwnersOfCiOidcTrust({
		env: input.env,
		orgId: input.orgId,
		notice: {
			kind: 'issuer_keys_changed',
			label: row.label,
			issuerUrl: row.issuer_url,
			added,
			removed,
		},
	})
}

export async function exchangeCiOidcToken(input: {
	env: Env
	appOrigin: string
	params: OidcTokenExchangeInput
	waitUntil: (promise: Promise<unknown>) => void
	nowMs?: number
}): Promise<{ output: OidcTokenExchangeOutput; actingUserId: string }> {
	const { env, params } = input
	const db = env.APP_DB
	const nowMs = input.nowMs ?? Date.now()
	const now = new Date(nowMs).toISOString()
	const org = await getOrgBySlug(db, params.org)
	const orgSlug = org?.slug ?? null
	if (!org || !orgSlug) {
		refused(
			'unknown_org_or_profile',
			'No profile with that id or name in that org.',
		)
	}
	const orgId = org.id
	const jwt = parseJwt(params.subject_token)
	if (!jwt) refused('malformed_token', 'subject_token is not a JWT.')
	const iss = typeof jwt.claims.iss === 'string' ? jwt.claims.iss : null
	const issuers = await listResolvedIssuers(db, orgId)
	const issuer = iss ? issuers.find((entry) => entry.issuerUrl === iss) : null
	if (!issuer) {
		refused(
			'unknown_issuer',
			'The token issuer is not a built-in issuer or a custom issuer of this org.',
		)
	}
	const pins = issuer.row
		? parseStringList(issuer.row.pinned_key_thumbprints_json)
		: null
	let seenKeys: ReadonlyArray<Jwk> = []
	let jwksUrl: string
	try {
		jwksUrl = await discoverJwksUri(issuer.issuerUrl, nowMs)
	} catch (error) {
		console.warn('ci-oidc-discovery-unavailable', {
			issuer: issuer.issuerUrl,
			error,
		})
		throw new ApiError({
			status: 503,
			code: 'internal_error',
			message:
				"Kody could not read the issuer's OpenID discovery document. Retry in a moment.",
			headers: { 'Retry-After': '10' },
		})
	}
	const signature = await verifyJwtSignature({
		jwt,
		jwksUrl,
		nowMs,
		logPrefix: 'ci-oidc',
		onKeys: (keys) => {
			seenKeys = keys
		},
	})
	if (!signature.ok) {
		if (signature.error === 'oidc_jwks_unavailable') {
			throw new ApiError({
				status: 503,
				code: 'internal_error',
				message:
					"Kody could not fetch the issuer's signing keys. Retry in a moment.",
				headers: { 'Retry-After': '10' },
			})
		}
		refused('invalid_signature', 'The token signature did not verify.', {
			check: signature.error,
		})
	}
	const claims = jwt.claims
	const audience = ciOidcAudience(input.appOrigin, orgSlug)
	if (!jwtAudiences(claims).includes(audience)) {
		refused('wrong_audience', `The token audience must be ${audience}.`, {
			expected_audience: audience,
		})
	}
	// An issuer-signed token for this org may record a key change, even one
	// signed by an unpinned key, so owners hear about a rotation pinning blocks.
	if (seenKeys.length > 0) {
		input.waitUntil(
			trackIssuerKeys({ env, orgId, issuer, keys: seenKeys, now }).catch(
				(error: unknown) => {
					console.warn('ci-oidc-key-tracking-failed', { orgId, error })
				},
			),
		)
	}
	if (pins && pins.length > 0) {
		const pinned = await verifyJwtSignature({
			jwt,
			jwksUrl,
			nowMs,
			logPrefix: 'ci-oidc',
			acceptKey: async (jwk: Jwk) => {
				const print = await jwkThumbprint(jwk)
				return print !== null && pins.includes(print)
			},
		})
		if (!pinned.ok) {
			refused('invalid_signature', 'The token signature did not verify.', {
				check: pinned.error,
				key_pinning: true,
			})
		}
	}
	const timeFailure = checkJwtTimes(claims, nowMs)
	if (timeFailure) refused('expired', 'The token is expired or not valid yet.')
	const exp = claims.exp as number
	if (exp - nowMs / 1000 > maxSubjectTokenRemainingSeconds) {
		refused(
			'lifetime_too_long',
			'Kody only exchanges short-lived CI tokens (at most 2 hours left).',
		)
	}
	const jti = typeof claims.jti === 'string' ? claims.jti : null
	if (!jti || jti.length > 256) {
		refused(
			'missing_jti',
			'The token needs a jti claim so it can be used once.',
		)
	}
	// Profile lookup waits for a verified token naming this org, so an
	// anonymous caller cannot probe which profile names exist.
	const chain = await resolveProfile(db, { orgId, profile: params.profile })
	const profile = chain.at(-1)
	if (!profile?.acting_user_id) {
		refused(
			'unknown_org_or_profile',
			'No profile with that id or name in that org.',
		)
	}
	const actingUserId = profile.acting_user_id
	if (!(await isCiOidcExchangeEnabledFor(db, actingUserId, orgId))) {
		refused(
			'feature_disabled',
			'CI OIDC token exchange is not enabled for this org.',
		)
	}
	const runId = runIdOf(claims)
	const audit = optionalOrgAuditWriter(env, null)
	const auditRefusal = (reason: RefusalReason, ruleId: string | null) =>
		recordCommittedOrgAuditEvent(audit, {
			orgId,
			action: ciOidcAuditActions.exchangeRefused,
			resourceType: 'profile',
			resourceId: profile.id,
			details: {
				reason,
				rule_id: ruleId,
				issuer_url: issuer.issuerUrl,
				issuer_kind: issuer.kind,
				run_id: runId,
				claims: auditClaims(claims),
			},
		})
	const rules = (
		await listProfileRuleRows(db, { orgId, profileId: profile.id })
	).filter((rule) => rule.issuer_ref === issuer.ref)
	let matched: TrustRuleRow | null = null
	const unmatchedClaims = new Set<string>()
	for (const rule of rules) {
		const miss = firstUnmatchedCondition(
			parseConditions(rule.conditions_json),
			claims,
		)
		if (!miss) {
			matched = rule
			break
		}
		unmatchedClaims.add(miss.claim)
	}
	if (!matched) {
		await auditRefusal('no_matching_rule', null)
		refused(
			'no_matching_rule',
			`No trust rule on profile "${profile.name}" matches this ${issuer.label} token.`,
			{ rules_checked: rules.length, unmatched_claims: [...unmatchedClaims] },
		)
	}
	const policyRefusal = issuer.preset.refuse?.(claims) ?? null
	if (policyRefusal) {
		await auditRefusal('refused_by_issuer_policy', matched.id)
		refused('refused_by_issuer_policy', policyRefusal)
	}
	if (profileStatus(chain, now) !== 'active') {
		await auditRefusal('profile_inactive', matched.id)
		refused(
			'profile_inactive',
			`Profile "${profile.name}" or a profile above it is revoked or expired.`,
		)
	}
	const burned = await burnJti(db, {
		issuerUrl: issuer.issuerUrl,
		jti,
		orgId,
		expiresAt: new Date(
			(exp + externalOidcClockSkewSeconds + 60) * 1000,
		).toISOString(),
	})
	if (!burned) {
		await auditRefusal('replayed', matched.id)
		refused('replayed', 'This token was already exchanged. Request a new one.')
	}
	const lifetime = matched.token_lifetime_seconds
	const minted = await withAccountWriteLease({
		db,
		stableUserId: actingUserId as OwnerId,
		holder: 'api:oidcTokenExchange',
		env,
		write: () =>
			mintApiToken({
				db,
				auditDb: env.AUDIT_DB,
				userId: actingUserId,
				orgId,
				orgBinding: 'org',
				name: `ci-oidc ${issuer.label}${runId ? ` run ${runId}` : ''}`.slice(
					0,
					100,
				),
				scopes: parseStringList(matched.scopes_json) ?? [],
				idleTtlSeconds: lifetime,
				maxLifetimeSeconds: lifetime,
				createdVia: 'oidc-exchange',
				profileId: profile.id,
				profileMaxExpiresAt: chainExpiry(chain),
				now: new Date(nowMs),
			}),
	})
	await markRuleUsed(db, { orgId, ruleId: matched.id, now })
	await recordCommittedOrgAuditEvent(audit, {
		orgId,
		action: ciOidcAuditActions.exchanged,
		resourceType: 'profile',
		resourceId: profile.id,
		details: {
			rule_id: matched.id,
			token_id: minted.id,
			issuer_url: issuer.issuerUrl,
			issuer_kind: issuer.kind,
			run_id: runId,
			claims: auditClaims(claims),
			expires_at: minted.max_expires_at,
		},
	})
	const expiresAt = minted.max_expires_at
	return {
		actingUserId,
		output: {
			access_token: minted.token,
			issued_token_type: accessTokenType,
			token_type: 'Bearer',
			expires_in: Math.max(
				0,
				Math.floor((Date.parse(expiresAt) - nowMs) / 1000),
			),
			expires_at: expiresAt,
			token_id: minted.id,
			scopes: minted.scopes,
			profile: { id: profile.id, name: profile.name },
			org: { slug: orgSlug },
			audience,
		},
	}
}
