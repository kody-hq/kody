import { assertPublicHttpsUrl } from '#mcp/events/ssrf.ts'
import {
	apiTokenScopeIncludes,
	normalizeApiTokenScopes,
} from '#worker/api-tokens/scopes.ts'
import {
	discoverJwksUri,
	jwkThumbprint,
	loadJwksKeys,
	type Jwk,
} from '#worker/oidc-external/jwt.ts'
import {
	orgAuditWriterFromRequest,
	recordCommittedOrgAuditEvent,
} from '#worker/orgs/org-audit.ts'
import { ProfileError } from '#worker/profiles/errors.ts'
import { profileStatus, type ProfileRow } from '#worker/profiles/rules.ts'
import { loadProfileChain } from '#worker/profiles/store.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { checkTrustConditions, type TrustCondition } from './conditions.ts'
import {
	builtinIssuerRefPrefix,
	builtinOidcIssuers,
	findBuiltinOidcIssuer,
	isOidcIssuerPresetId,
	oidcIssuerPresets,
	sameIssuerUrl,
	type OidcIssuerPreset,
	type OidcIssuerPresetId,
} from './issuers.ts'
import { notifyOwnersOfCiOidcTrust } from './notices.ts'
import {
	countRulesForIssuer,
	deleteIssuerRow,
	deleteRuleRow,
	getOrgIssuerRow,
	getRuleRow,
	insertIssuerRow,
	insertRuleRow,
	listOrgIssuerRows,
	listProfileRuleRows,
	parseConditions,
	parseStringList,
	updateIssuerRow,
	updateRuleRow,
	type OidcIssuerRow,
	type TrustRuleRow,
} from './store.ts'

export const maxCustomIssuersPerOrg = 10
const maxTrustRulesPerProfile = 20
export const defaultTrustTokenLifetimeSeconds = 15 * 60
export const minTrustTokenLifetimeSeconds = 60
export const maxTrustTokenLifetimeSeconds = 6 * 60 * 60
const maxPinnedKeys = 20

export type CiOidcCaller = {
	env: Env
	request: RequestContext
	waitUntil?: (promise: Promise<unknown>) => void
}

export type OidcIssuerView = {
	id: string
	kind: 'builtin' | 'custom'
	label: string
	issuer_url: string
	preset: OidcIssuerPresetId
	identity_claims: Array<string>
	suggested_claims: Array<{ claim: string; description: string }>
	pinned_key_thumbprints: Array<string> | null
	created_at: string | null
}

export type TrustRuleView = {
	id: string
	profile_id: string
	issuer: {
		id: string
		kind: 'builtin' | 'custom'
		label: string
		issuer_url: string
	}
	description: string
	conditions: Array<TrustCondition>
	token_lifetime_seconds: number
	scopes: Array<string>
	created_at: string
	updated_at: string
	last_used_at: string | null
}

/** A resolved issuer: built-in or one of the org's custom rows. */
export type ResolvedIssuer = {
	ref: string
	id: string
	kind: 'builtin' | 'custom'
	label: string
	issuerUrl: string
	preset: OidcIssuerPreset
	row: OidcIssuerRow | null
}

function fail(
	status: number,
	code: ConstructorParameters<typeof ProfileError>[0]['code'],
	message: string,
): never {
	throw new ProfileError({ status, code, message })
}

function requireActor(request: RequestContext) {
	const actorId = request.actor?.userId
	if (!actorId)
		fail(401, 'insufficient_scope', 'CI trust needs a signed-in person.')
	return actorId
}

function presetFor(row: OidcIssuerRow): OidcIssuerPreset {
	const preset =
		row.preset && isOidcIssuerPresetId(row.preset) ? row.preset : 'generic'
	return oidcIssuerPresets[preset]
}

function customIssuerLabel(label: string) {
	return `${label} (custom)`
}

function toIssuerView(issuer: ResolvedIssuer): OidcIssuerView {
	return {
		id: issuer.id,
		kind: issuer.kind,
		label: issuer.label,
		issuer_url: issuer.issuerUrl,
		preset: issuer.preset.id,
		identity_claims: [...issuer.preset.identityClaims],
		suggested_claims: issuer.preset.suggestedClaims.map((hint) => ({
			...hint,
		})),
		pinned_key_thumbprints: issuer.row
			? parseStringList(issuer.row.pinned_key_thumbprints_json)
			: null,
		created_at: issuer.row?.created_at ?? null,
	}
}

