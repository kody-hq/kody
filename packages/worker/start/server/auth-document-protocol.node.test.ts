import { expect, test, vi } from 'vitest'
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
