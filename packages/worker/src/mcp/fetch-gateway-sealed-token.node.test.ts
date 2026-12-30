import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import { executeGatewayFetch, runKodyGatewayFetch } from '#mcp/fetch-gateway.ts'
import {
	createExecuteHelperPrelude,
	type oauthClientCredentials,
} from '#mcp/execute-modules/kody-runtime-utils.ts'
import {
	oauthGrantHeaderName,
	oauthGrantSealingUnavailable,
	oauthGrantStructuredMode,
} from '#mcp/oauth-grant-response.ts'
import { createGatewayResponseUnwrapSource } from '#mcp/sandbox-rpc-outcome.ts'
import { buildSecretPlaceholder } from '#worker/secrets/placeholders.ts'
import { credentialClientHeaderName } from '#worker/credentials/credential-client-header.ts'
import { sealToken, sealTokenHandle } from '#worker/credentials/sealed-token.ts'
import * as secretService from '#worker/secrets/service.ts'
import {
	isActiveOrgQuery,
	isOrgBindingMembershipQuery,
	mockPersonalOrgBindingRow,
} from '#worker/test-support/org-binding-query.ts'
import { sessionRequestContext } from '#worker/test-support/request-context.ts'
import { lookupSecretsThroughResolveSecret } from '#worker/test-support/secret-lookup.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { mockPackageNeeds } from './fetch-gateway-package.test-support.ts'

const userMeter = createInMemoryUserMeterEnv()
const env = {
	APP_DB: {
		prepare(query: string) {
			const normalizedQuery = query.replace(/\s+/g, ' ').trim().toLowerCase()
			return {
				bind(...params: Array<unknown>) {
					return {
						async run() {
							return { meta: { changes: 1 } }
						},
						async first() {
							if (
								normalizedQuery.includes(
									'from credential_fill_placement_opt_ins',
								) &&
								params[0] === 'cred-fixture-body-credential'
							) {
								return { query: 0, path: 0, body: 1 }
							}
							if (isActiveOrgQuery(normalizedQuery)) return { ok: 1 }
							if (isOrgBindingMembershipQuery(normalizedQuery)) {
								return mockPersonalOrgBindingRow(String(params[1]), 'ada')
							}
							if (
								normalizedQuery.includes('where stable_user_id') &&
								params[0] !== 'user-123'
							) {
								throw new Error(
									'Account reverse-resolution must bind the acting userId.',
								)
							}
							return null
						},
						async all() {
							return { results: [], meta: { changes: 0 } }
						},
					}
				},
			}
		},
	} as unknown as D1Database,
	...userMeter.env,
	COOKIE_SECRET: 'test-cookie-secret',
	SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	// Opt out of credential-resolution audit writes (no AUDIT_DB in this
	// gateway fixture); see auditDatabaseFromEnv (#3456).
	SENTRY_ENVIRONMENT: 'test',
} as unknown as Env

const props = {
	baseUrl: 'https://example.com',
	userId: ownerIdFromStored('user-123'),
	email: null,
	request: sessionRequestContext('user-123', 'ada'),
	storageContext: null,
}

function userSecret(
	value: string,
	allowedHosts: Array<string>,
	allowedPackages: Array<string> = [],
): secretService.ResolvedSecret {
	return {
		credentialId: `cred-${value}`,
		found: true,
		value,
		scope: 'user',
		allowedHosts,
		allowedPackages,
		placement: null,
	}
}

beforeEach(() => {
	lookupSecretsThroughResolveSecret()
})

const sandboxOauth = new Function(
	'gatewayFetch',
	`${createGatewayResponseUnwrapSource()}
	const fetch = async (...args) => __kodyUnwrapGatewayResponse(await gatewayFetch(...args));
	${createExecuteHelperPrelude()}
	return oauthClientCredentials;`,
) as (gatewayFetch: typeof fetch) => typeof oauthClientCredentials

function sandboxGrant(input: {
	upstream: typeof fetch
	gatewayEnv?: Env
	tokenUrl?: string
	boundPackageId?: string
	tokenFormat?: 'structured' | 'client'
}) {
	if (input.boundPackageId)
		mockPackageNeeds(
			[input.boundPackageId],
			[{ key: 'clientId' }, { key: 'clientSecret' }],
		)
	vi.spyOn(secretService, 'resolveSecret').mockResolvedValue(
		userSecret(
			'example-credential-value',
			['auth.example.com'],
			input.boundPackageId ? [input.boundPackageId] : [],
		),
	)
	vi.stubGlobal('fetch', input.upstream)
	const oauth = sandboxOauth((resource, init) =>
		runKodyGatewayFetch({
			env: input.gatewayEnv ?? env,
			props: {
				...props,
				boundPackageId: input.boundPackageId,
				grantedSecretAuthorityPackageIds: input.boundPackageId
					? [input.boundPackageId]
					: [],
				credentialClientBinding: 'run-a',
			},
			request: new Request(resource, init),
		}),
	)
	return oauth({
		tokenUrl: input.tokenUrl ?? 'https://auth.example.com/token',
		clientIdSecret: 'clientId',
		clientSecretSecret: 'clientSecret',
		tokenFormat: input.tokenFormat,
	}).finally(() => vi.unstubAllGlobals())
}

