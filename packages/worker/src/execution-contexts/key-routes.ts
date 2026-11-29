import * as Result from 'effect/Result'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import {
	durableObject,
	outboundCause,
	d1,
} from '@kody-internal/shared/effect/outbound.ts'

import { refreshContextNotices, refreshOpenShellNotice } from './box-notices.ts'
import { experimentOffMessage } from '#universal/feature-flags/experiments.ts'
import {
	ecpSignatureHeader,
	ed25519JwkThumbprint,
	importEd25519PublicKey,
	normalizeEd25519PublicJwk,
	parseEcpSignatureHeader,
	parseFrameSigningKeys,
	sha256Base64Url,
	verifyEcpHttpSignature,
	type Ed25519PublicJwk,
	ecpDefaultGrant,
} from '@kody-internal/shared/execution-context-protocol/index.ts'
import { authorizeOrgWide } from '#worker/authorization/authorize.ts'
import { isExecutionContextsEnabledFor } from './flag.ts'
import { authenticateApiRequest } from '#worker/open-api/authenticate.ts'
import { ApiError, invalidRequest } from '#worker/open-api/errors.ts'
import {
	buildExecutionContextLimitMessage,
	entitlementLimitErrorCode,
	executionContextOrgLimit,
} from '#worker/entitlements/errors.ts'
import { getCachedUserEntitlement } from '#worker/entitlements/service.ts'
import { countLiveSeats } from '#worker/orgs/billing.ts'
import { entitlementEmailForOwner } from '#worker/request-context/owner-id.ts'
import { resolveEntitlementLimits } from '#universal/plans.ts'
import { readRequestBodyUpTo } from '#worker/read-request-body-up-to.ts'
import { registrationAuthorizationError } from './errors.ts'
import {
	listMachineDefinedCapabilities,
	parseMachineDefinedCapabilities,
	syncMachineDefinedCapabilities,
	ensureShellCapability,
} from './machine-capabilities.ts'
import productionServerKeys from './server-keys.production.json'
import testServerKeys from './server-keys.local.json'
import {
	chainCounts,
	consumeRegistrationChallenge,
	countLiveOwnedContexts,
	createRegistrationChallenge,
	getExecutionContext,
	getExecutionContextByThumbprint,
	insertExecutionContext,
	newExecutionContextId,
	parseGrant,
	parsePublicKey,
	sessionStub,
	type ExecutionContextRow,
} from './store.ts'
import { registrationNextSteps, registrationTrustNotice } from './trust-copy.ts'

/** Key-authenticated routes (protocol 3.1) that sit outside the Bearer pipeline. */
export const executionContextsBasePath = '/v1/execution-contexts'
const maxRegisterBodyBytes = 64 * 1024
const contextNamePattern = /^[a-z0-9][a-z0-9-]{0,62}$/

export function isExecutionContextKeyRoute(method: string, pathname: string) {
	if (pathname === executionContextsBasePath) return method === 'POST'
	return (
		pathname === `${executionContextsBasePath}/registration-challenge` ||
		pathname === `${executionContextsBasePath}/connect-ticket` ||
		pathname === `${executionContextsBasePath}/connect` ||
		pathname === `${executionContextsBasePath}/commands` ||
		pathname === `${executionContextsBasePath}/capabilities` ||
		pathname === `${executionContextsBasePath}/login` ||
		pathname === `${executionContextsBasePath}/server-keys`
	)
}

export function featureDisabled() {
	return new ApiError({
		status: 403,
		code: 'feature_disabled',
		message: experimentOffMessage('execution-contexts'),
	})
}

function json(body: unknown, init: ResponseInit = {}) {
	return Response.json(body, {
		...init,
		headers: { 'Cache-Control': 'no-store', ...init.headers },
	})
}

const testServerKids = new Set(documentKids(testServerKeys))

