import { z } from 'zod'
import { credentialClientHeaderName } from '#worker/credentials/credential-client-header.ts'
import {
	openSealedToken,
	sealedTokenHandleSchema,
} from '#worker/credentials/sealed-token.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import type { FetchGatewayProps } from '#worker/fetch-gateway-props.ts'
import {
	loadPackageAppRunsAs,
	PackageAppRunsAsUnavailableError,
} from '#worker/package-runtime/package-app-authority.ts'
import { secretResolutionHeaderName } from '#worker/secrets/legacy-placeholder-gateway.ts'
import {
	BoundedBodyTooLargeError,
	readBoundedBody,
} from '#mcp/capabilities/integrations/read-bounded-body.ts'

const sealedTokenRequestSchema = z.strictObject({
	handle: sealedTokenHandleSchema,
	placement: z.discriminatedUnion('kind', [
		z.strictObject({ kind: z.literal('bearer') }),
		z.strictObject({
			kind: z.literal('form'),
			field: z.string().trim().min(1).max(256),
		}),
	]),
})

const formContentType = 'application/x-www-form-urlencoded'
const maxFormBytes = 64 * 1024

function parseSealedTokenRequest(value: string) {
	try {
		const parsed = sealedTokenRequestSchema.safeParse(JSON.parse(value))
		if (parsed.success) return parsed.data
	} catch {
		// Do not echo the invalid header value.
	}
	throw new McpCallerError('Invalid sealed token fetch options.')
}

export async function placeSealedToken(input: {
	env: Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>
	props: FetchGatewayProps
	request: Request
	options: string
	signal: AbortSignal
}) {
	const { handle, placement } = parseSealedTokenRequest(input.options)
	const { request, props } = input
	const url = new URL(request.url)
	if (url.protocol !== 'https:' || !props.userId) {
		throw new McpCallerError(
			'Sealed token fetch requires authentication and HTTPS.',
		)
	}
	if (props.packageAppAuthority) {
		const runsAs = await loadPackageAppRunsAs({
			env: input.env,
			scope: props.packageAppAuthority.scope,
		})
		if (runsAs.status !== 'ready')
			throw new PackageAppRunsAsUnavailableError(runsAs.reason)
	}
	const { value, mintedWith } = await openSealedToken({
		env: input.env,
		name: handle.token,
		org: props.userId,
		binding: props.credentialClientBinding ?? null,
		requestHost: url.hostname,
		parts: [placement.kind === 'bearer' ? 'header' : 'body'],
	})
	const headers = new Headers(request.headers)
	headers.delete(credentialClientHeaderName)
	headers.delete(secretResolutionHeaderName)
	if (!headers.has('user-agent')) headers.set('user-agent', 'kody-agent/1.0')
	const init = { headers, redirect: 'manual' as const }
	if (placement.kind === 'bearer') {
		if (!/^[A-Za-z0-9._~+/-]+=*$/.test(value)) {
			throw new McpCallerError(
				'The sealed token is not valid for Bearer authorization.',
			)
		}
		headers.set('authorization', `Bearer ${value}`)
		return { request: new Request(request, init), value, mintedWith }
	}
	if (
		!request.body ||
		headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !==
			formContentType ||
		headers.has('content-encoding')
	) {
		throw new McpCallerError(
			'A sealed token form placement needs an uncompressed URL-encoded form body.',
		)
	}
	const text = await readBoundedBody(
		new Response(request.body),
		maxFormBytes,
		input.signal,
	).catch((error: unknown) => {
		if (error instanceof BoundedBodyTooLargeError) {
			throw new McpCallerError(
				'A sealed token form body may not exceed 64 KiB.',
			)
		}
		throw error
	})
	const form = new URLSearchParams(text)
	form.set(placement.field, value)
	headers.set('content-type', formContentType)
	headers.delete('content-length')
	return {
		request: new Request(url, {
			...init,
			method: request.method,
			signal: request.signal,
			body: form,
		}),
		value,
		mintedWith,
	}
}