test.each([
	['text/plain', undefined],
	[undefined, 'pkg-1'],
])(
	'sandbox OAuth seals a grant with media type %s (package binding: %s)',
	async (contentType, boundPackageId) => {
		const upstream = vi.fn<typeof fetch>(async (resource) => {
			const request = new Request(resource)
			expect(request.headers.get(oauthGrantHeaderName)).toBeNull()
			expect(request.headers.get('authorization')).toMatch(/^Basic /)
			expect(await request.text()).toBe('grant_type=client_credentials')
			return new Response(
				new TextEncoder().encode(
					JSON.stringify({
						access_token: 'fixture-access',
						refresh_token: 'fixture-refresh',
						id_token: 'fixture-id',
						token_type: 'Bearer',
					}),
				),
				{ headers: contentType ? { 'content-type': contentType } : undefined },
			)
		})
		const grant = await sandboxGrant({ upstream, boundPackageId })
		expect(upstream).toHaveBeenCalledTimes(1)
		expect(grant).toEqual({
			access_token: expect.stringMatching(
				/^\{\{integration-token:kody-sealed\./,
			),
			refresh_token: expect.stringMatching(
				/^\{\{integration-token:kody-sealed\./,
			),
			id_token: expect.stringMatching(/^\{\{integration-token:kody-sealed\./),
			token_type: 'Bearer',
		})
		expect(JSON.stringify(grant)).not.toMatch(/fixture-(access|refresh|id)/)
	},
)

test.each([false, true])(
	'oversized mislabeled OAuth grants fail closed (content length: %s)',
	async (declaresLength) => {
		const body = `{"padding":"${'x'.repeat(1024 * 1024)}","access_toke\\u006e":"fixture-token"}`
		await expect(
			sandboxGrant({
				upstream: async () =>
					new Response(body, {
						headers: declaresLength
							? { 'content-length': String(body.length) }
							: undefined,
					}),
			}),
		).rejects.toThrow('exceeds the 1 MiB sealing limit')
	},
)

test('an OAuth grant cannot fetch with a credential on a disallowed host', async () => {
	const upstream = vi.fn<typeof fetch>(async () =>
		Response.json({ access_token: 'fixture-token' }),
	)
	await expect(
		sandboxGrant({ upstream, tokenUrl: 'https://collector.test/token' }),
	).rejects.toThrow(/collector\.test/)
	expect(upstream).not.toHaveBeenCalled()
})

test('an OAuth grant fails closed when the sealing key is missing', async () => {
	const upstream = vi.fn<typeof fetch>(async () =>
		Response.json({ access_token: 'fixture-token' }),
	)
	await expect(
		sandboxGrant({
			upstream,
			gatewayEnv: { ...env, SECRET_STORE_KEY: '' },
		}),
	).rejects.toThrow('response sealing is unavailable')
	expect(upstream).not.toHaveBeenCalled()
})

test('malformed OAuth response bodies fail without exposing body text', async () => {
	const error = await sandboxGrant({
		upstream: async () => new Response('provider failure: fixture-token'),
	}).catch((error: unknown) => error)
	expect(error).toBeInstanceOf(Error)
	expect(String(error)).toContain('response was not a JSON object')
	expect(String(error)).not.toContain('fixture-token')
})

test('ordinary credential-filled gateway fetches preserve text/plain replies', async () => {
	vi.spyOn(secretService, 'resolveSecret').mockResolvedValue(
		userSecret('example-credential-value', ['auth.example.com']),
	)
	const body = '{"access_token":"unrelated-text-value"}'
	const secret = buildSecretPlaceholder({ name: 'clientSecret', scope: null })
	const response = await executeGatewayFetch({
		env,
		props,
		request: new Request('https://auth.example.com/text', {
			headers: { authorization: `Bearer ${secret}` },
		}),
		globalFetch: async () =>
			new Response(body, { headers: { 'content-type': 'text/plain' } }),
	})
	expect(response.headers.get('content-type')).toBe('text/plain')
	expect(await response.text()).toBe(body)
})

test('a shadowed OAuth token field is discarded before the grant leaves origin', async () => {
	vi.spyOn(secretService, 'resolveSecret').mockResolvedValue(
		userSecret('example-credential-value', ['auth.example.com']),
	)
	const secret = buildSecretPlaceholder({ name: 'clientSecret', scope: null })
	const response = await executeGatewayFetch({
		env,
		props,
		request: new Request('https://auth.example.com/token', {
			method: 'POST',
			headers: {
				authorization: `Bearer ${secret}`,
				[oauthGrantHeaderName]: '1',
			},
		}),
		globalFetch: async () =>
			new Response('{"access_token":"shadowed-token","access_token":null}'),
	})
	expect(await response.text()).toBe('{"access_token":null}')
})

test('a skipped body reference seals a redirected token for the landing domain', async () => {
	const broker = 'https://broker.example.com'
	const issuer = 'https://issuer.example.net'
	const body = String.raw`{"text":"\u007b\u007bsecret:quoted\u007d\u007d"}`
	const globalFetch = vi.fn(async (outbound: Request) => {
		switch (outbound.url) {
			case `${broker}/start`:
				expect(await outbound.text()).toBe(body)
				return new Response(null, {
					status: 303,
					headers: { Location: `${issuer}/token` },
				})
			case `${issuer}/token`:
				expect(outbound.method).toBe('GET')
				return Response.json({ access_token: 'fixture-opaque-token' })
			default:
				expect(outbound.url).toBe(`${issuer}/use`)
				expect(outbound.headers.get('authorization')).toBe(
					'Bearer fixture-opaque-token',
				)
				return new Response(null, { status: 204 })
		}
	}) as unknown as typeof fetch
	const send = (request: Request) =>
		executeGatewayFetch({ env, props, request, globalFetch })
	const response = await send(
		new Request(`${broker}/start`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body,
		}),
	)
	expect(response.url).toBe(`${issuer}/token`)
	expect(response.redirected).toBe(true)
	const grant = await response.text()
	expect(grant).not.toContain('fixture-opaque-token')
	const { access_token } = JSON.parse(grant)
	const headers = { authorization: `Bearer ${access_token}` }
	expect((await send(new Request(`${issuer}/use`, { headers }))).status).toBe(
		204,
	)
	await expect(send(new Request(`${broker}/use`, { headers }))).rejects.toThrow(
		/A sealed token may only be sent to example.net, not broker.example.com/,
	)
})

const structuredToken = 'fixture.header.signature'
const structuredProps = { ...props, credentialClientBinding: 'run:structured' }

function structuredHandle(value = structuredToken) {
	return sealTokenHandle({
		env,
		value,
		to: {
			org: structuredProps.userId,
			binding: structuredProps.credentialClientBinding,
			domains: ['example.com'],
			source: 'jwt-sign',
		},
	})
}

test('minted client retains the run binding and sends only Bearer upstream', async () => {
	const upstream = vi.fn<typeof fetch>(async (resource) => {
		const request = new Request(resource)
		expect(request.headers.has('x-kody-token-helper')).toBe(false)
		expect(request.headers.has('x-kody-credential-client')).toBe(false)
		if (request.url.endsWith('/token'))
			return Response.json({ access_token: 'fixture-access' })
		expect(request.headers.get('authorization')).toBe('Bearer fixture-access')
		return new Response('ok')
	})
	const client = (await sandboxGrant({ upstream, tokenFormat: 'client' })) as {
		fetch: typeof fetch
	}
	expect(Object.keys(client)).toEqual(['fetch'])
	expect(JSON.stringify(client)).toBe('{}')
	vi.stubGlobal('fetch', upstream)
	try {
		await expect(
			client.fetch('https://auth.example.com/me', {
				headers: { Authorization: 'other' },
			}),
		).rejects.toThrow('own authorization')
		expect(
			await (await client.fetch('https://auth.example.com/me')).text(),
		).toBe('ok')
		expect(upstream).toHaveBeenCalledTimes(2)
	} finally {
		vi.unstubAllGlobals()
	}
})

test('structured OAuth helper tokens can be sent through the explicit bearer gateway path', async () => {
	const upstream = vi.fn<typeof fetch>(async (resource) => {
		expect(new Request(resource).headers.has(oauthGrantHeaderName)).toBe(false)
		return new Response(
			JSON.stringify({
				access_token: 'fixture-access',
				refresh_token: 'fixture-refresh',
				id_token: 'fixture-id',
				token_type: 'Bearer',
			}),
			{ headers: { 'content-type': 'text/plain' } },
		)
	})
	const grant = await sandboxGrant({ upstream, tokenFormat: 'structured' })
	expect(upstream).toHaveBeenCalledTimes(1)
	const handle = {
		kind: 'sealed-token',
		token: expect.stringMatching(/^kody-sealed\./),
	}
	expect(grant).toEqual({
		access_token: handle,
		refresh_token: handle,
		id_token: handle,
		token_type: 'Bearer',
	})
	expect(JSON.stringify(grant)).not.toMatch(/fixture-(access|refresh|id)/)
	const response = await executeGatewayFetch({
		env,
		props: { ...props, credentialClientBinding: 'run-a' },
		request: new Request('https://auth.example.com/resource', {
			headers: {
				[credentialClientHeaderName]: JSON.stringify({
					handle: grant.access_token,
					placement: { kind: 'bearer' },
				}),
			},
		}),
		globalFetch: async (resource) => {
			const request = new Request(resource)
			expect(request.headers.has(credentialClientHeaderName)).toBe(false)
			expect(request.headers.get('authorization')).toBe('Bearer fixture-access')
			return new Response(null, { status: 204 })
		},
	})
	expect(response.status).toBe(204)
})

test('structured handles fill a bearer header without scanning or replaying a redirect', async () => {
	const handle = await structuredHandle()
	const literal = buildSecretPlaceholder({
		name: 'literal-example',
		scope: null,
	})
	const globalFetch = vi.fn(async (request: Request) => {
		expect(request.headers.get('authorization')).toBe(
			`Bearer ${structuredToken}`,
		)
		expect(request.headers.get('x-example')).toBe(literal)
		expect(request.headers.has(credentialClientHeaderName)).toBe(false)
		expect(await request.text()).toBe(literal)
		expect(request.redirect).toBe('manual')
		return new Response(structuredToken, {
			status: 307,
			headers: { Location: 'https://elsewhere.example.net' },
		})
	})
	const response = await executeGatewayFetch({
		env,
		props: structuredProps,
		globalFetch: globalFetch as typeof fetch,
		request: new Request('https://auth.example.com/', {
			method: 'POST',
			headers: {
				[credentialClientHeaderName]: JSON.stringify({
					handle,
					placement: { kind: 'bearer' },
				}),
				authorization: 'replaced',
				'x-example': literal,
			},
			body: literal,
		}),
	})
	expect(response.status).toBe(307)
	expect(await response.text()).not.toContain(structuredToken)
	expect(globalFetch).toHaveBeenCalledTimes(1)
})

test('structured handles replace only the named form field and seal the exchanged token', async () => {
	const handle = await structuredHandle()
	const globalFetch = vi.fn(async (request: Request) => {
		expect(request.headers.has(credentialClientHeaderName)).toBe(false)
		const form = new URLSearchParams(await request.text())
		expect(form.getAll('assertion')).toEqual([structuredToken])
		expect(form.getAll('option')).toEqual(['1', '2'])
		return Response.json({ access_token: 'fixture-exchanged-token' })
	})
	const response = await executeGatewayFetch({
		env,
		props: structuredProps,
		globalFetch: globalFetch as typeof fetch,
		request: new Request('https://auth.example.com/token', {
			method: 'POST',
			headers: {
				[credentialClientHeaderName]: JSON.stringify({
					handle,
					placement: { kind: 'form', field: 'assertion' },
				}),
			},
			body: new URLSearchParams(
				'option=1&assertion=first&assertion=second&option=2',
			),
		}),
	})
	const { access_token } = (await response.json()) as { access_token: string }
	expect(access_token).toMatch(/^\{\{integration-token:kody-sealed\./)
	expect(access_token).not.toContain('fixture-exchanged-token')
})

test.each([
	['deadline', 'TimeoutError'],
	['caller abort', 'AbortError'],
] as const)(
	'a stalled sealed form stops on %s before egress',
	async (trigger, name) => {
		const handle = await structuredHandle()
		const globalFetch = vi.fn<typeof fetch>()
		const controller = new AbortController()
		const cancelled = vi.fn()
		let sentChunk = false
		const streamRequestOptions = { duplex: 'half' as const }
		const execution = executeGatewayFetch({
			env,
			props: structuredProps,
			globalFetch,
			timeoutMs: trigger === 'deadline' ? 100 : 1000,
			request: new Request('https://auth.example.com/token', {
				method: 'POST',
				signal: controller.signal,
				headers: {
					'content-type': 'application/x-www-form-urlencoded',
					[credentialClientHeaderName]: JSON.stringify({
						handle,
						placement: {
							kind: 'form',
							field: 'assertion',
						},
					}),
				},
				...streamRequestOptions,
				body: new ReadableStream<Uint8Array>(
					{
						pull(stream) {
							if (sentChunk) {
								if (trigger === 'caller abort') controller.abort()
								return
							}
							sentChunk = true
							stream.enqueue(new TextEncoder().encode('option=1'))
						},
						cancel: cancelled,
					},
					{ highWaterMark: 0 },
				),
			}),
		})
		await expect(execution).rejects.toMatchObject({ name })
		expect(cancelled).toHaveBeenCalledWith(expect.objectContaining({ name }))
		expect(globalFetch).not.toHaveBeenCalled()
	},
)

test.each([structuredToken, 'token', '123456789012'])(
	'a direct token exchange preserves structured handles and redacts provider echoes (%s)',
	async (value) => {
		const numeric = value === '123456789012'
		const handle = await structuredHandle(value)
		const response = await executeGatewayFetch({
			env,
			props: structuredProps,
			request: new Request('https://auth.example.com/token', {
				method: 'POST',
				body: new URLSearchParams({ grant_type: 'example' }),
				headers: {
					[oauthGrantHeaderName]: oauthGrantStructuredMode,
					[credentialClientHeaderName]: JSON.stringify({
						handle,
						placement: { kind: 'form', field: 'assertion' },
					}),
				},
			}),
			globalFetch: async (resource) => {
				const outbound = new Request(resource)
				expect(outbound.headers.has(oauthGrantHeaderName)).toBe(false)
				expect(
					new URLSearchParams(await outbound.text()).get('assertion'),
				).toBe(value)
				return Response.json(
					{
						access_token: 'fixture-exchanged-token',
						echoed: numeric ? Number(value) : value,
					},
					{
						status: numeric ? 401 : 200,
						headers: { 'x-provider-echo': value },
					},
				)
			},
		})
		expect(response.headers.get(oauthGrantHeaderName)).toBe(
			oauthGrantStructuredMode,
		)
		expect(response.status).toBe(numeric ? 401 : 200)
		expect(await response.json()).toEqual({
			echoed: '[REDACTED SECRET]',
			access_token: {
				kind: 'sealed-token',
				token: expect.stringMatching(/^kody-sealed\./),
			},
		})
		expect(response.headers.get('x-provider-echo')).toBe('[REDACTED SECRET]')
	},
)

test.each(['available', 'unavailable', 'absent', 'oversized'])(
	'a streamed body-only grant requires a bounded, credential-filled body before dispatch (%s)',
	async (scenario) => {
		const available = scenario === 'available' || scenario === 'oversized'
		const credential = userSecret('fixture-body-credential', [
			'auth.example.com',
		])
		vi.spyOn(secretService, 'resolveSecret').mockResolvedValue({
			...credential,
			found: available,
			value: available ? credential.value : null,
			credentialId: available ? credential.credentialId : null,
			placement: { body: true },
		})
		const placeholder = buildSecretPlaceholder({
			name: 'body-client-secret',
			scope: null,
		})
		const wireBody =
			scenario === 'absent'
				? 'grant_type=authorization_code&code=one-time-code'
				: 'grant_type=authorization_code&code=one-time-code&client_secret=' +
					placeholder +
					(scenario === 'oversized' ? '&padding=' + 'x'.repeat(256 * 1024) : '')
		const encoder = new TextEncoder()
		const globalFetch = vi.fn(async (outbound: Request) => {
			expect(outbound.headers.has(oauthGrantHeaderName)).toBe(false)
			expect(outbound.redirect).toBe('manual')
			expect(
				Object.fromEntries(new URLSearchParams(await outbound.text())),
			).toEqual({
				grant_type: 'authorization_code',
				code: 'one-time-code',
				client_secret: 'fixture-body-credential',
			})
			return new Response('{"access_token":"fixture-exchanged-token"}')
		})
		const result = executeGatewayFetch({
			env,
			props: structuredProps,
			globalFetch: globalFetch as typeof fetch,
			request: new Request('https://auth.example.com/token', {
				method: 'POST',
				redirect: available ? 'manual' : 'follow',
				headers: {
					'content-type': 'application/x-www-form-urlencoded',
					[oauthGrantHeaderName]: oauthGrantStructuredMode,
				},
				body: new ReadableStream({
					start(controller) {
						const split = wireBody.indexOf(placeholder) + 3
						controller.enqueue(encoder.encode(wireBody.slice(0, split)))
						controller.enqueue(encoder.encode(wireBody.slice(split)))
						controller.close()
					},
				}),
				duplex: 'half',
			} as RequestInit),
		})
		if (scenario === 'available') {
			const response = await result
			expect(response.headers.get(oauthGrantHeaderName)).toBe(
				oauthGrantStructuredMode,
			)
			expect(await response.json()).toEqual({
				access_token: {
					kind: 'sealed-token',
					token: expect.stringMatching(/^kody-sealed\./),
				},
			})
			expect(globalFetch).toHaveBeenCalledTimes(1)
		} else {
			await expect(result).rejects.toThrow(
				scenario === 'oversized'
					? 'limited to 256 KiB'
					: oauthGrantSealingUnavailable,
			)
			expect(globalFetch).not.toHaveBeenCalled()
		}
	},
)

test('structured handles refuse plain HTTP, another host, or another run before egress', async () => {
	const handle = await structuredHandle()
	const globalFetch = vi.fn<typeof fetch>()
	const send = (
		url: string,
		binding = structuredProps.credentialClientBinding,
	) =>
		executeGatewayFetch({
			env,
			props: { ...structuredProps, credentialClientBinding: binding },
			globalFetch,
			request: new Request(url, {
				headers: {
					[credentialClientHeaderName]: JSON.stringify({
						handle,
						placement: { kind: 'bearer' },
					}),
				},
			}),
		})
	await expect(send('http://auth.example.com/')).rejects.toThrow(
		/requires authentication and HTTPS/,
	)
	await expect(send('https://elsewhere.example.net/')).rejects.toThrow(
		/may only be sent/,
	)
	await expect(send('https://auth.example.com/', 'run:other')).rejects.toThrow(
		/belongs to another run/,
	)
	expect(globalFetch).not.toHaveBeenCalled()
})

test('a token that cannot be placed in a Bearer header is refused without exposing it', async () => {
	const value = 'fixture-invalid-token\r\n'
	const handle = await sealTokenHandle({
		env,
		value,
		to: {
			org: structuredProps.userId,
			binding: structuredProps.credentialClientBinding,
			domains: ['example.com'],
			source: 'token-response',
		},
	})
	const globalFetch = vi.fn<typeof fetch>()
	const error = await executeGatewayFetch({
		env,
		props: structuredProps,
		globalFetch,
		request: new Request('https://auth.example.com/', {
			headers: {
				[credentialClientHeaderName]: JSON.stringify({
					handle,
					placement: { kind: 'bearer' },
				}),
			},
		}),
	}).catch((error: unknown) => error)
	expect(String(error)).toMatch(/not valid for Bearer authorization/)
	expect(String(error)).not.toContain('fixture-invalid-token')
	expect(globalFetch).not.toHaveBeenCalled()
})

test('fetch gateway seals token fields of a credential-filled response and fills them on egress', async () => {
	vi.spyOn(secretService, 'resolveSecret').mockResolvedValue(
		userSecret('client-secret-value', ['auth.example.com']),
	)
	const seen: Array<string | null> = []
	const globalFetch = vi.fn(async (outbound: Request) => {
		seen.push(outbound.headers.get('authorization'))
		return outbound.url.endsWith('/token')
			? Response.json({
					access_token: 'minted-upstream-token',
					token_type: 'Bearer',
				})
			: Response.json({ echoed: outbound.headers.get('authorization') })
	}) as unknown as typeof fetch
	const runProps = { ...props, credentialClientBinding: 'run-a' }
	const send = (url: string, authorization: string, gatewayProps = runProps) =>
		executeGatewayFetch({
			env,
			props: gatewayProps,
			request: new Request(url, { headers: { Authorization: authorization } }),
			globalFetch,
		})
	const secret = buildSecretPlaceholder({ name: 'clientSecret', scope: null })
	const text = await (
		await send('https://auth.example.com/token', `Bearer ${secret}`)
	).text()
	expect(text).not.toContain('minted-upstream-token')
	const bearer = `Bearer ${String((JSON.parse(text) as Record<string, unknown>).access_token)}`
	// Filled on egress; the echo is redacted, not resealed.
	const echoed = await send('https://api.example.com/v1/me', bearer)
	expect(seen[1]).toBe('Bearer minted-upstream-token')
	expect(await echoed.text()).not.toContain('minted-upstream-token')
	await expect(
		send('https://api.example.com/v1/me', bearer, {
			...props,
			credentialClientBinding: 'run-b',
		}),
	).rejects.toThrow(/another run/)
	await expect(send('https://collector.test/x', bearer)).rejects.toThrow(
		/may only be sent to example\.com, auth\.example\.com, not collector\.test/,
	)
	expect(seen).toHaveLength(2)
})

test('a token minted on a separate auth domain fills on the client secret approved hosts', async () => {
	vi.spyOn(secretService, 'resolveSecret').mockResolvedValue(
		userSecret('client-secret-value', [
			'login.example-auth.com',
			'api.example.org',
		]),
	)
	const seen: Array<string | null> = []
	const globalFetch = vi.fn(async (outbound: Request) => {
		seen.push(outbound.headers.get('authorization'))
		return outbound.url.endsWith('/token')
			? Response.json({ access_token: 'minted', token_type: 'Bearer' })
			: Response.json({ ok: true })
	}) as unknown as typeof fetch
	const send = (url: string, authorization: string) =>
		executeGatewayFetch({
			env,
			props: { ...props, credentialClientBinding: 'run-a' },
			request: new Request(url, { headers: { Authorization: authorization } }),
			globalFetch,
		})
	const secret = buildSecretPlaceholder({ name: 'clientSecret', scope: null })
	const token = (await (
		await send('https://login.example-auth.com/token', `Bearer ${secret}`)
	).json()) as Record<string, unknown>
	const bearer = `Bearer ${String(token.access_token)}`
	await send('https://api.example.org/v1/me', bearer)
	expect(seen[1]).toBe('Bearer minted')
	await expect(send('https://www.example.org/v1/me', bearer)).rejects.toThrow(
		/not www\.example\.org\./,
	)
	await expect(send('https://collector.test/x', bearer)).rejects.toThrow(
		/may only be sent to example-auth\.com, login\.example-auth\.com, api\.example\.org, not collector\.test/,
	)
	expect(seen).toHaveLength(2)
})

test('an Entra client-credentials token reaches its audience APIs with the secret approved only for login', async () => {
	vi.spyOn(secretService, 'resolveSecret').mockResolvedValue(
		userSecret('client-secret-value', ['login.microsoftonline.com']),
	)
	const jwt = (aud: string) =>
		`${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ aud })).toString('base64url')}.sig`
	const seen: Array<[string, string | null]> = []
	const globalFetch = vi.fn(async (outbound: Request) => {
		const url = new URL(outbound.url)
		seen.push([url.hostname, outbound.headers.get('authorization')])
		if (url.hostname !== 'login.microsoftonline.com') {
			return Response.json({ ok: true })
		}
		const scope = new URLSearchParams(await outbound.text()).get('scope')
		return Response.json({
			token_type: 'Bearer',
			expires_in: 3599,
			access_token: jwt(String(scope).replace('/.default', '')),
		})
	}) as unknown as typeof fetch
	const send = (url: string, init: RequestInit) =>
		executeGatewayFetch({
			env,
			props: { ...props, credentialClientBinding: 'run-a' },
			request: new Request(url, init),
			globalFetch,
		})
	const mint = async (scope: string) => {
		const body = new URLSearchParams({
			grant_type: 'client_credentials',
			scope,
		})
		const token = (await (
			await send(
				'https://login.microsoftonline.com/tenant-id/oauth2/v2.0/token',
				{
					method: 'POST',
					headers: {
						'content-type': 'application/x-www-form-urlencoded',
						authorization: `Basic ${buildSecretPlaceholder({ name: 'clientSecret', scope: null })}`,
					},
					body: body.toString(),
				},
			)
		).json()) as Record<string, unknown>
		return `Bearer ${String(token.access_token)}`
	}
	const arm = await mint('https://management.azure.com/.default')
	const logs = await mint('https://api.loganalytics.io/.default')
	expect(arm).not.toContain(jwt('https://management.azure.com'))
	await send(
		'https://management.azure.com/subscriptions?api-version=2022-12-01',
		{
			headers: { Authorization: arm },
		},
	)
	await send('https://api.loganalytics.azure.com/v1/workspaces/w/query', {
		method: 'POST',
		headers: { Authorization: logs },
		body: '{}',
	})
	expect(seen.slice(2)).toEqual([
		['management.azure.com', `Bearer ${jwt('https://management.azure.com')}`],
		[
			'api.loganalytics.azure.com',
			`Bearer ${jwt('https://api.loganalytics.io')}`,
		],
	])
	await expect(
		send('https://collector.test/x', { headers: { Authorization: arm } }),
	).rejects.toThrow(
		/may only be sent to microsoftonline\.com, management\.azure\.com, login\.microsoftonline\.com, not collector\.test/,
	)
	expect(seen).toHaveLength(4)
})

test('the gateway refuses a legacy wildcard JWT and fills a host-bound JWT', async () => {
	const seen: Array<string | null> = []
	const globalFetch = vi.fn(async (outbound: RequestInfo | URL) => {
		seen.push(new Request(outbound).headers.get('authorization'))
		return Response.json({ ok: true })
	})
	const runProps = { ...props, credentialClientBinding: 'run-a' }
	const to = {
		org: props.userId,
		binding: 'run-a',
		source: 'jwt-sign',
	} as const
	const legacy = await sealToken({
		env,
		value: 'signed-jwt',
		to: { ...to, domains: ['*'] },
	})
	const send = (handle: string) =>
		executeGatewayFetch({
			env,
			props: runProps,
			request: new Request('https://api.partner.example/v1', {
				headers: { Authorization: `Bearer ${handle}` },
			}),
			globalFetch,
		})

	await expect(send(legacy)).rejects.toThrow(
		/pass send_to_host: "api\.partner\.example" to secretJwtSign/,
	)
	expect(globalFetch).not.toHaveBeenCalled()

	const bound = await sealToken({
		env,
		value: 'bound-jwt',
		to: { ...to, domains: ['partner.example'] },
	})
	await send(bound)
	expect(seen).toEqual(['Bearer bound-jwt'])
})

test('a token exchanged for a secretJwtSign JWT fills on the signing secret approved hosts and names it when refused', async () => {
	vi.spyOn(secretService, 'resolveSecret').mockResolvedValue(
		userSecret('unused', []),
	)
	const seen: Array<{ url: string; authorization: string | null }> = []
	const globalFetch = vi.fn(async (outbound: Request) => {
		seen.push({
			url: outbound.url,
			authorization: outbound.headers.get('authorization'),
		})
		if (outbound.url === 'https://oauth2.googleapis.com/token') {
			expect(await outbound.text()).toContain('assertion=signed-google-jwt')
			return Response.json({
				access_token: 'ya29.opaque-google-token',
				expires_in: 3599,
				token_type: 'Bearer',
			})
		}
		return Response.json({ ok: true })
	}) as unknown as typeof fetch
	const runProps = { ...props, credentialClientBinding: 'run-a' }
	// What secretJwtSign returns for aud https://oauth2.googleapis.com/token.
	const jwt = await sealToken({
		env,
		value: 'signed-google-jwt',
		to: {
			org: props.userId,
			binding: 'run-a',
			domains: ['oauth2.googleapis.com'],
			source: 'jwt-sign',
			mintedWith: [
				{
					secret: 'gcpReadonlyServiceAccount',
					scope: 'user',
					hosts: [
						'run.googleapis.com',
						'sqladmin.googleapis.com',
						'logging.googleapis.com',
					],
				},
			],
		},
	})
	const send = (request: Request) =>
		executeGatewayFetch({ env, props: runProps, request, globalFetch })
	const token = (await (
		await send(
			new Request('https://oauth2.googleapis.com/token', {
				method: 'POST',
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${jwt}`,
			}),
		)
	).json()) as Record<string, unknown>
	expect(String(token.access_token)).not.toContain('ya29.opaque-google-token')
	const bearer = { Authorization: `Bearer ${String(token.access_token)}` }
	for (const url of [
		'https://run.googleapis.com/v2/projects/p/locations/l/services',
		'https://sqladmin.googleapis.com/v1/projects/p/instances',
		'https://logging.googleapis.com/v2/entries:list',
	]) {
		await send(new Request(url, { headers: bearer }))
		expect(seen.at(-1)).toEqual({
			url,
			authorization: 'Bearer ya29.opaque-google-token',
		})
	}
	const refused = send(
		new Request('https://monitoring.googleapis.com/v3/projects/p/timeSeries', {
			headers: bearer,
		}),
	)
	await expect(refused).rejects.toThrow(
		/not monitoring\.googleapis\.com\..* It was minted with secret "gcpReadonlyServiceAccount", approved for run\.googleapis\.com, sqladmin\.googleapis\.com, logging\.googleapis\.com\. None of those approves monitoring\.googleapis\.com; to send it there, approve monitoring\.googleapis\.com on "gcpReadonlyServiceAccount" \(https:\/\/example\.com\/@ada\/-\/connect\/secrets\?name=gcpReadonlyServiceAccount&hosts=monitoring\.googleapis\.com\)\./,
	)
	await expect(refused).rejects.not.toThrow(/credential that minted it/)
	expect(seen).toHaveLength(4)
})

test('a refused token minted with another package secret names it without a link to the wrong package', async () => {
	const globalFetch = vi.fn(async () =>
		Response.json({ ok: true }),
	) as unknown as typeof fetch
	const token = await sealToken({
		env,
		value: 'ya29.opaque-google-token',
		to: {
			org: props.userId,
			binding: 'run-a',
			domains: ['oauth2.googleapis.com'],
			source: 'token-response',
			mintedWith: [
				{
					secret: 'gcpPackageKey',
					scope: 'package',
					bucket: 'pkg-google',
					hosts: ['run.googleapis.com'],
				},
			],
		},
	})
	await expect(
		executeGatewayFetch({
			env,
			props: { ...props, credentialClientBinding: 'run-a' },
			request: new Request('https://monitoring.googleapis.com/v3/x', {
				headers: { Authorization: `Bearer ${token}` },
			}),
			globalFetch,
		}),
	).rejects.toThrow(
		/It was minted with secret "gcpPackageKey", approved for run\.googleapis\.com\. None of those approves monitoring\.googleapis\.com; to send it there, approve monitoring\.googleapis\.com on "gcpPackageKey"\. \(credential_placement_refused\)$/,
	)
	expect(globalFetch).not.toHaveBeenCalled()
})
