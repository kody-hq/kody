import { readFile } from 'node:fs/promises'
import { storedCredentialsFromApiToken } from './cli-credential.js'
import { defaultApiUrl, defaultMcpUrl } from './defaults.js'
import {
	saveCredentials,
	type SecretBackend,
	type StoreResolution,
	type StoredCredentials,
	type StoredOidcExchange,
} from './store.js'
import { readRateLimit } from './rate-limit.js'

const oidcTokenExchangeGrantType =
	'urn:ietf:params:oauth:grant-type:token-exchange'
const oidcJwtSubjectTokenType = 'urn:ietf:params:oauth:token-type:jwt'

const githubRequestUrlEnv = 'ACTIONS_ID_TOKEN_REQUEST_URL'
const githubRequestTokenEnv = 'ACTIONS_ID_TOKEN_REQUEST_TOKEN'
const requestTimeoutMs = 15_000

export type OidcSubjectSource =
	| { kind: 'github-actions' }
	| { kind: 'env'; name: string }
	| { kind: 'file'; path: string }

export type OidcExchangeResult = {
	accessToken: string
	tokenId: string
	expiresAt: number
	scopes: Array<string>
	profile: { id: string; name: string }
	org: { slug: string }
	audience: string
}

export class OidcExchangeError extends Error {
	readonly status: number | null
	readonly code: string | null
	readonly reason: string | null
	constructor(
		message: string,
		options: {
			status?: number | null
			code?: string | null
			reason?: string | null
		} = {},
	) {
		super(message)
		this.name = 'OidcExchangeError'
		this.status = options.status ?? null
		this.code = options.code ?? null
		this.reason = options.reason ?? null
	}
}

/** Audience Kody requires: the app origin plus `/@<org>`. */
export function oidcAudienceFor(input: { mcpUrl?: string; org: string }) {
	return `${new URL(input.mcpUrl ?? defaultMcpUrl).origin}/@${input.org}`
}

export function githubOidcAvailable(env: NodeJS.ProcessEnv = process.env) {
	return Boolean(env[githubRequestUrlEnv] && env[githubRequestTokenEnv])
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}

async function readJson(response: Response): Promise<unknown> {
	const text = await response.text()
	if (!text) return null
	try {
		return JSON.parse(text) as unknown
	} catch {
		return null
	}
}

/** Ask the GitHub Actions runner for an ID token (needs `id-token: write`). */
async function requestGithubOidcToken(input: {
	audience: string
	env?: NodeJS.ProcessEnv
	fetchFn?: typeof fetch
}): Promise<string> {
	const env = input.env ?? process.env
	const requestUrl = env[githubRequestUrlEnv]
	const requestToken = env[githubRequestTokenEnv]
	if (!requestUrl || !requestToken) {
		throw new OidcExchangeError(
			'GitHub Actions did not provide an OIDC token request. Add `permissions: id-token: write` to the workflow or job, or pass --token-env / --token-file.',
		)
	}
	const url = new URL(requestUrl)
	url.searchParams.set('audience', input.audience)
	const response = await (input.fetchFn ?? fetch)(url, {
		headers: {
			Authorization: `Bearer ${requestToken}`,
			Accept: 'application/json',
		},
		signal: AbortSignal.timeout(requestTimeoutMs),
	})
	const body = await readJson(response)
	if (!response.ok || !isRecord(body) || typeof body.value !== 'string') {
		throw new OidcExchangeError(
			`GitHub Actions refused the OIDC token request (HTTP ${String(response.status)}).`,
			{ status: response.status },
		)
	}
	return body.value
}

async function readOidcSubjectToken(input: {
	source: OidcSubjectSource
	audience: string
	env?: NodeJS.ProcessEnv
	fetchFn?: typeof fetch
}): Promise<string> {
	const env = input.env ?? process.env
	if (input.source.kind === 'github-actions') {
		return requestGithubOidcToken({
			audience: input.audience,
			env,
			...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
		})
	}
	const raw =
		input.source.kind === 'env'
			? env[input.source.name]
			: await readFile(input.source.path, 'utf8')
	const token = raw?.trim()
	if (!token) {
		throw new OidcExchangeError(
			input.source.kind === 'env'
				? `Environment variable ${input.source.name} is empty.`
				: `OIDC token file ${input.source.path} is empty.`,
		)
	}
	return token
}

