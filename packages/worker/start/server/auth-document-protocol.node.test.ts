import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
} from '@tanstack/react-router'
import { expect, test, vi } from 'vitest'
import { redirectToLogin } from '#app/auth-redirect.ts'
import { parseCredentialApprovalQuery } from '#universal/credential-contracts.ts'
import { parseRouterSearch, stringifyRouterSearch } from '../router-search.ts'
import { loginDocumentPost } from './auth-document-protocol.ts'

const { authenticateWebsite } = vi.hoisted(() => ({
	authenticateWebsite: vi.fn(),
}))
vi.mock('./request-env.ts', () => ({
	getStartRequestEnv: () => ({ COOKIE_SECRET: 'test-cookie-secret' }),
}))
vi.mock('../../src/identity/auth-operations.ts', () => ({
	authenticateWebsite,
}))

test.each([
	{ status: 401, data: { error: 'Invalid credentials.' }, path: '/login' },
	{ status: 200, data: { requiresTwoFactor: true }, path: '/verify' },
])(
	'password document redirect to $path retains the add-account index',
	async ({ status, data, path }) => {
		authenticateWebsite.mockResolvedValueOnce({
			status,
			data,
			headers: new Headers(),
		})
		const response = await loginDocumentPost({
			request: new Request(
				'https://kody.test/login?intent=add-account&index=0&redirectTo=%2Faccount%2Fsecurity',
				{
					method: 'POST',
					headers: { Origin: 'https://kody.test' },
					body: new URLSearchParams({
						email: 'demo@example.test',
						password: 'test-password',
					}),
				},
			),
		})
		expect(response.status).toBe(303)
		const location = new URL(
			response.headers.get('Location')!,
			'https://kody.test',
		)
		expect(location.pathname).toBe(path)
		expect(Object.fromEntries(location.searchParams)).toEqual({
			intent: 'add-account',
			index: '0',
			redirectTo: '/account/security',
			...(status === 401 ? { formError: 'invalid' } : {}),
		})
	},
)

test('ordinary password verification keeps its original return URL', async () => {
	authenticateWebsite.mockResolvedValueOnce({
		status: 200,
		data: { requiresTwoFactor: true },
		headers: new Headers(),
	})
	const response = await loginDocumentPost({
		request: new Request(
			'https://kody.test/login?index=0&redirectTo=%2Faccount%2Fsecurity',
			{
				method: 'POST',
				headers: { Origin: 'https://kody.test' },
				body: new URLSearchParams({
					email: 'demo@example.test',
					password: 'test-password',
				}),
			},
		),
	})
	expect(response.status).toBe(303)
	expect(response.headers.get('Location')).toBe(
		'/verify?redirectTo=%2Faccount%2Fsecurity',
	)
})

test.each(['repeated', 'JSON array'])(
	'credential approvals with %s values survive a signed-out login round-trip',
	async (encoding) => {
		const origin = 'https://kody.test'
		const path = '/@example/package/approve-credentials'
		const name = 'mine[api]'
		const picks = ['id:one', 'id:two']
		const params = new URLSearchParams()
		if (encoding === 'repeated') {
			for (const pick of picks) params.append(name, pick)
		} else {
			params.set(name, JSON.stringify(picks))
		}
		const initialHref = `${path}?${params}`
		const router = createRouter({
			origin,
			history: createMemoryHistory({ initialEntries: [initialHref] }),
			routeTree: createRootRoute(),
			parseSearch: parseRouterSearch,
			stringifySearch: stringifyRouterSearch,
		})
		const proposalLocation = router.latestLocation
		expect(
			new URLSearchParams(proposalLocation.searchStr).getAll(name),
		).toEqual(params.getAll(name))
		const login = redirectToLogin(new Request(origin + initialHref), {
			redirectTo: path + proposalLocation.searchStr,
		})
		expect(login.status).toBe(302)
		const loginUrl = new URL(login.headers.get('Location')!)
		expect(loginUrl.pathname).toBe('/login')
		expect(loginUrl.searchParams.get('redirectTo')).toBe(initialHref)

		authenticateWebsite.mockResolvedValueOnce({
			status: 200,
			data: {},
			headers: new Headers(),
		})
		const response = await loginDocumentPost({
			request: new Request(loginUrl, {
				method: 'POST',
				headers: { Origin: origin },
				body: new URLSearchParams({
					email: 'fixture@example.test',
					password: 'test-password',
				}),
			}),
		})
		expect(response.status).toBe(303)
		const resumed = response.headers.get('Location')!
		expect(resumed).toBe(initialHref)
		router.update({
			history: createMemoryHistory({ initialEntries: [resumed] }),
		})
		const proposal = parseCredentialApprovalQuery(
			new URLSearchParams(router.latestLocation.searchStr),
		)
		expect(proposal.errors).toEqual([])
		expect(proposal.changes).toMatchObject([
			{ needKey: 'api', credentials: [{ id: 'one' }, { id: 'two' }] },
		])
	},
)

test('a missing human-check token redirects back to plain login without credentials', async () => {
	authenticateWebsite.mockResolvedValueOnce({
		status: 400,
		data: { error: 'Please complete the human verification challenge.' },
		headers: new Headers(),
	})
	const response = await loginDocumentPost({
		request: new Request(
			'https://kody.test/login?plain=1&redirectTo=%2Faccount%2Fsecurity',
			{
				method: 'POST',
				headers: { Origin: 'https://kody.test' },
				body: new URLSearchParams({
					email: 'demo@example.test',
					password: 'test-password',
				}),
			},
		),
	})
	expect(response.status).toBe(303)
	expect(response.headers.get('Location')).toBe(
		'/login?plain=1&redirectTo=%2Faccount%2Fsecurity&formError=human_check',
	)
})

test.each<Record<string, string>>([
	{},
	{ Origin: 'https://other.test', 'Sec-Fetch-Site': 'same-origin' },
	{ 'Sec-Fetch-Site': 'same-site', Referer: 'https://kody.test/login' },
	{ Referer: 'https://other.test/login' },
])(
	'plain sign-in checks same-origin evidence before authentication',
	async (headers) => {
		authenticateWebsite.mockClear()
		const request = new Request('https://kody.test/login', {
			method: 'POST',
			headers: new Headers(headers),
			body: new URLSearchParams({ email: 'fixture@example.test' }),
		})
		const reply = await loginDocumentPost({ request })
		expect(reply.status).toBe(403)
		expect(authenticateWebsite).not.toHaveBeenCalled()
	},
)
