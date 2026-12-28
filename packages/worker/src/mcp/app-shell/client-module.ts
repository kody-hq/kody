/**
 * Serves a `type: "mcp"` app's client bundle to the app shell. The shell
 * runs in the MCP host's sandbox with no Kody session, so the URL itself is
 * the credential: a signed token Kody mints only into an `execute` result
 * for a caller who may run the package. It names one published commit, so a
 * module URL is immutable and cacheable.
 */
import {
	base64UrlToBytes,
	bytesToBase64Url,
	utf8ToBase64Url,
} from '@kody-internal/shared/base64.ts'
import { loadPublishedBundleArtifactByIdentity } from '#worker/package-runtime/published-bundle-artifacts.ts'
import { readMcpAppClientWasm } from './client-wasm.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

const mcpAppClientModulePathPrefix = '/mcp-app-client/'
const tokenPurpose = 'kody-mcp-app-client:v1'
const clientModuleCacheControl = 'private, max-age=31536000, immutable'

export type McpAppClientClaims = {
	/** Owning org of the package source. */
	userId: string
	sourceId: string
	commit: string
	/** Artifact name, `mcp:<appId>`. */
	artifactName: string
	entryPoint: string
}

type StoredClaims = {
	v: 1
	u: string
	s: string
	c: string
	n: string
	e: string
}

async function signingKey(env: Pick<Env, 'COOKIE_SECRET'>) {
	const secret = env.COOKIE_SECRET?.trim()
	if (!secret) {
		throw new Error('Missing COOKIE_SECRET for MCP app client signing.')
	}
	return await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign', 'verify'],
	)
}

function signedMessage(payload: string) {
	return new TextEncoder().encode(`${tokenPurpose}.${payload}`)
}

export async function createMcpAppClientToken(input: {
	env: Pick<Env, 'COOKIE_SECRET'>
	claims: McpAppClientClaims
}) {
	const { claims } = input
	const payload = utf8ToBase64Url(
		JSON.stringify({
			v: 1,
			u: claims.userId,
			s: claims.sourceId,
			c: claims.commit,
			n: claims.artifactName,
			e: claims.entryPoint,
		} satisfies StoredClaims),
	)
	const signature = await crypto.subtle.sign(
		'HMAC',
		await signingKey(input.env),
		signedMessage(payload),
	)
	return `${payload}.${bytesToBase64Url(new Uint8Array(signature))}`
}

function isStoredClaims(value: unknown): value is StoredClaims {
	if (!value || typeof value !== 'object') return false
	const claims = value as Record<string, unknown>
	return (
		claims.v === 1 &&
		(['u', 's', 'c', 'n', 'e'] as const).every(
			(key) => typeof claims[key] === 'string' && claims[key] !== '',
		)
	)
}

export async function verifyMcpAppClientToken(input: {
	env: Pick<Env, 'COOKIE_SECRET'>
	token: string
}): Promise<McpAppClientClaims | null> {
	const [payload, signature, ...rest] = input.token.split('.')
	if (!payload || !signature || rest.length > 0) return null
	try {
		const valid = await crypto.subtle.verify(
			'HMAC',
			await signingKey(input.env),
			base64UrlToBytes(signature),
			signedMessage(payload),
		)
		if (!valid) return null
		const parsed: unknown = JSON.parse(
			new TextDecoder().decode(base64UrlToBytes(payload)),
		)
		if (!isStoredClaims(parsed)) return null
		return {
			userId: parsed.u,
			sourceId: parsed.s,
			commit: parsed.c,
			artifactName: parsed.n,
			entryPoint: parsed.e,
		}
	} catch (error) {
		reportHandledError('verify-mcp-app-client-token', error)
		return null
	}
}

export function buildMcpAppClientModuleUrl(input: {
	baseUrl: string
	token: string
	mainModule: string
}) {
	const modulePath = input.mainModule
		.replace(/^\.?\/+/, '')
		.split('/')
		.map(encodeURIComponent)
		.join('/')
	return new URL(
		`${mcpAppClientModulePathPrefix}${input.token}/${modulePath}`,
		input.baseUrl,
	).toString()
}

function parseModulePath(pathname: string) {
	if (!pathname.startsWith(mcpAppClientModulePathPrefix)) return null
	const rest = pathname.slice(mcpAppClientModulePathPrefix.length)
	const slash = rest.indexOf('/')
	if (slash <= 0) return null
	try {
		const modulePath = rest
			.slice(slash + 1)
			.split('/')
			.map(decodeURIComponent)
			.join('/')
		if (!modulePath || modulePath.split('/').includes('..')) return null
		return { token: rest.slice(0, slash), modulePath }
	} catch {
		return null
	}
}

function readModuleSource(module: unknown) {
	if (typeof module === 'string') return module
	if (
		module &&
		typeof module === 'object' &&
		typeof (module as { js?: unknown }).js === 'string'
	) {
		return (module as { js: string }).js
	}
	return null
}

/** The shell imports from a sandboxed (opaque) origin, so any origin may read. */
const corsHeaders = {
	'Access-Control-Allow-Origin': '*',
	'Cross-Origin-Resource-Policy': 'cross-origin',
	'X-Content-Type-Options': 'nosniff',
}

function notFound() {
	return new Response('Not found', {
		status: 404,
		headers: { ...corsHeaders, 'Cache-Control': 'no-store' },
	})
}

export function createMcpAppClientModuleHandler(env: Env) {
	return async ({ request }: { request: Request }) => {
		if (request.method === 'OPTIONS') {
			return new Response(null, {
				status: 204,
				headers: {
					...corsHeaders,
					'Access-Control-Allow-Methods': 'GET, HEAD',
				},
			})
		}
		const parsed = parseModulePath(new URL(request.url).pathname)
		if (!parsed) return notFound()
		const claims = await verifyMcpAppClientToken({ env, token: parsed.token })
		if (!claims) return notFound()
		const loaded = await loadPublishedBundleArtifactByIdentity({
			env,
			userId: claims.userId,
			sourceId: claims.sourceId,
			kind: 'app-client',
			artifactName: claims.artifactName,
			entryPoint: claims.entryPoint,
			commit: claims.commit,
		})
		const modules = loaded?.artifact?.modules as
			| Record<string, unknown>
			| undefined
		const wasm = await readMcpAppClientWasm({
			env,
			modules,
			modulePath: parsed.modulePath,
		})
		if (wasm) {
			return new Response(request.method === 'HEAD' ? null : wasm, {
				status: 200,
				headers: {
					...corsHeaders,
					'Content-Type': 'application/wasm',
					'Cache-Control': clientModuleCacheControl,
				},
			})
		}
		const source = modules
			? readModuleSource(
					modules[parsed.modulePath] ?? modules[`./${parsed.modulePath}`],
				)
			: null
		if (source == null) return notFound()
		return new Response(request.method === 'HEAD' ? null : source, {
			status: 200,
			headers: {
				...corsHeaders,
				'Content-Type': 'text/javascript; charset=utf-8',
				// The token pins one commit, so the body never changes.
				'Cache-Control': clientModuleCacheControl,
			},
		})
	}
}
