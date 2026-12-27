import {
	ecpRunHeader,
	ecpSignatureHeader,
	formatEcpSignatureHeader,
	importEd25519PrivateKey,
	signEcpHttpRequest,
	ecpRootPublicKeys,
	ecpTestRootPublicKey,
	verifyServerKeySet,
	type EcpRootKey,
	type Ed25519PrivateJwk,
	type EcpPublishedKey,
	type EcpCryptoKey,
} from '@kody-internal/shared/execution-context-protocol/index.ts'
import type { AdvertisedMachineCapability } from './machine-capabilities.js'
import { cliApiHeaders } from '../client-telemetry.js'
import {
	formatUnreachableApiMessage,
	requestSentStatus,
} from '../network-error.js'
import { parseJson, readRateLimit } from '../rate-limit.js'

export const executionContextsPath = '/v1/execution-contexts'

function throwUnreachableApi(apiUrl: string, error: unknown): never {
	throw Object.assign(
		new Error(
			formatUnreachableApiMessage({
				origin: new URL(apiUrl).origin,
				error,
			}),
		),
		{ sent: requestSentStatus(error) },
	)
}

/** Old logins lack execution context scopes; never widen them silently. */
const reloginHint =
	'Run `kody login` again, then retry `kody context register`.'

class ExecutionContextApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly code: string | null,
		readonly reason: string | null = null,
	) {
		super(message)
	}
}

/** Kody will never accept this context's key again: stop, do not retry. */
export function isPermanentContextRefusal(error: unknown) {
	return (
		error instanceof ExecutionContextApiError &&
		(error.status === 401 || error.status === 403) &&
		(error.reason === 'revoked' || error.reason === 'unknown_context')
	)
}

/**
 * The execution-contexts experiment is off for this account: say how to turn
 * it on instead of retrying or echoing a bare 403.
 */
export function experimentOffError(apiUrl: string) {
	const origin = new URL(apiUrl).origin
	return new ExecutionContextApiError(
		[
			'Execution contexts are an experiment that is off for this account.',
			`Turn them on at ${origin}/account/experiments, or ask your agent to call experimentSet with { "experiment": "execution-contexts", "enabled": true }.`,
			`Then run this command again. Guide: ${origin}/docs/execution-contexts`,
		].join('\n'),
		403,
		'feature_disabled',
	)
}

export function isExperimentOffError(error: unknown) {
	return (
		error instanceof ExecutionContextApiError &&
		error.code === 'feature_disabled'
	)
}

async function readError(response: Response) {
	const text = await response.text()
	let code: string | null = null
	let reason: string | null = null
	let message = text || `HTTP ${response.status}`
	try {
		const body = JSON.parse(text) as {
			error?:
				| { code?: string; message?: string; details?: { reason?: unknown } }
				| string
			message?: string
		}
		if (typeof body.error === 'string') {
			code = body.error
			message = body.message ?? body.error
		} else if (body.error) {
			code = body.error.code ?? null
			message = body.error.message ?? message
			if (typeof body.error.details?.reason === 'string') {
				reason = body.error.details.reason
			}
		}
	} catch {}
	return Object.assign(
		new ExecutionContextApiError(message, response.status, code, reason),
		{ rateLimit: readRateLimit(response, parseJson(text)) },
	)
}

/** Fetch with the context's Ed25519 HTTP signature (no bearer token). */
export async function signedFetch(input: {
	apiUrl: string
	ecid: string
	privateKey: EcpCryptoKey
	method: string
	pathAndQuery: string
	body?: Uint8Array | string
	runId?: string
	headers?: Record<string, string>
	fetchFn?: typeof fetch
	signal?: AbortSignal
}) {
	const body = input.body ?? ''
	const signature = await signEcpHttpRequest({
		ec: input.ecid,
		method: input.method,
		pathAndQuery: input.pathAndQuery,
		body,
		privateKey: input.privateKey,
	})
	try {
		return await (input.fetchFn ?? fetch)(
			new URL(input.pathAndQuery, input.apiUrl),
			{
				method: input.method,
				redirect: 'error',
				signal: input.signal,
				headers: {
					...input.headers,
					...cliApiHeaders(),
					[ecpSignatureHeader]: formatEcpSignatureHeader(signature),
					...(input.runId ? { [ecpRunHeader]: input.runId } : {}),
				},
				...(input.method === 'GET' || input.method === 'HEAD'
					? {}
					: { body: typeof body === 'string' ? body : Buffer.from(body) }),
			},
		)
	} catch (error) {
		throwUnreachableApi(input.apiUrl, error)
	}
}

