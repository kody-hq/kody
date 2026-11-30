import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { executeGatewayFetch } from './fetch-gateway.ts'
import type { expandSecretPlaceholders } from './fetch-gateway.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import * as usageModule from '#worker/usage/record-usage.ts'

type GatewayProps = Omit<
	Parameters<typeof expandSecretPlaceholders>[0]['props'],
	'request'
> & { request: RequestContext }
type CallableMethods = Record<string, (...args: unknown[]) => unknown>

export function registerFetchGatewayProviderTests({
	expand,
	createPathOnlyRequest,
	env,
	props,
	secretService,
	providerService,
}: {
	expand: (request: Request, runProps?: GatewayProps) => Promise<Request>
	createPathOnlyRequest: (url: string) => Request
	env: Env
	props: GatewayProps
	secretService: object
	providerService: object
}) {
	const secretMethods = secretService as unknown as CallableMethods
	const providerMethods = providerService as unknown as CallableMethods
	test('fetch gateway provider placeholders: normalize mixed case, deny wrong host and non-HTTPS without user secrets', async () => {
		const providerRef = 'i/cccccccc-cccc-4ccc-8ccc-cccccccccccc/password'
		const providerRequest = (url: string, placeholder: string) =>
			new Request(url, { headers: { Authorization: `Bearer ${placeholder}` } })
		const canonical = `{{secret/1password:${providerRef}}}`
		vi.spyOn(providerMethods, 'getSecretProviderBinding').mockReturnValue(
			Effect.succeed(null),
		)
		const resolveSpy = vi
			.spyOn(providerMethods, 'resolveProviderSecret')
			.mockReturnValue(
				Effect.succeed({
					provider: '1password',
					ref: providerRef,
					canonicalRef: providerRef,
					value: 'vault-password',
					hosts: ['app.example.com'],
				}),
			)
		const userSecretSpy = vi.spyOn(secretMethods, 'resolveSecret')

		const allowed = await expand(
			providerRequest('https://app.example.com/login', canonical),
		)
		expect(allowed.headers.get('Authorization')).toBe('Bearer vault-password')
		expect(resolveSpy).toHaveBeenCalledTimes(1)
		expect(resolveSpy).toHaveBeenCalledWith(
			expect.objectContaining({ request: props.request }),
		)
		const inPath = await expand(
			new Request(`https://app.example.com/v1/${canonical}/me`),
		)
		expect(inPath.url).toBe('https://app.example.com/v1/vault-password/me')

		await expect(
			expand(providerRequest('https://evil.example.com/login', canonical)),
		).rejects.toThrow('not allowed for host "evil.example.com"')
		await expect(
			expand(providerRequest('http://app.example.com/login', canonical)),
		).rejects.toThrow(/HTTPS/)
		expect(userSecretSpy).not.toHaveBeenCalled()

		const mixedCase = await expand(
			providerRequest(
				'https://app.example.com/login',
				`{{secret/1Password: ${providerRef} }}`,
			),
		)
		expect(mixedCase.headers.get('Authorization')).toBe('Bearer vault-password')
		expect(resolveSpy).toHaveBeenLastCalledWith(
			expect.objectContaining({ provider: '1Password', ref: providerRef }),
		)
	})

	test('fetch gateway resolves path-only URLs against baseUrl and sets a default User-Agent', async () => {
		expect((await expand(createPathOnlyRequest('/'))).url).toBe(
			'https://example.com/',
		)
		expect((await expand(createPathOnlyRequest('/core/log'))).url).toBe(
			'https://example.com/core/log',
		)

		// GitHub rejects UA-less requests with an opaque 403, and workerd sends
		// no UA by default. Pin presence/override, not the default string value.
		const github = (headers?: HeadersInit) =>
			expand(new Request('https://api.github.com/user', { headers }))
		expect((await github()).headers.get('user-agent')).toBeTruthy()
		expect(
			(await github({ 'User-Agent': 'my-package/2.0' })).headers.get(
				'user-agent',
			),
		).toBe('my-package/2.0')
		expect(
			(await github({ 'x-kody-secret-resolution': 'off' })).headers.get(
				'user-agent',
			),
		).toBeTruthy()
	})

	test('gateway fetch meters a cross-org package-app visit to the visiting org', async () => {
		const recordUsageSpy = vi
			.spyOn(usageModule, 'recordUsage')
			.mockReturnValue(Effect.succeed(undefined))
		const fetchStub = vi.fn(async () => new Response('ok', { status: 200 }))
		try {
			const response = await runEdge(
				executeGatewayFetch({
					env,
					props: {
						...props,
						request: {
							...props.request!,
							billing: { orgId: ownerIdFromStored('org-visitor') },
						},
					},
					request: new Request('https://api.example.com/data'),
					globalFetch: fetchStub,
				}),
			)
			await response.arrayBuffer()
			await vi.waitFor(() => expect(recordUsageSpy).toHaveBeenCalled())
			expect(recordUsageSpy.mock.calls[0]?.[1]).toMatchObject({
				userId: 'org-visitor',
				eventType: 'outbound_fetch',
			})
		} finally {
			recordUsageSpy.mockRestore()
		}
	})
}