function resolvedFromRow(row: OidcIssuerRow): ResolvedIssuer {
	return {
		ref: row.id,
		id: row.id,
		kind: 'custom',
		label: customIssuerLabel(row.label),
		issuerUrl: row.issuer_url,
		preset: presetFor(row),
		row,
	}
}

function resolvedBuiltins(): Array<ResolvedIssuer> {
	return builtinOidcIssuers.map((issuer) => ({
		ref: `${builtinIssuerRefPrefix}${issuer.id}`,
		id: issuer.id,
		kind: 'builtin',
		label: oidcIssuerPresets[issuer.preset].label,
		issuerUrl: issuer.issuerUrl,
		preset: oidcIssuerPresets[issuer.preset],
		row: null,
	}))
}

/** Resolve a rule's stored `issuer_ref`, or a caller-supplied issuer id. */
async function resolveIssuer(
	db: D1Database,
	input: { orgId: string; ref: string },
): Promise<ResolvedIssuer | null> {
	const builtinId = input.ref.startsWith(builtinIssuerRefPrefix)
		? input.ref.slice(builtinIssuerRefPrefix.length)
		: input.ref
	const builtin = findBuiltinOidcIssuer(builtinId)
	if (builtin) {
		return resolvedBuiltins().find((issuer) => issuer.id === builtin.id) ?? null
	}
	const row = await getOrgIssuerRow(db, {
		orgId: input.orgId,
		issuerId: input.ref,
	})
	return row ? resolvedFromRow(row) : null
}

/** Every issuer a rule in this org can use. */
export async function listResolvedIssuers(db: D1Database, orgId: string) {
	return [
		...resolvedBuiltins(),
		...(await listOrgIssuerRows(db, orgId)).map(resolvedFromRow),
	]
}

export async function listIssuers(caller: CiOidcCaller) {
	requireActor(caller.request)
	const issuers = await listResolvedIssuers(
		caller.env.APP_DB,
		caller.request.org.id,
	)
	return issuers.map(toIssuerView)
}

function normalizeIssuerUrl(raw: string) {
	let url: URL
	try {
		url = assertPublicHttpsUrl(raw.trim(), 'issuer_url')
	} catch (error) {
		fail(
			400,
			'invalid_request',
			error instanceof Error ? error.message : 'Invalid issuer_url.',
		)
	}
	if (url.search)
		fail(400, 'invalid_request', 'issuer_url cannot have a query string.')
	// Keep the issuer exactly as entered: discovery and the token's iss claim
	// must match it byte for byte. Only drop the slash URL adds to a bare origin.
	return raw.trim().endsWith('/') ? url.href : url.href.replace(/\/$/, '')
}

function normalizePins(pins: ReadonlyArray<string> | null | undefined) {
	if (pins === undefined) return undefined
	if (pins === null || pins.length === 0) return null
	const unique = [...new Set(pins.map((pin) => pin.trim()))]
	if (unique.length > maxPinnedKeys) {
		fail(400, 'invalid_request', `Pin at most ${String(maxPinnedKeys)} keys.`)
	}
	for (const pin of unique) {
		if (!/^[A-Za-z0-9_-]{43}$/.test(pin)) {
			fail(
				400,
				'invalid_request',
				'Key pins are RFC 7638 SHA-256 JWK thumbprints (43 base64url characters).',
			)
		}
	}
	return JSON.stringify(unique.sort())
}

export async function thumbprintsOf(keys: ReadonlyArray<Jwk>) {
	const prints = await Promise.all(keys.map((key) => jwkThumbprint(key)))
	return [
		...new Set(prints.filter((print): print is string => print !== null)),
	].sort()
}