export async function generateContextKey() {
	const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
		'sign',
		'verify',
	])) as unknown as { privateKey: EcpCryptoKey; publicKey: EcpCryptoKey }
	const privateJwk = (await crypto.subtle.exportKey(
		'jwk',
		pair.privateKey,
	)) as { x?: string; d?: string }
	const publicKeyJwk = {
		kty: 'OKP' as const,
		crv: 'Ed25519' as const,
		x: String(privateJwk.x),
	}
	const privateKeyJwk: Ed25519PrivateJwk = {
		...publicKeyJwk,
		d: String(privateJwk.d),
	}
	return { publicKeyJwk, privateKeyJwk }
}

export function importContextKey(privateJwk: unknown) {
	return importEd25519PrivateKey(privateJwk as Ed25519PrivateJwk)
}

export type RegistrationResult = {
	ecid: string
	name: string
	thumbprint: string
	owner: { orgId: string; orgSlug: string | null }
	grant: unknown
	nextSteps?: Array<{ text?: string; cli?: string }>
	notice?: string
}

/** Challenge, then a registration signed by the new key (proof of possession). */
export async function registerContext(input: {
	apiUrl: string
	token: string
	org?: string
	name: string
	publicKeyJwk: { kty: 'OKP'; crv: 'Ed25519'; x: string }
	privateKey: EcpCryptoKey
	thumbprint: string
	capabilities: Record<string, unknown>
	client: { name: string; version: string }
	fetchFn?: typeof fetch
}): Promise<RegistrationResult> {
	const fetchFn = input.fetchFn ?? fetch
	const query = input.org ? `?org=${encodeURIComponent(input.org)}` : ''
	const auth = { authorization: `Bearer ${input.token}` }
	let challengeResponse: Response
	try {
		challengeResponse = await fetchFn(
			new URL(
				`${executionContextsPath}/registration-challenge${query}`,
				input.apiUrl,
			),
			{
				method: 'POST',
				redirect: 'error',
				headers: { ...cliApiHeaders(), ...auth },
			},
		)
	} catch (error) {
		throwUnreachableApi(input.apiUrl, error)
	}
	if (!challengeResponse.ok) throw await registrationError(challengeResponse)
	const { challenge } = (await challengeResponse.json()) as {
		challenge: string
	}
	const body = JSON.stringify({
		name: input.name,
		publicKeyJwk: input.publicKeyJwk,
		challenge,
		capabilities: input.capabilities,
		client: input.client,
	})
	const response = await signedFetch({
		apiUrl: input.apiUrl,
		ecid: input.thumbprint,
		privateKey: input.privateKey,
		method: 'POST',
		pathAndQuery: `${executionContextsPath}${query}`,
		body,
		headers: { ...auth, 'content-type': 'application/json' },
		fetchFn,
	})
	if (!response.ok) throw await registrationError(response)
	return (await response.json()) as RegistrationResult
}

async function registrationError(response: Response) {
	const error = await readError(response)
	if (
		error.code === 'credential_scope' ||
		error.message.includes('predates execution context permissions')
	) {
		return new ExecutionContextApiError(
			error.message.includes('kody login')
				? error.message
				: `${error.message.trim()} ${reloginHint}`,
			error.status,
			error.code,
		)
	}
	return error
}