function documentKids(document: { p: string }) {
	{
		const attempt1 = Result.try({
			try: () => {
				const payload = JSON.parse(
					atob(document.p.replaceAll('-', '+').replaceAll('_', '/')),
				) as { keys: Array<{ kid: string }> }
				return {
					kind: 'return' as const,
					value: payload.keys.map((key) => key.kid),
				}
			},
			catch: (error) => error,
		})
		if (Result.isFailure(attempt1)) {
			return []
		} else {
			return attempt1.success.value
		}
	}
}

/**
 * The committed key set that publishes this deployment's frame signing key:
 * the test set only when the configured signer is a test key, so production
 * (and any misconfigured env) serves the production set.
 */
export function serverKeySetDocument(env: Pick<Env, 'ECP_FRAME_SIGNING_KEYS'>) {
	let kids: Array<string> = []
	{
		const attempt2 = Result.try({
			try: () => {
				kids = env.ECP_FRAME_SIGNING_KEYS
					? parseFrameSigningKeys(env.ECP_FRAME_SIGNING_KEYS).map(
							(key) => key.kid,
						)
					: []
			},
			catch: (error) => error,
		})
		if (Result.isFailure(attempt2)) {
			kids = []
		}
	}
	return kids.length > 0 && kids.every((kid) => testServerKids.has(kid))
		? testServerKeys
		: productionServerKeys
}

const readBody = Effect.fn('key-routes.readBody')(function* (request: Request) {
	const body = yield* legacy('key-routes.readBody.readRequestBodyUpTo', () =>
		readRequestBodyUpTo(request, maxRegisterBodyBytes),
	)
	if (!body.ok) {
		return yield* Effect.fail(
			new ApiError({
				status: 413,
				code: 'payload_too_large',
				message: 'Request body is too large.',
			}),
		)
	}
	return body.bytes
})

function signatureError(code: string, status = 401) {
	return new ApiError({
		status,
		code: 'unauthorized',
		message: `Execution context signature rejected (${code}).`,
		details: { reason: code },
	})
}

const verifySigned = Effect.fn('key-routes.verifySigned')(function* (input: {
	request: Request
	url: URL
	body: Uint8Array
	publicKeyJwk: Ed25519PublicJwk
	expectedEc: string
}) {
	const signature = parseEcpSignatureHeader(
		input.request.headers.get(ecpSignatureHeader),
	)
	if (!signature) return yield* Effect.fail(signatureError('missing_signature'))
	if (signature.ec !== input.expectedEc)
		return yield* Effect.fail(signatureError('wrong_context'))
	const verdict = yield* Effect.gen(function* () {
		const argument3 = {
			signature,
			method: input.request.method,
			pathAndQuery: `${input.url.pathname}${input.url.search}`,
			body: input.body,
			publicKey: yield* legacy(
				'key-routes.verifySigned.importEd25519PublicKey',
				() => importEd25519PublicKey(input.publicKeyJwk),
			),
		}
		return yield* legacy('key-routes.verifySigned.verifyEcpHttpSignature', () =>
			verifyEcpHttpSignature(argument3),
		)
	})
	if (verdict !== 'ok') return yield* Effect.fail(signatureError(verdict))
	return signature
})

function snapshotOf(row: ExecutionContextRow) {
	return {
		ecid: row.id,
		name: row.name,
		orgId: row.org_id,
		operatorUserId: row.operator_user_id,
		publicKeyJwk: parsePublicKey(row),
		grant: parseGrant(row),
		grantVersion: row.grant_version,
	}
}