export async function createIssuer(
	caller: CiOidcCaller,
	input: {
		issuer_url: string
		label: string
		preset?: OidcIssuerPresetId
		pinned_key_thumbprints?: Array<string> | null
	},
): Promise<OidcIssuerView> {
	const actorId = requireActor(caller.request)
	const orgId = caller.request.org.id
	const db = caller.env.APP_DB
	const issuerUrl = normalizeIssuerUrl(input.issuer_url)
	if (
		builtinOidcIssuers.some((issuer) =>
			sameIssuerUrl(issuer.issuerUrl, issuerUrl),
		)
	) {
		fail(
			400,
			'invalid_request',
			'That URL is a built-in issuer. Use the built-in issuer instead of adding it as custom.',
		)
	}
	const existing = await listOrgIssuerRows(db, orgId)
	if (existing.some((row) => sameIssuerUrl(row.issuer_url, issuerUrl))) {
		fail(
			400,
			'invalid_request',
			'This org already has a custom issuer with that URL.',
		)
	}
	if (existing.length >= maxCustomIssuersPerOrg) {
		fail(
			409,
			'profile_limit_reached',
			`An org can have at most ${String(maxCustomIssuersPerOrg)} custom issuers. Delete one first.`,
		)
	}
	const pins = normalizePins(input.pinned_key_thumbprints) ?? null
	const nowMs = Date.now()
	let seen: Array<string>
	try {
		const jwksUri = await discoverJwksUri(issuerUrl, nowMs)
		seen = await thumbprintsOf(await loadJwksKeys(jwksUri, nowMs))
	} catch (error) {
		fail(
			400,
			'invalid_request',
			`Kody could not read the issuer's OpenID discovery document and keys: ${error instanceof Error ? error.message : 'unknown error'}`,
		)
	}
	const now = new Date(nowMs).toISOString()
	const row: OidcIssuerRow = {
		id: `oidci_${crypto.randomUUID().replaceAll('-', '')}`,
		org_id: orgId,
		issuer_url: issuerUrl,
		label: input.label.trim(),
		preset: input.preset ?? 'generic',
		pinned_key_thumbprints_json: pins,
		seen_key_thumbprints_json: JSON.stringify(seen),
		created_by_user_id: actorId,
		created_at: now,
		updated_at: now,
	}
	await insertIssuerRow(db, row)
	await recordCommittedOrgAuditEvent(
		orgAuditWriterFromRequest(caller.env, caller.request),
		{
			orgId,
			action: ciOidcAuditActions.issuerAdded,
			resourceType: 'oidc_issuer',
			resourceId: row.id,
			details: { issuer_url: issuerUrl, label: row.label, preset: row.preset },
		},
	)
	schedule(
		caller,
		notifyOwnersOfCiOidcTrust({
			env: caller.env,
			orgId,
			notice: { kind: 'issuer_added', label: row.label, issuerUrl },
		}),
	)
	return toIssuerView(resolvedFromRow(row))
}

export async function updateIssuer(
	caller: CiOidcCaller,
	input: {
		issuer_id: string
		label?: string
		pinned_key_thumbprints?: Array<string> | null
	},
): Promise<OidcIssuerView> {
	requireActor(caller.request)
	const orgId = caller.request.org.id
	const db = caller.env.APP_DB
	const row = await getOrgIssuerRow(db, { orgId, issuerId: input.issuer_id })
	if (!row) fail(404, 'not_found', 'No custom issuer with that id in this org.')
	const pins = normalizePins(input.pinned_key_thumbprints)
	const next: OidcIssuerRow = {
		...row,
		label: input.label?.trim() || row.label,
		pinned_key_thumbprints_json:
			pins === undefined ? row.pinned_key_thumbprints_json : pins,
		updated_at: new Date().toISOString(),
	}
	await updateIssuerRow(db, {
		orgId,
		issuerId: row.id,
		label: next.label,
		pinnedKeyThumbprintsJson: next.pinned_key_thumbprints_json,
		now: next.updated_at,
	})
	await recordCommittedOrgAuditEvent(
		orgAuditWriterFromRequest(caller.env, caller.request),
		{
			orgId,
			action: ciOidcAuditActions.issuerUpdated,
			resourceType: 'oidc_issuer',
			resourceId: row.id,
			details: {
				issuer_url: row.issuer_url,
				label: next.label,
				pinned_keys:
					parseStringList(next.pinned_key_thumbprints_json)?.length ?? 0,
			},
		},
	)
	return toIssuerView(resolvedFromRow(next))
}

