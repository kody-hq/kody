import { createHmac } from 'node:crypto'
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'

// Kody attaches the writer only to the exchange. Each returned bearer works
// for one Nx operation, even when the client requests a batch of lookups.
export type CacheGrantRequest =
	| { method: 'GET'; hash: string }
	| { method: 'PUT'; hash: string; sha256: string }

export const grantPath = '/v1/grants'
export const maxGrants = 32
export const grantLifetimeMs = 90_000
const maxRequestBytes = 8192

function validSpec(value: unknown): value is CacheGrantRequest {
	if (typeof value !== 'object' || !value) return false
	const { hash, method, sha256 } = value as Record<string, unknown>
	if (typeof hash !== 'string' || !/^[1-9]\d{0,19}$/.test(hash)) return false
	const size = Object.keys(value).length
	return method === 'GET'
		? size === 2
		: method === 'PUT' &&
				size === 3 &&
				typeof sha256 === 'string' &&
				/^[a-f0-9]{64}$/.test(sha256)
}

async function readBatch(request: Request) {
	// The gateway can stream JSON without a Content-Length.
	const reader = request.body?.getReader()
	if (!reader) return null
	const buffer = new Uint8Array(maxRequestBytes)
	let used = 0
	for (;;) {
		const { done, value } = await reader.read()
		if (done) break
		if (used + value.byteLength > maxRequestBytes) {
			await reader.cancel()
			return null
		}
		buffer.set(value, used)
		used += value.byteLength
	}
	const parsed: unknown = JSON.parse(
		new TextDecoder().decode(buffer.subarray(0, used)),
	)
	if (
		!Array.isArray(parsed) ||
		!parsed.length ||
		parsed.length > maxGrants ||
		!parsed.every(validSpec) ||
		new Set(parsed.map((item) => item.hash)).size !== parsed.length
	)
		return null
	return parsed
}

function payload(spec: CacheGrantRequest, expires: number) {
	return [
		'nx1',
		expires,
		spec.method,
		spec.hash,
		spec.method === 'PUT' ? spec.sha256 : 'read',
	].join('.')
}

function sign(secret: string, input: string) {
	return createHmac('sha256', secret)
		.update('kody-nx-cache:')
		.update(input)
		.digest('hex')
}

export async function issueCacheGrants(request: Request, secret: string) {
	const specs = await readBatch(request).catch(() => null)
	if (!specs)
		return new Response('Invalid cache grant request', { status: 400 })
	const expires = Date.now() + grantLifetimeMs
	const tokens = specs.map((spec) => {
		const input = payload(spec, expires)
		return input + '.' + sign(secret, input)
	})
	return Response.json(tokens, { headers: { 'Cache-Control': 'no-store' } })
}

function parseGrant(token: unknown) {
	if (typeof token !== 'string') return null
	const match =
		/^nx1\.(\d{13})\.(GET|PUT)\.([1-9]\d{0,19})\.(read|[a-f0-9]{64})\.([a-f0-9]{64})$/.exec(
			token,
		)
	if (!match) return null
	const [, expiry, method, hash, digest, signature] = match
	const spec: unknown =
		method === 'PUT' ? { method, hash, sha256: digest } : { method, hash }
	if (!validSpec(spec) || (method === 'GET' && digest !== 'read')) return null
	return { spec, expires: Number(expiry), signature: signature! }
}

export function matchesGrant(token: unknown, spec: CacheGrantRequest) {
	const grant = parseGrant(token)
	return (
		!!grant &&
		payload(grant.spec, grant.expires) === payload(spec, grant.expires)
	)
}

// Only the Worker can authorize the request. The client checks the shape of
// the response so it will never forward an unrelated credential as a grant.
export async function verifyCacheGrant(
	token: string,
	secret: string,
	method: string,
	hash: string,
) {
	const grant = parseGrant(token)
	if (!grant || grant.spec.method !== method || grant.spec.hash !== hash)
		return null
	const { spec, expires, signature } = grant
	const now = Date.now()
	if (expires <= now || expires > now + grantLifetimeMs) return null
	const expected = sign(secret, payload(spec, expires))
	if (!(await timingSafeEqualString(expected, signature))) return null
	return spec
}