export const handleExecutionContextKeyRoute = Effect.fn(
	'key-routes.handleExecutionContextKeyRoute',
)(function* (input: {
	request: Request
	url: URL
	env: Env
	appOrigin: string
	waitUntil: (promise: Promise<unknown>) => void
}): Effect.fn.Return<Response, unknown> {
	const { request, url, env } = input
	const path = url.pathname
	if (path === `${executionContextsBasePath}/server-keys`) {
		if (request.method !== 'GET')
			return yield* Effect.fail(methodNotAllowed('GET'))
		return Response.json(serverKeySetDocument(env), {
			headers: { 'Cache-Control': 'public, max-age=300' },
		})
	}
	if (path === `${executionContextsBasePath}/connect`) {
		if (request.method !== 'GET')
			return yield* Effect.fail(methodNotAllowed('GET'))
		const ticket = url.searchParams.get('ticket') ?? ''
		const ecid = ticket.split('.')[0] ?? ''
		if (!ecid.startsWith('ec_'))
			return yield* Effect.fail(signatureError('bad_ticket'))
		return yield* durableObject(
			'key-routes.handleExecutionContextKeyRoute.fetch',
			() => sessionStub(env, ecid).fetch(request),
		).pipe(Effect.mapError(outboundCause))
	}
	if (path === `${executionContextsBasePath}/connect-ticket`) {
		if (request.method !== 'POST')
			return yield* Effect.fail(methodNotAllowed('POST'))
		const body = yield* readBody(request)
		const signature = parseEcpSignatureHeader(
			request.headers.get(ecpSignatureHeader),
		)
		if (!signature)
			return yield* Effect.fail(signatureError('missing_signature'))
		const row = yield* getExecutionContext(env.APP_DB, signature.ec)
		if (!row) return yield* Effect.fail(signatureError('unknown_context'))
		yield* verifySigned({
			request,
			url,
			body,
			publicKeyJwk: parsePublicKey(row),
			expectedEc: row.id,
		})
		if (row.revoked_at) {
			return yield* Effect.fail(
				new ApiError({
					status: 403,
					code: 'unauthorized',
					message: `This execution context was revoked (${row.revoked_reason ?? 'revoked'}).`,
					details: { reason: 'revoked' },
				}),
			)
		}
		const issued = yield* durableObject<
			Awaited<ReturnType<ReturnType<typeof sessionStub>['issueConnectTicket']>>
		>('key-routes.handleExecutionContextKeyRoute.issueConnectTicket', () =>
			sessionStub(env, row.id).issueConnectTicket({
				snapshot: snapshotOf(row),
				nonce: signature.n,
			}),
		).pipe(Effect.mapError(outboundCause))
		if (!issued.ok) {
			if (issued.code === 'rate_limited') {
				return yield* Effect.fail(
					new ApiError({
						status: 429,
						code: 'rate_limited',
						message: 'Too many connect tickets. Back off and retry.',
					}),
				)
			}
			return yield* Effect.fail(signatureError(issued.code))
		}
		return json({
			ticket: issued.ticket,
			expiresAt: new Date(issued.expiresAt).toISOString(),
		})
	}

	if (path === `${executionContextsBasePath}/commands`) {
		if (request.method !== 'POST')
			return yield* Effect.fail(methodNotAllowed('POST'))
		return json(yield* setCommandsFromMachine({ request, url, env }))
	}
	if (path === `${executionContextsBasePath}/capabilities`) {
		if (request.method !== 'POST')
			return yield* Effect.fail(methodNotAllowed('POST'))
		return json(yield* syncCapabilitiesFromMachine({ request, url, env }))
	}

	const api = yield* legacy(
		'key-routes.handleExecutionContextKeyRoute.authenticateApiRequest',
		() =>
			authenticateApiRequest({
				request,
				env,
				appOrigin: input.appOrigin,
				waitUntil: input.waitUntil,
				allowMcpOauth: true,
			}),
	)
	const caller = api.callerContext.request
	if (!caller?.actor)
		return yield* Effect.fail(signatureError('person_required', 403))
	const userId = caller.actor.userId
	if (
		!(yield* isExecutionContextsEnabledFor(env.APP_DB, userId, caller.org.id))
	) {
		return yield* Effect.fail(featureDisabled())
	}
	if (path === `${executionContextsBasePath}/login`) {
		if (request.method !== 'POST')
			return yield* Effect.fail(methodNotAllowed('POST'))
		return json(yield* recordLoginFromMachine({ request, url, env, caller }))
	}
	{
		const attempt4 = yield* Effect.exit(
			Effect.gen(function* () {
				yield* legacy(
					'key-routes.handleExecutionContextKeyRoute.authorizeOrgWide',
					() =>
						authorizeOrgWide(
							{ env, request: caller },
							'execution_context:create',
						),
				)
			}),
		)
		if (Exit.isFailure(attempt4)) {
			const error = Cause.squash(attempt4.cause)

			return yield* Effect.fail(registrationAuthorizationError(error))
		}
	}

	if (path === `${executionContextsBasePath}/registration-challenge`) {
		if (request.method !== 'POST')
			return yield* Effect.fail(methodNotAllowed('POST'))
		const challenge = randomToken()
		const now = yield* Clock.currentTimeMillis
		yield* Effect.gen(function* () {
			const argument5 = {
				challengeHash: yield* legacy(
					'key-routes.handleExecutionContextKeyRoute.sha256Base64Url',
					() => sha256Base64Url(challenge),
				),
				userId,
				orgId: caller.org.id,
				now,
			}
			return yield* createRegistrationChallenge(env.APP_DB, argument5)
		})
		return json({
			challenge,
			expiresAt: new Date(now + 5 * 60_000).toISOString(),
		})
	}

	// POST /v1/execution-contexts: register.
	const body = yield* readBody(request)
	const attempt6 = yield* Effect.exit(
		Effect.sync(() => JSON.parse(new TextDecoder().decode(body))),
	)
	if (Exit.isFailure(attempt6)) {
		return yield* Effect.fail(invalidRequest('Body must be JSON.'))
	}
	const parsed = attempt6.value
	const name = typeof parsed.name === 'string' ? parsed.name.trim() : ''
	if (!contextNamePattern.test(name)) {
		return yield* Effect.fail(
			invalidRequest(
				'name must be 1-63 lowercase letters, digits or dashes, starting with a letter or digit.',
			),
		)
	}
	const key = yield* Effect.exit(
		Effect.sync(() => normalizeEd25519PublicJwk(parsed.publicKeyJwk)),
	)
	const publicKeyJwk = Exit.isSuccess(key) ? key.value : null
	if (!publicKeyJwk) {
		return yield* Effect.fail(
			invalidRequest('publicKeyJwk must be an Ed25519 public JWK.'),
		)
	}
	const thumbprint = yield* legacy(
		'key-routes.handleExecutionContextKeyRoute.ed25519JwkThumbprint',
		() => ed25519JwkThumbprint(publicKeyJwk),
	)
	yield* verifySigned({
		request,
		url,
		body,
		publicKeyJwk,
		expectedEc: thumbprint,
	})
	const challenge = parsed.challenge
	if (typeof challenge !== 'string') {
		return yield* Effect.fail(invalidRequest('challenge is required.'))
	}
	const consumed = yield* Effect.gen(function* () {
		const argument8 = {
			challengeHash: yield* legacy(
				'key-routes.handleExecutionContextKeyRoute.sha256Base64Url',
				() => sha256Base64Url(challenge),
			),
			now: yield* Clock.currentTimeMillis,
		}
		return yield* consumeRegistrationChallenge(env.APP_DB, argument8)
	})
	if (
		!consumed ||
		consumed.user_id !== userId ||
		consumed.org_id !== caller.org.id
	) {
		return yield* Effect.fail(signatureError('challenge_invalid'))
	}
	if (yield* getExecutionContextByThumbprint(env.APP_DB, thumbprint)) {
		return yield* Effect.fail(
			new ApiError({
				status: 409,
				code: 'invalid_request',
				message:
					'This key is already registered. Rotate the key with `kody context rotate-key` or revoke the old context first.',
			}),
		)
	}
	const id = newExecutionContextId()
	const grant = ecpDefaultGrant
	const row = {
		id,
		org_id: caller.org.id,
		operator_user_id: userId,
		name,
		public_key_jwk: JSON.stringify(publicKeyJwk),
		thumbprint,
		created_at: new Date(yield* Clock.currentTimeMillis).toISOString(),
		client_name:
			typeof parsed.client?.name === 'string'
				? parsed.client.name.slice(0, 80)
				: null,
		client_version:
			typeof parsed.client?.version === 'string'
				? parsed.client.version.slice(0, 40)
				: null,
		capabilities_json: parsed.capabilities
			? JSON.stringify(parsed.capabilities).slice(0, 8192)
			: null,
		grant_json: JSON.stringify(grant),
		grant_version: 1,
		...boxLoginColumns(caller),
		login_checked_at: new Date(yield* Clock.currentTimeMillis).toISOString(),
	}
	const [entitlement, seats] = yield* Effect.all(
		[
			legacy(
				'key-routes.handleExecutionContextKeyRoute.getCachedUserEntitlement',
				() =>
					getCachedUserEntitlement(env.APP_DB, {
						userId: caller.org.id,
						email: entitlementEmailForOwner(api.callerContext, caller.org.id),
					}),
			),
			legacy('key-routes.handleExecutionContextKeyRoute.countLiveSeats', () =>
				countLiveSeats(env.APP_DB, caller.org.id),
			),
		],
		{ concurrency: 'unbounded' },
	)
	const perSeat =
		resolveEntitlementLimits(entitlement).maxExecutionContextsPerSeat
	const caps = {
		perOperator: perSeat,
		perOrg: executionContextOrgLimit({
			plan: entitlement.plan,
			perSeat,
			seats,
		}),
	}
	{
		const attempt9 = yield* Effect.exit(
			Effect.gen(function* () {
				if (!(yield* insertExecutionContext(env.APP_DB, row, caps))) {
					const live = yield* countLiveOwnedContexts(env.APP_DB, {
						orgId: caller.org.id,
						operatorUserId: userId,
					})
					const orgSlug = caller.org.slug ?? caller.org.id
					const scope = live.operator >= caps.perOperator ? 'seat' : 'org'
					const current = scope === 'seat' ? live.operator : live.org
					return yield* Effect.fail(
						new ApiError({
							status: 429,
							code: 'entitlement_limit',
							message: buildExecutionContextLimitMessage({
								scope,
								plan: entitlement.plan,
								perSeat,
								seats,
								current,
								orgSlug,
							}),
							details: {
								code: entitlementLimitErrorCode,
								resource:
									scope === 'seat'
										? 'execution_contexts_per_seat'
										: 'execution_contexts_per_org',
								plan: entitlement.plan,
								limit: scope === 'seat' ? caps.perOperator : caps.perOrg,
								current,
								orgSlug,
							},
						}),
					)
				}
			}),
		)
		if (Exit.isFailure(attempt9)) {
			const error = Cause.squash(attempt9.cause)

			if (String(error).includes('UNIQUE')) {
				return yield* Effect.fail(
					new ApiError({
						status: 409,
						code: 'invalid_request',
						message: `A context named ${name} already exists in this org. Pick another name.`,
						cause: error,
					}),
				)
			}
			return yield* Effect.fail(error)
		}
	}
	const counts = yield* chainCounts(env.APP_DB, [id])
	return json(
		{
			ecid: id,
			name,
			thumbprint,
			owner: { orgId: caller.org.id, orgSlug: caller.org.slug },
			grant,
			grantVersion: 1,
			currentServerKid: currentServerKid(env),
			chainUsage: { inMyChain: false, chainCount: counts.get(id) ?? 0 },
			nextSteps: registrationNextSteps({ name }),
			notice: registrationTrustNotice(),
		},
		{ status: 201 },
	)
})