export async function deleteIssuer(
	caller: CiOidcCaller,
	input: { issuer_id: string },
) {
	requireActor(caller.request)
	const orgId = caller.request.org.id
	const db = caller.env.APP_DB
	const row = await getOrgIssuerRow(db, { orgId, issuerId: input.issuer_id })
	if (!row) fail(404, 'not_found', 'No custom issuer with that id in this org.')
	const inUse = await countRulesForIssuer(db, { orgId, issuerRef: row.id })
	if (inUse > 0) {
		fail(
			409,
			'not_allowed',
			`${String(inUse)} trust rule(s) use this issuer. Delete them first.`,
		)
	}
	await deleteIssuerRow(db, { orgId, issuerId: row.id })
	await recordCommittedOrgAuditEvent(
		orgAuditWriterFromRequest(caller.env, caller.request),
		{
			orgId,
			action: ciOidcAuditActions.issuerDeleted,
			resourceType: 'oidc_issuer',
			resourceId: row.id,
			details: { issuer_url: row.issuer_url, label: row.label },
		},
	)
	return { ok: true as const, issuer_id: row.id }
}

/**
 * The same authority as minting a profile token: the person acting as the
 * profile, from their own session or from a profile at or above it.
 */
async function requireTrustTarget(
	caller: CiOidcCaller,
	input: { profileId: string; requireActive: boolean },
): Promise<{ chain: Array<ProfileRow>; target: ProfileRow }> {
	const actorId = requireActor(caller.request)
	const orgId = caller.request.org.id
	const chain = await loadProfileChain(caller.env.APP_DB, {
		orgId,
		profileId: input.profileId,
	})
	const target = chain.at(-1)
	if (
		!target ||
		target.id !== input.profileId ||
		target.package_app_id ||
		chain.some((row) => row.acting_user_id !== actorId)
	) {
		fail(404, 'not_found', 'No profile of yours with that id in this org.')
	}
	const callerProfileId = caller.request.credential.profileId ?? null
	if (callerProfileId && !chain.some((row) => row.id === callerProfileId)) {
		fail(
			403,
			'not_allowed',
			'A profile can only manage trust rules for itself or its sub-profiles.',
		)
	}
	if (input.requireActive) {
		const status = profileStatus(chain, new Date().toISOString())
		if (status !== 'active') {
			fail(
				409,
				'profile_inactive',
				`Profile "${target.name}" is not active, so it cannot get a trust rule.`,
			)
		}
	}
	return { chain, target }
}

function ruleView(
	row: TrustRuleRow,
	issuer: ResolvedIssuer | null,
): TrustRuleView {
	return {
		id: row.id,
		profile_id: row.profile_id,
		issuer: issuer
			? {
					id: issuer.id,
					kind: issuer.kind,
					label: issuer.label,
					issuer_url: issuer.issuerUrl,
				}
			: {
					id: row.issuer_ref,
					kind: 'custom',
					label: 'Deleted issuer',
					issuer_url: '',
				},
		description: row.description,
		conditions: parseConditions(row.conditions_json),
		token_lifetime_seconds: row.token_lifetime_seconds,
		scopes: parseStringList(row.scopes_json) ?? [],
		created_at: row.created_at,
		updated_at: row.updated_at,
		last_used_at: row.last_used_at,
	}
}

export async function listTrustRules(
	caller: CiOidcCaller,
	input: { profile_id: string },
): Promise<Array<TrustRuleView>> {
	await requireTrustTarget(caller, {
		profileId: input.profile_id,
		requireActive: false,
	})
	const orgId = caller.request.org.id
	const rows = await listProfileRuleRows(caller.env.APP_DB, {
		orgId,
		profileId: input.profile_id,
	})
	const issuers = await listResolvedIssuers(caller.env.APP_DB, orgId)
	return rows.map((row) =>
		ruleView(
			row,
			issuers.find((issuer) => issuer.ref === row.issuer_ref) ?? null,
		),
	)
}

function validateLifetime(seconds: number | undefined) {
	const value = seconds ?? defaultTrustTokenLifetimeSeconds
	if (
		!Number.isInteger(value) ||
		value < minTrustTokenLifetimeSeconds ||
		value > maxTrustTokenLifetimeSeconds
	) {
		fail(
			400,
			'invalid_request',
			`token_lifetime_seconds must be a whole number from ${String(minTrustTokenLifetimeSeconds)} to ${String(maxTrustTokenLifetimeSeconds)}.`,
		)
	}
	return value
}