/** POST /v1/oidc/token (RFC 8693). No Authorization header. */
async function exchangeOidcToken(input: {
	apiUrl?: string
	org: string
	profile: string
	subjectToken: string
	fetchFn?: typeof fetch
}): Promise<OidcExchangeResult> {
	const url = new URL('/v1/oidc/token', input.apiUrl ?? defaultApiUrl)
	const response = await (input.fetchFn ?? fetch)(url, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			Accept: 'application/json',
		},
		body: JSON.stringify({
			grant_type: oidcTokenExchangeGrantType,
			subject_token: input.subjectToken,
			subject_token_type: oidcJwtSubjectTokenType,
			org: input.org,
			profile: input.profile,
		}),
		signal: AbortSignal.timeout(requestTimeoutMs),
	})
	const body = await readJson(response)
	if (!response.ok) {
		const error = isRecord(body) && isRecord(body.error) ? body.error : {}
		const details = isRecord(error.details) ? error.details : {}
		const code = typeof error.code === 'string' ? error.code : null
		const reason = typeof details.reason === 'string' ? details.reason : null
		const message =
			typeof error.message === 'string'
				? error.message
				: `HTTP ${String(response.status)}`
		throw Object.assign(
			new OidcExchangeError(
				`Kody refused the OIDC token exchange${reason ? ` (${reason})` : ''}: ${message}`,
				{ status: response.status, code, reason },
			),
			{ rateLimit: readRateLimit(response, body) },
		)
	}
	if (
		!isRecord(body) ||
		typeof body.access_token !== 'string' ||
		typeof body.expires_at !== 'string' ||
		typeof body.token_id !== 'string' ||
		!isRecord(body.profile) ||
		!isRecord(body.org)
	) {
		throw new OidcExchangeError(
			'Kody returned an unexpected exchange response.',
		)
	}
	const expiresAt = Date.parse(body.expires_at)
	return {
		accessToken: body.access_token,
		tokenId: body.token_id,
		expiresAt,
		scopes: Array.isArray(body.scopes)
			? body.scopes.filter(
					(scope): scope is string => typeof scope === 'string',
				)
			: [],
		profile: {
			id: String(body.profile.id),
			name: String(body.profile.name),
		},
		org: { slug: String(body.org.slug) },
		audience: typeof body.audience === 'string' ? body.audience : '',
	}
}

/** `kody auth oidc`: exchange and save as the CLI credential for the org. */
export async function authOidc(input: {
	org: string
	profile: string
	source: OidcSubjectSource
	apiUrl?: string
	mcpUrl?: string
	audience?: string
	env?: NodeJS.ProcessEnv
	fetchFn?: typeof fetch
	backend?: SecretBackend
	resolution?: StoreResolution
	save?: typeof saveCredentials
}): Promise<{ credentials: StoredCredentials; result: OidcExchangeResult }> {
	const apiUrl = new URL(input.apiUrl ?? defaultApiUrl).origin
	const mcpUrl = input.mcpUrl ?? defaultMcpUrl
	const audience = input.audience ?? oidcAudienceFor({ mcpUrl, org: input.org })
	const subjectToken = await readOidcSubjectToken({
		source: input.source,
		audience,
		...(input.env ? { env: input.env } : {}),
		...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
	})
	const result = await exchangeOidcToken({
		apiUrl,
		org: input.org,
		profile: input.profile,
		subjectToken,
		...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
	})
	const oidc: StoredOidcExchange = {
		profile: result.profile.id,
		apiUrl,
		source:
			input.source.kind === 'github-actions' ? 'github-actions' : 'manual',
	}
	const credentials: StoredCredentials = {
		...storedCredentialsFromApiToken({
			mcpUrl,
			token: result.accessToken,
			expiresAt: result.expiresAt,
			scopes: result.scopes,
			org: result.org.slug,
			apiUrl,
			orgBinding: 'org',
		}),
		oidc,
	}
	;(input.save ?? saveCredentials)(credentials, input.backend, input.resolution)
	return { credentials, result }
}

/**
 * Exchange again for an expired `kody auth oidc` credential. Only GitHub
 * Actions can mint a fresh ID token on its own; other sources return null so
 * the caller reports the expiry.
 */
export async function reexchangeOidcCredentials(input: {
	credentials: StoredCredentials
	env?: NodeJS.ProcessEnv
	fetchFn?: typeof fetch
	backend?: SecretBackend
	resolution?: StoreResolution
}): Promise<StoredCredentials | null> {
	const { credentials } = input
	const oidc = credentials.oidc
	if (!oidc || oidc.source !== 'github-actions' || !credentials.org) return null
	if (!githubOidcAvailable(input.env)) return null
	const { credentials: next } = await authOidc({
		org: credentials.org,
		profile: oidc.profile,
		source: { kind: 'github-actions' },
		apiUrl: oidc.apiUrl,
		mcpUrl: credentials.mcpUrl,
		...(input.env ? { env: input.env } : {}),
		...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
		...(input.backend ? { backend: input.backend } : {}),
		...(input.resolution ? { resolution: input.resolution } : {}),
		save: (value, backend, resolution) =>
			saveCredentials(value, backend, resolution, { activate: false }),
	})
	return next
}