function currentServerKid(env: Pick<Env, 'ECP_FRAME_SIGNING_KEYS'>) {
	return documentKids(serverKeySetDocument(env))[0] ?? null
}

function randomToken() {
	const bytes = crypto.getRandomValues(new Uint8Array(32))
	return btoa(String.fromCharCode(...bytes))
		.replaceAll('+', '-')
		.replaceAll('/', '_')
		.replace(/=+$/, '')
}

function methodNotAllowed(allow: string) {
	return new ApiError({
		status: 405,
		code: 'method_not_allowed',
		message: `Use ${allow}.`,
		headers: { Allow: allow },
	})
}

/**
 * Login check (ADR 0096): signed with the context key and authenticated with
 * the box's current Bearer login, so only this machine can say who it is
 * logged in as. The login must be the operator or one of their profiles.
 */
const recordLoginFromMachine = Effect.fn('key-routes.recordLoginFromMachine')(
	function* (input: {
		request: Request
		url: URL
		env: Env
		caller: Parameters<typeof boxLoginColumns>[0] & { org: { id: string } }
	}) {
		const { request, url, env, caller } = input
		const body = yield* readBody(request)
		const signature = parseEcpSignatureHeader(
			request.headers.get(ecpSignatureHeader),
		)
		if (!signature)
			return yield* Effect.fail(signatureError('missing_signature'))
		const row = yield* getExecutionContext(env.APP_DB, signature.ec)
		if (!row) return yield* Effect.fail(signatureError('unknown_context'))
		yield* verifySigned({
			request,
			url,
			body,
			publicKeyJwk: parsePublicKey(row),
			expectedEc: row.id,
		})
		if (row.revoked_at) {
			return yield* Effect.fail(
				new ApiError({
					status: 403,
					code: 'unauthorized',
					message: `This execution context was revoked (${row.revoked_reason ?? 'revoked'}).`,
					details: { reason: 'revoked' },
				}),
			)
		}
		if (
			row.org_id !== caller.org.id ||
			caller.actor?.userId !== row.operator_user_id
		) {
			return yield* Effect.fail(
				new ApiError({
					status: 403,
					code: 'unauthorized',
					message:
						'Log this machine in as its operator, or one of their agent profiles, in the org it is registered in.',
					details: { reason: 'not_operator' },
				}),
			)
		}
		const nonce = yield* durableObject<
			Awaited<ReturnType<ReturnType<typeof sessionStub>['consumeMachineNonce']>>
		>('key-routes.recordLoginFromMachine.consumeMachineNonce', () =>
			sessionStub(env, row.id).consumeMachineNonce({
				nonce: signature.n,
			}),
		).pipe(Effect.mapError(outboundCause))
		if (!nonce.ok) return yield* Effect.fail(signatureError(nonce.code))
		const login = boxLoginColumns(caller)
		const checkedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
		const changed =
			login.login_kind !== row.login_kind ||
			login.login_profile_id !== (row.login_profile_id ?? null) ||
			login.login_token_id !== (row.login_token_id ?? null)
		yield* d1('key-routes.recordLoginFromMachine.run', () =>
			env.APP_DB.prepare(
				`UPDATE execution_contexts SET login_kind = ?, login_user_id = ?,
			login_profile_id = ?, login_token_id = ?, login_checked_at = ?
		WHERE id = ?`,
			)
				.bind(
					login.login_kind,
					login.login_user_id,
					login.login_profile_id,
					login.login_token_id,
					checkedAt,
					row.id,
				)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		const fresh = { ...row, ...login, login_checked_at: checkedAt }
		if (changed) yield* refreshContextNotices(env.APP_DB, fresh, row.org_id)
		return {
			id: row.id,
			login: {
				kind: login.login_kind,
				profileId: login.login_profile_id,
				checkedAt,
			},
			changed,
		}
	},
)

/** A request signed with the context key: only the machine itself can send it. */
const readMachineRequest = Effect.fn('key-routes.readMachineRequest')(
	function* (input: { request: Request; url: URL; env: Env }) {
		const { request, url, env } = input
		const body = yield* readBody(request)
		const signature = parseEcpSignatureHeader(
			request.headers.get(ecpSignatureHeader),
		)
		if (!signature)
			return yield* Effect.fail(signatureError('missing_signature'))
		const row = yield* getExecutionContext(env.APP_DB, signature.ec)
		if (!row) return yield* Effect.fail(signatureError('unknown_context'))
		yield* verifySigned({
			request,
			url,
			body,
			publicKeyJwk: parsePublicKey(row),
			expectedEc: row.id,
		})
		if (row.revoked_at) {
			return yield* Effect.fail(
				new ApiError({
					status: 403,
					code: 'unauthorized',
					message: `This execution context was revoked (${row.revoked_reason ?? 'revoked'}).`,
					details: { reason: 'revoked' },
				}),
			)
		}
		const session = sessionStub(env, row.id)
		let parsed: unknown
		{
			const attempt10 = yield* Effect.exit(
				Effect.sync(() => {
					parsed = JSON.parse(new TextDecoder().decode(body))
				}),
			)
			if (Exit.isFailure(attempt10)) {
				parsed = null
			}
		}
		return { row, signature, session, parsed }
	},
)

const maxAuditNames = 8

function auditNames(key: string, names: ReadonlyArray<string>) {
	if (names.length === 0) return {}
	return {
		[key]: names.slice(0, maxAuditNames),
		...(names.length > maxAuditNames
			? { [`${key}More`]: names.length - maxAuditNames }
			: {}),
	}
}

/**
 * Machine access: the machine reports the named commands and local network
 * destinations its local policy defines, signed with the context key, so only
 * the machine can add or widen one. Send `{}` to read what Kody has.
 */
const syncCapabilitiesFromMachine = Effect.fn(
	'key-routes.syncCapabilitiesFromMachine',
)(function* (input: { request: Request; url: URL; env: Env }) {
	const { row, signature, session, parsed } = yield* readMachineRequest(input)
	const view = Effect.fn('key-routes.view')(function* (changes?: {
		added: Array<string>
		changed: Array<string>
		removed: Array<string>
	}) {
		return {
			id: row.id,
			name: row.name,
			capabilities: (yield* listMachineDefinedCapabilities(
				input.env.APP_DB,
				row.id,
			)).map((capability) => ({
				id: capability.id,
				kind: capability.kind,
				name: capability.name,
				description: capability.description,
			})),
			...(changes ? { changes } : {}),
		}
	})
	const reported = (parsed as { capabilities?: unknown } | null)?.capabilities
	if (reported === undefined && parsed && typeof parsed === 'object') {
		return yield* view()
	}
	const defined = parseMachineDefinedCapabilities(reported)
	if (typeof defined === 'string') {
		return yield* Effect.fail(
			new ApiError({
				status: 400,
				code: 'invalid_request',
				message: defined,
			}),
		)
	}
	const nonce = yield* durableObject<
		Awaited<ReturnType<ReturnType<typeof sessionStub>['consumeMachineNonce']>>
	>('key-routes.syncCapabilitiesFromMachine.consumeMachineNonce', () =>
		session.consumeMachineNonce({ nonce: signature.n }),
	).pipe(Effect.mapError(outboundCause))
	if (!nonce.ok) return yield* Effect.fail(signatureError(nonce.code))
	const changes = yield* syncMachineDefinedCapabilities(
		input.env.APP_DB,
		row,
		defined,
	)
	if (changes.added.length + changes.changed.length + changes.removed.length) {
		yield* durableObject(
			'key-routes.syncCapabilitiesFromMachine.recordAudit',
			() =>
				session.recordAudit({
					event: 'machine_capabilities_changed',
					actor: { userId: row.operator_user_id, handle: null },
					orgId: row.org_id,
					// Audit detail is cut at 2048 characters, so long lists are counted, not listed.
					detail: {
						source: 'machine',
						...auditNames('added', changes.added),
						...auditNames('changed', changes.changed),
						...auditNames('removed', changes.removed),
					},
				}),
		).pipe(Effect.mapError(outboundCause))
	}
	return yield* view(changes)
})

/**
 * Host commands opt-in (ADR 0093). Signed with the context key, so only the
 * machine itself can turn commands on; it may also turn them off. Website and
 * API callers can only turn them off (executionContextUpdate).
 */
const setCommandsFromMachine = Effect.fn('key-routes.setCommandsFromMachine')(
	function* (input: { request: Request; url: URL; env: Env }) {
		const { env } = input
		const { row, signature, session, parsed } = yield* readMachineRequest(input)
		const enabled = (parsed as { enabled?: unknown } | null)?.enabled
		if (enabled === undefined && parsed && typeof parsed === 'object') {
			const commands = parseGrant(row).commands ?? { enabled: false }
			return {
				id: row.id,
				name: row.name,
				commands,
				grantVersion: row.grant_version,
			}
		}
		if (typeof enabled !== 'boolean') {
			return yield* Effect.fail(
				new ApiError({
					status: 400,
					code: 'invalid_request',
					message: 'Send {"enabled": true} or {"enabled": false}.',
				}),
			)
		}
		const nonce = yield* durableObject<
			Awaited<ReturnType<ReturnType<typeof sessionStub>['consumeMachineNonce']>>
		>('key-routes.setCommandsFromMachine.consumeMachineNonce', () =>
			session.consumeMachineNonce({ nonce: signature.n }),
		).pipe(Effect.mapError(outboundCause))
		if (!nonce.ok) return yield* Effect.fail(signatureError(nonce.code))
		const current = parseGrant(row)
		const wasOn = current.commands?.enabled === true
		const grant = {
			...current,
			commands: enabled
				? {
						enabled: true,
						enabledAt: wasOn
							? (current.commands?.enabledAt ??
								new Date(yield* Clock.currentTimeMillis).toISOString())
							: new Date(yield* Clock.currentTimeMillis).toISOString(),
					}
				: { enabled: false, enabledAt: null },
		}
		const grantVersion = row.grant_version + 1
		const update = yield* d1('key-routes.setCommandsFromMachine.run', () =>
			env.APP_DB.prepare(
				`UPDATE execution_contexts SET grant_json = ?, grant_version = ? WHERE id = ? AND grant_version = ?`,
			)
				.bind(JSON.stringify(grant), grantVersion, row.id, row.grant_version)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		if ((update.meta?.changes ?? 0) === 0) {
			// The grant changed since we read it (e.g. turned off on the website):
			// never overwrite that with an older snapshot.
			return yield* Effect.fail(
				new ApiError({
					status: 409,
					code: 'invalid_request',
					message:
						'The context grant changed while this request ran. Run `kody context commands status`, then try again.',
				}),
			)
		}
		if (enabled) yield* ensureShellCapability(env.APP_DB, row)
		yield* refreshOpenShellNotice(env.APP_DB, {
			...row,
			grant_json: JSON.stringify(grant),
		})
		yield* durableObject('key-routes.setCommandsFromMachine.updateGrant', () =>
			session.updateGrant({
				snapshot: { ...snapshotOf(row), grant, grantVersion },
			}),
		).pipe(Effect.mapError(outboundCause))
		if (wasOn !== enabled) {
			yield* durableObject(
				'key-routes.setCommandsFromMachine.recordAudit',
				() =>
					session.recordAudit({
						event: enabled ? 'commands_enabled' : 'commands_disabled',
						actor: { userId: row.operator_user_id, handle: null },
						orgId: row.org_id,
						detail: { source: 'machine' },
					}),
			).pipe(Effect.mapError(outboundCause))
		}
		return {
			id: row.id,
			name: row.name,
			commands: grant.commands,
			grantVersion,
		}
	},
)

/** The box login (ADR 0096) a registering or rebinding credential gives. */
export function boxLoginColumns(caller: {
	actor: { userId: string } | null
	credential: { kind: string; id: string | null; profileId?: string | null }
}) {
	const profileId = caller.credential.profileId ?? null
	return {
		login_kind: profileId ? ('profile' as const) : ('person' as const),
		login_user_id: caller.actor?.userId ?? null,
		login_profile_id: profileId,
		login_token_id:
			caller.credential.kind === 'api-token' || caller.credential.kind === 'cli'
				? caller.credential.id
				: null,
	}
}