export async function requestConnectTicket(input: {
	apiUrl: string
	ecid: string
	privateKey: EcpCryptoKey
	fetchFn?: typeof fetch
	signal?: AbortSignal
}) {
	const response = await signedFetch({
		...input,
		method: 'POST',
		pathAndQuery: `${executionContextsPath}/connect-ticket`,
		body: '{}',
		headers: { 'content-type': 'application/json' },
	})
	if (!response.ok) throw await readError(response)
	return (await response.json()) as { ticket: string; expiresAt: string }
}

/**
 * Host commands opt-in (ADR 0093), signed with the context key so only this
 * machine can turn commands on. Omit `enabled` to read the current state.
 */
export async function setContextCommands(input: {
	apiUrl: string
	ecid: string
	privateKey: EcpCryptoKey
	enabled?: boolean
	fetchFn?: typeof fetch
	signal?: AbortSignal
}) {
	const response = await signedFetch({
		apiUrl: input.apiUrl,
		ecid: input.ecid,
		privateKey: input.privateKey,
		...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
		...(input.signal ? { signal: input.signal } : {}),
		method: 'POST',
		pathAndQuery: `${executionContextsPath}/commands`,
		body: JSON.stringify(
			input.enabled === undefined ? {} : { enabled: input.enabled },
		),
		headers: { 'content-type': 'application/json' },
	})
	if (!response.ok) throw await readError(response)
	return (await response.json()) as {
		id: string
		name: string
		commands: { enabled: boolean; enabledAt?: string | null }
		grantVersion: number
	}
}

/**
 * Machine access: reports the named commands and local network destinations
 * this machine defines, signed with the context key so only this machine can
 * add or widen one. Omit `capabilities` to read what Kody has.
 */
export async function syncContextCapabilities(input: {
	apiUrl: string
	ecid: string
	privateKey: EcpCryptoKey
	capabilities?: ReadonlyArray<AdvertisedMachineCapability>
	fetchFn?: typeof fetch
	signal?: AbortSignal
}) {
	const response = await signedFetch({
		apiUrl: input.apiUrl,
		ecid: input.ecid,
		privateKey: input.privateKey,
		...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
		...(input.signal ? { signal: input.signal } : {}),
		method: 'POST',
		pathAndQuery: `${executionContextsPath}/capabilities`,
		body: JSON.stringify(
			input.capabilities === undefined
				? {}
				: { capabilities: input.capabilities },
		),
		headers: { 'content-type': 'application/json' },
	})
	if (!response.ok) throw await readError(response)
	return (await response.json()) as {
		id: string
		name: string
		capabilities: Array<{
			id: string
			kind: 'command' | 'lan'
			name: string
			description: string
		}>
		changes?: {
			added: Array<string>
			changed: Array<string>
			removed: Array<string>
		}
	}
}

export async function readContextOperator(input: {
	apiUrl: string
	ecid: string
	privateKey: EcpCryptoKey
	fetchFn?: typeof fetch
}): Promise<string | null> {
	const response = await signedFetch({
		...input,
		method: 'GET',
		pathAndQuery: `${executionContextsPath}/login`,
	})
	if (!response.ok) {
		const error = await readError(response)
		if (
			error.status === 405 ||
			((error.status === 401 || error.status === 404) && !error.reason)
		)
			return null
		throw error
	}
	const body = (await response.json()) as { operatorUserId?: unknown }
	return typeof body.operatorUserId === 'string' ? body.operatorUserId : null
}

/**
 * Login check (ADR 0096): tells Kody which login (person or agent profile)
 * this machine runs as, signed with the context key plus that login's token.
 */
export async function checkContextLogin(input: {
	apiUrl: string
	ecid: string
	privateKey: EcpCryptoKey
	token: string
	org?: string | null
	fetchFn?: typeof fetch
	signal?: AbortSignal
}) {
	const query = input.org ? `?org=${encodeURIComponent(input.org)}` : ''
	const response = await signedFetch({
		apiUrl: input.apiUrl,
		ecid: input.ecid,
		privateKey: input.privateKey,
		...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
		...(input.signal ? { signal: input.signal } : {}),
		method: 'POST',
		pathAndQuery: `${executionContextsPath}/login${query}`,
		body: '{}',
		headers: {
			authorization: `Bearer ${input.token}`,
			'content-type': 'application/json',
		},
	})
	if (!response.ok) throw await readError(response)
	return (await response.json()) as {
		id: string
		login: { kind: 'person' | 'profile'; profileId: string | null }
		changed: boolean
	}
}

