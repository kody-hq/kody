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
import { recordClientVersion } from '#worker/usage/client-version-telemetry.ts'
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
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

/** Key-authenticated routes (protocol 3.1) that sit outside the Bearer pipeline. */
const executionContextsBasePath = '/v1/execution-contexts'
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

function featureDisabled() {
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
	try {
		const payload = JSON.parse(
			atob(document.p.replaceAll('-', '+').replaceAll('_', '/')),
		) as { keys: Array<{ kid: string }> }
		return payload.keys.map((key) => key.kid)
	} catch {
		return []
	}
}

/**
 * The committed key set that publishes this deployment's frame signing key:
 * the test set only when the configured signer is a test key, so production
 * (and any misconfigured env) serves the production set.
 */
export function serverKeySetDocument(env: Pick<Env, 'ECP_FRAME_SIGNING_KEYS'>) {
	let kids: Array<string> = []
	try {
		kids = env.ECP_FRAME_SIGNING_KEYS
			? parseFrameSigningKeys(env.ECP_FRAME_SIGNING_KEYS).map((key) => key.kid)
			: []
	} catch {
		kids = []
	}
	return kids.length > 0 && kids.every((kid) => testServerKids.has(kid))
		? testServerKeys
		: productionServerKeys
}

async function readBody(request: Request) {
	const body = await readRequestBodyUpTo(request, maxRegisterBodyBytes)
	if (!body.ok) {
		throw new ApiError({
			status: 413,
			code: 'payload_too_large',
			message: 'Request body is too large.',
		})
	}
	return body.bytes
}

function signatureError(code: string, status = 401) {
	return new ApiError({
		status,
		code: 'unauthorized',
		message: `Execution context signature rejected (${code}).`,
		details: { reason: code },
	})
}

async function verifySigned(input: {
	request: Request
	url: URL
	body: Uint8Array
	publicKeyJwk: Ed25519PublicJwk
	expectedEc: string
}) {
	const signature = parseEcpSignatureHeader(
		input.request.headers.get(ecpSignatureHeader),
	)
	if (!signature) throw signatureError('missing_signature')
	if (signature.ec !== input.expectedEc) throw signatureError('wrong_context')
	const verdict = await verifyEcpHttpSignature({
		signature,
		method: input.request.method,
		pathAndQuery: `${input.url.pathname}${input.url.search}`,
		body: input.body,
		publicKey: await importEd25519PublicKey(input.publicKeyJwk),
	})
	if (verdict !== 'ok') throw signatureError(verdict)
	return signature
}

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