function validateRuleScopes(
	caller: CiOidcCaller,
	scopes: ReadonlyArray<string>,
) {
	const normalized = validateScopes(scopes)
	const held = caller.request.credential.scopes
	if (held) {
		const missing = normalized.filter(
			(scope) => !apiTokenScopeIncludes(held, scope),
		)
		if (missing.length > 0) {
			fail(
				403,
				'insufficient_scope',
				`A trust rule cannot grant scopes this credential does not hold: ${missing.join(', ')}.`,
			)
		}
	}
	return normalized
}

function validateScopes(scopes: ReadonlyArray<string>) {
	try {
		const normalized = normalizeApiTokenScopes(scopes)
		if (normalized.length === 0) {
			fail(400, 'invalid_request', 'A trust rule needs at least one scope.')
		}
		return normalized
	} catch (error) {
		if (error instanceof ProfileError) throw error
		fail(
			400,
			'invalid_request',
			error instanceof Error ? error.message : 'Invalid scopes.',
		)
	}
}

function validateConditions(
	conditions: ReadonlyArray<TrustCondition>,
	issuer: ResolvedIssuer,
) {
	const problem = checkTrustConditions(conditions, issuer.preset)
	if (problem) fail(400, 'invalid_request', problem.message)
	return [...conditions]
}

function summarizeConditions(conditions: ReadonlyArray<TrustCondition>) {
	return conditions
		.map((condition) =>
			condition.op === 'one_of'
				? `${condition.claim} in [${condition.values.join(', ')}]`
				: condition.op === 'glob'
					? `${condition.claim} like ${condition.value}`
					: `${condition.claim} = ${condition.value}`,
		)
		.join(' and ')
}

export async function createTrustRule(
	caller: CiOidcCaller,
	input: {
		profile_id: string
		issuer: string
		conditions: Array<TrustCondition>
		scopes: Array<string>
		token_lifetime_seconds?: number
		description?: string
	},
): Promise<TrustRuleView> {
	const { target } = await requireTrustTarget(caller, {
		profileId: input.profile_id,
		requireActive: true,
	})
	const orgId = caller.request.org.id
	const db = caller.env.APP_DB
	const issuer = await resolveIssuer(db, { orgId, ref: input.issuer })
	if (!issuer)
		fail(
			404,
			'not_found',
			'No issuer with that id in this org. See profileOidcIssuerList.',
		)
	const conditions = validateConditions(input.conditions, issuer)
	const existing = await listProfileRuleRows(db, {
		orgId,
		profileId: target.id,
	})
	if (existing.length >= maxTrustRulesPerProfile) {
		fail(
			409,
			'profile_limit_reached',
			`A profile can have at most ${String(maxTrustRulesPerProfile)} trust rules.`,
		)
	}
	const now = new Date().toISOString()
	const row: TrustRuleRow = {
		id: `oidctr_${crypto.randomUUID().replaceAll('-', '')}`,
		org_id: orgId,
		profile_id: target.id,
		issuer_ref: issuer.ref,
		description: input.description?.trim() ?? '',
		conditions_json: JSON.stringify(conditions),
		token_lifetime_seconds: validateLifetime(input.token_lifetime_seconds),
		scopes_json: JSON.stringify(validateRuleScopes(caller, input.scopes)),
		created_by_user_id: requireActor(caller.request),
		created_by_profile_id: caller.request.credential.profileId ?? null,
		created_at: now,
		updated_at: now,
		last_used_at: null,
	}
	await insertRuleRow(db, row)
	await auditRuleChange(caller, row, issuer, ciOidcAuditActions.ruleAdded)
	schedule(
		caller,
		notifyOwnersOfCiOidcTrust({
			env: caller.env,
			orgId,
			notice: {
				kind: 'rule_added',
				profileName: target.name,
				issuerLabel: issuer.label,
				issuerUrl: issuer.issuerUrl,
				conditionSummary: summarizeConditions(conditions),
			},
		}),
	)
	return ruleView(row, issuer)
}

async function loadRuleForCaller(caller: CiOidcCaller, ruleId: string) {
	const row = await getRuleRow(caller.env.APP_DB, {
		orgId: caller.request.org.id,
		ruleId,
	})
	if (!row) fail(404, 'not_found', 'No trust rule with that id in this org.')
	return row
}