/**
 * Root keys a daemon trusts for this API. TEST ONLY: `KODY_ECP_TRUST_TEST_ROOT=1`
 * adds the public test root, and only for https `*.workers.dev` previews and
 * `localhost`; kody.codes and every other host get the pinned roots only.
 */
export function serverKeyRootsFor(
	apiUrl: string,
	env: NodeJS.ProcessEnv = process.env,
): ReadonlyArray<EcpRootKey> {
	if (env.KODY_ECP_TRUST_TEST_ROOT !== '1') return ecpRootPublicKeys
	const { protocol, hostname } = new URL(apiUrl)
	const host = hostname.toLowerCase()
	const testHost =
		(protocol === 'https:' && host.endsWith('.workers.dev')) ||
		host === 'localhost'
	return testHost
		? [...ecpRootPublicKeys, ecpTestRootPublicKey]
		: ecpRootPublicKeys
}

/** Server frame keys, trusted only when signed by a pinned root key. */
export async function fetchServerKeys(input: {
	apiUrl: string
	fetchFn?: typeof fetch
	now?: number
	env?: NodeJS.ProcessEnv
}): Promise<Array<EcpPublishedKey>> {
	let response: Response
	try {
		response = await (input.fetchFn ?? fetch)(
			new URL(`${executionContextsPath}/server-keys`, input.apiUrl),
			{ redirect: 'error', headers: cliApiHeaders(input.env) },
		)
	} catch (error) {
		throwUnreachableApi(input.apiUrl, error)
	}
	if (!response.ok) throw await readError(response)
	const set = await verifyServerKeySet({
		document: await response.json(),
		roots: serverKeyRootsFor(input.apiUrl, input.env),
	})
	if (!set) {
		throw new Error(
			'Kody server keys failed root signature verification. Refusing to connect.',
		)
	}
	const now = input.now ?? Date.now()
	return set.keys.filter((key) => key.notAfter > now)
}

/** Every execution context the caller can see, following list pages. */
export async function listAllExecutionContexts(
	input: Omit<Parameters<typeof apiJson>[0], 'method' | 'path' | 'body'>,
) {
	const contexts: Array<unknown> = []
	let cursor: string | null = null
	let body: Record<string, unknown> = {}
	do {
		const query = new URLSearchParams({ limit: '100' })
		if (cursor) query.set('cursor', cursor)
		body = await apiJson({
			...input,
			method: 'GET',
			path: `/v1/execution-contexts?${query}`,
		})
		if (Array.isArray(body.contexts)) contexts.push(...body.contexts)
		cursor = typeof body.nextCursor === 'string' ? body.nextCursor : null
	} while (cursor)
	const { nextCursor: _nextCursor, ...rest } = body
	return { ...rest, contexts }
}

export async function apiJson(input: {
	apiUrl: string
	token: string
	org?: string
	method: string
	path: string
	body?: unknown
	fetchFn?: typeof fetch
}) {
	const url = new URL(input.path, input.apiUrl)
	if (input.org) url.searchParams.set('org', input.org)
	let response: Response
	try {
		response = await (input.fetchFn ?? fetch)(url, {
			method: input.method,
			redirect: 'error',
			headers: {
				...cliApiHeaders(),
				authorization: `Bearer ${input.token}`,
				...(input.body === undefined
					? {}
					: { 'content-type': 'application/json' }),
			},
			...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
		})
	} catch (error) {
		throwUnreachableApi(input.apiUrl, error)
	}
	if (!response.ok) throw await readError(response)
	return (await response.json()) as Record<string, unknown>
}