export async function handleExecutionContextKeyRoute(input: {
	request: Request
	url: URL
	env: Env
	appOrigin: string
	waitUntil: (promise: Promise<unknown>) => void
}): Promise<Response> {
	const { request, url, env } = input
	const path = url.pathname
	if (path === `${executionContextsBasePath}/server-keys`) {
		if (request.method !== 'GET') throw methodNotAllowed('GET')
		return Response.json(serverKeySetDocument(env), {
			headers: { 'Cache-Control': 'public, max-age=300' },
		})
	}
	if (path === `${executionContextsBasePath}/connect`) {
		if (request.method !== 'GET') throw methodNotAllowed('GET')
		const ticket = url.searchParams.get('ticket') ?? ''
		const ecid = ticket.split('.')[0] ?? ''
		if (!ecid.startsWith('ec_')) throw signatureError('bad_ticket')
		// No signal: the deadline covers only the wait for the 101.
		return await withDeadline(
			{
				label: 'execution_context.connect_upgrade',
				timeoutMs: outboundTimeoutMs.http,
			},
			() => sessionStub(env, ecid).fetch(request),
		)
	}
	if (path === `${executionContextsBasePath}/connect-ticket`) {
		if (request.method !== 'POST') throw methodNotAllowed('POST')
		const body = await readBody(request)
		const signature = parseEcpSignatureHeader(
			request.headers.get(ecpSignatureHeader),
		)
		if (!signature) throw signatureError('missing_signature')
		const row = await getExecutionContext(env.APP_DB, signature.ec)
		if (!row) throw signatureError('unknown_context')
		await verifySigned({
			request,
			url,
			body,
			publicKeyJwk: parsePublicKey(row),
			expectedEc: row.id,
		})
		if (row.revoked_at) {
			throw new ApiError({
				status: 403,
				code: 'unauthorized',
				message: `This execution context was revoked (${row.revoked_reason ?? 'revoked'}).`,
				details: { reason: 'revoked' },
			})
		}
		const issued = await withDeadline(
			{
				label: 'session.issue_connect_ticket',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
				sessionStub(env, row.id).issueConnectTicket({
					snapshot: snapshotOf(row),
					nonce: signature.n,
				}),
		)
		if (!issued.ok) {
			if (issued.code === 'rate_limited') {
				throw new ApiError({
					status: 429,
					code: 'rate_limited',
					message: 'Too many connect tickets. Back off and retry.',
				})
			}
			throw signatureError(issued.code)
		}
		input.waitUntil(
			recordClientVersion({
				env,
				headers: request.headers,
				surface: 'api',
				userId: () => row.operator_user_id,
			}),
		)
		return json({
			ticket: issued.ticket,
			expiresAt: new Date(issued.expiresAt).toISOString(),
		})
	}

	if (path === `${executionContextsBasePath}/commands`) {
		if (request.method !== 'POST') throw methodNotAllowed('POST')
		return json(await setCommandsFromMachine({ request, url, env }))
	}
	if (path === `${executionContextsBasePath}/capabilities`) {
		if (request.method !== 'POST') throw methodNotAllowed('POST')
		return json(await syncCapabilitiesFromMachine({ request, url, env }))
	}
	if (
		path === `${executionContextsBasePath}/login` &&
		request.method === 'GET'
	) {
		const { row, signature, session } = await readMachineRequest({
			request,
			url,
			env,
		})
		const nonce = await withDeadline(
			{
				label: 'session.consume_machine_nonce',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() => session.consumeMachineNonce({ nonce: signature.n }),
		)
		if (!nonce.ok) throw signatureError(nonce.code)
		return json(
			{ operatorUserId: row.operator_user_id },
			{
				headers: { 'Cache-Control': 'private, no-store' },
			},
		)
	}

	const api = await authenticateApiRequest({
		request,
		env,
		appOrigin: input.appOrigin,
		waitUntil: input.waitUntil,
		allowMcpOauth: true,
	})
	const caller = api.callerContext.request
	if (!caller?.actor) throw signatureError('person_required', 403)
	const userId = caller.actor.userId
	if (
		!(await isExecutionContextsEnabledFor(env.APP_DB, userId, caller.org.id))
	) {
		throw featureDisabled()
	}
	if (path === `${executionContextsBasePath}/login`) {
		if (request.method !== 'POST') throw methodNotAllowed('POST')
		return json(await recordLoginFromMachine({ request, url, env, caller }))
	}
	try {
		await authorizeOrgWide({ env, request: caller }, 'execution_context:create')
	} catch (error) {
		throw registrationAuthorizationError(error)
	}

	if (path === `${executionContextsBasePath}/registration-challenge`) {
		if (request.method !== 'POST') throw methodNotAllowed('POST')
		const challenge = randomToken()
		const now = Date.now()
		await createRegistrationChallenge(env.APP_DB, {
			challengeHash: await sha256Base64Url(challenge),
			userId,
			orgId: caller.org.id,
			now,
		})
		return json({
			challenge,
			expiresAt: new Date(now + 5 * 60_000).toISOString(),
		})
	}

	// POST /v1/execution-contexts: register.
	const body = await readBody(request)
	let parsed: {
		name?: unknown
		publicKeyJwk?: unknown
		challenge?: unknown
		capabilities?: unknown
		client?: { name?: unknown; version?: unknown }
	}
	try {
		parsed = JSON.parse(new TextDecoder().decode(body))
	} catch {
		throw invalidRequest('Body must be JSON.')
	}
	const name = typeof parsed.name === 'string' ? parsed.name.trim() : ''
	if (!contextNamePattern.test(name)) {
		throw invalidRequest(
			'name must be 1-63 lowercase letters, digits or dashes, starting with a letter or digit.',
		)
	}
	let publicKeyJwk: Ed25519PublicJwk | null = null
	try {
		publicKeyJwk = normalizeEd25519PublicJwk(parsed.publicKeyJwk)
	} catch {
		publicKeyJwk = null
	}
	if (!publicKeyJwk) {
		throw invalidRequest('publicKeyJwk must be an Ed25519 public JWK.')
	}
	const thumbprint = await ed25519JwkThumbprint(publicKeyJwk)
	await verifySigned({
		request,
		url,
		body,
		publicKeyJwk,
		expectedEc: thumbprint,
	})
	if (typeof parsed.challenge !== 'string') {
		throw invalidRequest('challenge is required.')
	}
	const consumed = await consumeRegistrationChallenge(env.APP_DB, {
		challengeHash: await sha256Base64Url(parsed.challenge),
		now: Date.now(),
	})
	if (
		!consumed ||
		consumed.user_id !== userId ||
		consumed.org_id !== caller.org.id
	) {
		throw signatureError('challenge_invalid')
	}
	if (await getExecutionContextByThumbprint(env.APP_DB, thumbprint)) {
		throw new ApiError({
			status: 409,
			code: 'invalid_request',
			message:
				'This key is already registered. Rotate the key with `kody context rotate-key` or revoke the old context first.',
		})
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
		created_at: new Date().toISOString(),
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
		login_checked_at: new Date().toISOString(),
	}
	const [entitlement, seats] = await Promise.all([
		getCachedUserEntitlement(env.APP_DB, {
			userId: caller.org.id,
			email: entitlementEmailForOwner(api.callerContext, caller.org.id),
		}),
		countLiveSeats(env.APP_DB, caller.org.id),
	])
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
	try {
		if (!(await insertExecutionContext(env.APP_DB, row, caps))) {
			const live = await countLiveOwnedContexts(env.APP_DB, {
				orgId: caller.org.id,
				operatorUserId: userId,
			})
			const orgSlug = caller.org.slug ?? caller.org.id
			const scope = live.operator >= caps.perOperator ? 'seat' : 'org'
			const current = scope === 'seat' ? live.operator : live.org
			throw new ApiError({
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
			})
		}
	} catch (error) {
		if (String(error).includes('UNIQUE')) {
			throw new ApiError({
				status: 409,
				code: 'invalid_request',
				message: `A context named ${name} already exists in this org. Pick another name.`,
				cause: error,
			})
		}
		throw error
	}
	const counts = await chainCounts(env.APP_DB, [id])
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
}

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
async function recordLoginFromMachine(input: {
	request: Request
	url: URL
	env: Env
	caller: Parameters<typeof boxLoginColumns>[0] & { org: { id: string } }
}) {
	const { request, url, env, caller } = input
	const body = await readBody(request)
	const signature = parseEcpSignatureHeader(
		request.headers.get(ecpSignatureHeader),
	)
	if (!signature) throw signatureError('missing_signature')
	const row = await getExecutionContext(env.APP_DB, signature.ec)
	if (!row) throw signatureError('unknown_context')
	await verifySigned({
		request,
		url,
		body,
		publicKeyJwk: parsePublicKey(row),
		expectedEc: row.id,
	})
	if (row.revoked_at) {
		throw new ApiError({
			status: 403,
			code: 'unauthorized',
			message: `This execution context was revoked (${row.revoked_reason ?? 'revoked'}).`,
			details: { reason: 'revoked' },
		})
	}
	if (
		row.org_id !== caller.org.id ||
		caller.actor?.userId !== row.operator_user_id
	) {
		throw new ApiError({
			status: 403,
			code: 'unauthorized',
			message:
				'Log this machine in as its operator, or one of their agent profiles, in the org it is registered in.',
			details: { reason: 'not_operator' },
		})
	}
	const nonce = await withDeadline(
		{
			label: 'session.consume_machine_nonce',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			sessionStub(env, row.id).consumeMachineNonce({
				nonce: signature.n,
			}),
	)
	if (!nonce.ok) throw signatureError(nonce.code)
	const login = boxLoginColumns(caller)
	const checkedAt = new Date().toISOString()
	const changed =
		login.login_kind !== row.login_kind ||
		login.login_profile_id !== (row.login_profile_id ?? null) ||
		login.login_token_id !== (row.login_token_id ?? null)
	await env.APP_DB.prepare(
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
		.run()
	const fresh = { ...row, ...login, login_checked_at: checkedAt }
	if (changed)
		await refreshContextNotices(env.APP_DB, fresh, row.org_id, { notify: env })
	return {
		id: row.id,
		login: {
			kind: login.login_kind,
			profileId: login.login_profile_id,
			checkedAt,
		},
		changed,
	}
}

/** A request signed with the context key: only the machine itself can send it. */
async function readMachineRequest(input: {
	request: Request
	url: URL
	env: Env
}) {
	const { request, url, env } = input
	const body = await readBody(request)
	const signature = parseEcpSignatureHeader(
		request.headers.get(ecpSignatureHeader),
	)
	if (!signature) throw signatureError('missing_signature')
	const row = await getExecutionContext(env.APP_DB, signature.ec)
	if (!row) throw signatureError('unknown_context')
	await verifySigned({
		request,
		url,
		body,
		publicKeyJwk: parsePublicKey(row),
		expectedEc: row.id,
	})
	if (row.revoked_at) {
		throw new ApiError({
			status: 403,
			code: 'unauthorized',
			message: `This execution context was revoked (${row.revoked_reason ?? 'revoked'}).`,
			details: { reason: 'revoked' },
		})
	}
	const session = sessionStub(env, row.id)
	let parsed: unknown
	try {
		parsed = JSON.parse(new TextDecoder().decode(body))
	} catch {
		parsed = null
	}
	return { row, signature, session, parsed }
}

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
async function syncCapabilitiesFromMachine(input: {
	request: Request
	url: URL
	env: Env
}) {
	const { row, signature, session, parsed } = await readMachineRequest(input)
	const view = async (changes?: {
		added: Array<string>
		changed: Array<string>
		removed: Array<string>
	}) => ({
		id: row.id,
		name: row.name,
		capabilities: (
			await listMachineDefinedCapabilities(input.env.APP_DB, row.id)
		).map((capability) => ({
			id: capability.id,
			kind: capability.kind,
			name: capability.name,
			description: capability.description,
		})),
		...(changes ? { changes } : {}),
	})
	const reported = (parsed as { capabilities?: unknown } | null)?.capabilities
	if (reported === undefined && parsed && typeof parsed === 'object') {
		return await view()
	}
	const defined = parseMachineDefinedCapabilities(reported)
	if (typeof defined === 'string') {
		throw new ApiError({
			status: 400,
			code: 'invalid_request',
			message: defined,
		})
	}
	const nonce = await withDeadline(
		{
			label: 'session.consume_machine_nonce',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() => session.consumeMachineNonce({ nonce: signature.n }),
	)
	if (!nonce.ok) throw signatureError(nonce.code)
	const changes = await syncMachineDefinedCapabilities(
		input.env.APP_DB,
		row,
		defined,
	)
	if (changes.added.length + changes.changed.length + changes.removed.length) {
		await withDeadline(
			{
				label: 'session.record_audit',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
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
		)
	}
	return await view(changes)
}

/**
 * Host commands opt-in (ADR 0093). Signed with the context key, so only the
 * machine itself can turn commands on; it may also turn them off. Website and
 * API callers can only turn them off (executionContextUpdate).
 */
async function setCommandsFromMachine(input: {
	request: Request
	url: URL
	env: Env
}) {
	const { env } = input
	const { row, signature, session, parsed } = await readMachineRequest(input)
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
		throw new ApiError({
			status: 400,
			code: 'invalid_request',
			message: 'Send {"enabled": true} or {"enabled": false}.',
		})
	}
	const nonce = await withDeadline(
		{
			label: 'session.consume_machine_nonce',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() => session.consumeMachineNonce({ nonce: signature.n }),
	)
	if (!nonce.ok) throw signatureError(nonce.code)
	const current = parseGrant(row)
	const wasOn = current.commands?.enabled === true
	const grant = {
		...current,
		commands: enabled
			? {
					enabled: true,
					enabledAt: wasOn
						? (current.commands?.enabledAt ?? new Date().toISOString())
						: new Date().toISOString(),
				}
			: { enabled: false, enabledAt: null },
	}
	const grantVersion = row.grant_version + 1
	const update = await env.APP_DB.prepare(
		`UPDATE execution_contexts SET grant_json = ?, grant_version = ? WHERE id = ? AND grant_version = ?`,
	)
		.bind(JSON.stringify(grant), grantVersion, row.id, row.grant_version)
		.run()
	if ((update.meta?.changes ?? 0) === 0) {
		// The grant changed since we read it (e.g. turned off on the website):
		// never overwrite that with an older snapshot.
		throw new ApiError({
			status: 409,
			code: 'invalid_request',
			message:
				'The context grant changed while this request ran. Run `kody context commands status`, then try again.',
		})
	}
	if (enabled) await ensureShellCapability(env.APP_DB, row)
	await refreshOpenShellNotice(
		env.APP_DB,
		{ ...row, grant_json: JSON.stringify(grant) },
		env,
	)
	await withDeadline(
		{
			label: 'session.update_grant',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			session.updateGrant({
				snapshot: { ...snapshotOf(row), grant, grantVersion },
			}),
	)
	if (wasOn !== enabled) {
		await withDeadline(
			{
				label: 'session.record_audit',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
				session.recordAudit({
					event: enabled ? 'commands_enabled' : 'commands_disabled',
					actor: { userId: row.operator_user_id, handle: null },
					orgId: row.org_id,
					detail: { source: 'machine' },
				}),
		)
	}
	return {
		id: row.id,
		name: row.name,
		commands: grant.commands,
		grantVersion,
	}
}

/** The box login (ADR 0096) a registering or rebinding credential gives. */
function boxLoginColumns(caller: {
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