export async function updateTrustRule(
	caller: CiOidcCaller,
	input: {
		rule_id: string
		issuer?: string
		conditions?: Array<TrustCondition>
		scopes?: Array<string>
		token_lifetime_seconds?: number
		description?: string
	},
): Promise<TrustRuleView> {
	const row = await loadRuleForCaller(caller, input.rule_id)
	const { target } = await requireTrustTarget(caller, {
		profileId: row.profile_id,
		requireActive: true,
	})
	const orgId = caller.request.org.id
	const db = caller.env.APP_DB
	const issuer = await resolveIssuer(db, {
		orgId,
		ref: input.issuer ?? row.issuer_ref,
	})
	if (!issuer)
		fail(
			404,
			'not_found',
			'No issuer with that id in this org. See profileOidcIssuerList.',
		)
	const conditions = validateConditions(
		input.conditions ?? parseConditions(row.conditions_json),
		issuer,
	)
	const next: TrustRuleRow = {
		...row,
		issuer_ref: issuer.ref,
		description: input.description?.trim() ?? row.description,
		conditions_json: JSON.stringify(conditions),
		token_lifetime_seconds:
			input.token_lifetime_seconds === undefined
				? row.token_lifetime_seconds
				: validateLifetime(input.token_lifetime_seconds),
		scopes_json:
			input.scopes === undefined
				? row.scopes_json
				: JSON.stringify(validateRuleScopes(caller, input.scopes)),
		updated_at: new Date().toISOString(),
	}
	await updateRuleRow(db, next)
	await auditRuleChange(caller, next, issuer, ciOidcAuditActions.ruleUpdated)
	if (
		next.issuer_ref !== row.issuer_ref ||
		next.conditions_json !== row.conditions_json ||
		next.scopes_json !== row.scopes_json
	) {
		schedule(
			caller,
			notifyOwnersOfCiOidcTrust({
				env: caller.env,
				orgId,
				notice: {
					kind: 'rule_changed',
					profileName: target.name,
					issuerLabel: issuer.label,
					issuerUrl: issuer.issuerUrl,
					conditionSummary: summarizeConditions(conditions),
				},
			}),
		)
	}
	return ruleView(next, issuer)
}

export async function deleteTrustRule(
	caller: CiOidcCaller,
	input: { rule_id: string },
) {
	const row = await loadRuleForCaller(caller, input.rule_id)
	await requireTrustTarget(caller, {
		profileId: row.profile_id,
		requireActive: false,
	})
	await deleteRuleRow(caller.env.APP_DB, {
		orgId: caller.request.org.id,
		ruleId: row.id,
	})
	await recordCommittedOrgAuditEvent(
		orgAuditWriterFromRequest(caller.env, caller.request),
		{
			orgId: caller.request.org.id,
			action: ciOidcAuditActions.ruleDeleted,
			resourceType: 'profile',
			resourceId: row.profile_id,
			details: { rule_id: row.id, issuer_ref: row.issuer_ref },
		},
	)
	return { ok: true as const, rule_id: row.id }
}

export const ciOidcAuditActions = {
	issuerAdded: 'oidc_issuer.added',
	issuerUpdated: 'oidc_issuer.updated',
	issuerDeleted: 'oidc_issuer.deleted',
	issuerKeysChanged: 'oidc_issuer.keys_changed',
	ruleAdded: 'profile_oidc_trust_rule.added',
	ruleUpdated: 'profile_oidc_trust_rule.updated',
	ruleDeleted: 'profile_oidc_trust_rule.deleted',
	exchanged: 'profile_oidc_token.exchanged',
	exchangeRefused: 'profile_oidc_token.refused',
} as const

async function auditRuleChange(
	caller: CiOidcCaller,
	row: TrustRuleRow,
	issuer: ResolvedIssuer,
	action: string,
) {
	await recordCommittedOrgAuditEvent(
		orgAuditWriterFromRequest(caller.env, caller.request),
		{
			orgId: row.org_id,
			action,
			resourceType: 'profile',
			resourceId: row.profile_id,
			details: {
				rule_id: row.id,
				issuer_kind: issuer.kind,
				issuer_url: issuer.issuerUrl,
				conditions: parseConditions(row.conditions_json),
				scopes: parseStringList(row.scopes_json) ?? [],
				token_lifetime_seconds: row.token_lifetime_seconds,
			},
		},
	)
}

function schedule(caller: CiOidcCaller, promise: Promise<unknown>) {
	if (caller.waitUntil) caller.waitUntil(promise)
	else void promise
}
