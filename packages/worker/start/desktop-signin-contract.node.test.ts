import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { QueryClient } from '@tanstack/react-query'
import {
	createMemoryHistory,
	createRouter,
	isRedirect,
} from '@tanstack/react-router'
import { expect, test, vi } from 'vitest'
import {
	createAuthCookie,
	readParsedAuthSession,
	setAuthSessionSecret,
} from '#app/auth-session.ts'
import { secureNativeResponse } from '#app/native-response-envelope.ts'
import { approveDesktopLogin } from '#start/server/desktop-auth'
import { desktopPullRequestReleaseIntent } from '../../../tools/ci/desktop-signin-intent.ts'
import { clientReleaseIntents } from '../../../tools/client-release-intent.ts'
import { desktopSignInClient } from './desktop-signin-client.fixture.ts'
import { routeTree } from './routeTree.gen.ts'

type TestEnv = Parameters<typeof secureNativeResponse>[2]

const context = vi.hoisted(() => ({
	env: {} as TestEnv,
	request: undefined as unknown as Request,
}))
vi.mock('@tanstack/react-start', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	createServerFn: () => {
		let validate = (input: unknown) => input
		const builder = {
			middleware: () => builder,
			validator: (input: typeof validate | { parse: typeof validate }) => {
				validate =
					typeof input === 'function' ? input : (data) => input.parse(data)
				return builder
			},
			handler:
				(run: (input: { data: unknown }) => unknown) =>
				(input: { data: unknown }) =>
					run({ data: validate(input.data) }),
		}
		return builder
	},
}))
vi.mock('@tanstack/react-start/server', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	getRequest: () => context.request,
}))
vi.mock('./server/request-env.ts', () => ({
	getStartRequestEnv: () => context.env,
}))
vi.mock('./server/auth-mutation-context.ts', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	publicAuthContext: async () => undefined,
}))
vi.mock('./server/mutation-context.ts', async (importOriginal) => {
	const withUser = async (
		_options: unknown,
		run: (input: {
			env: TestEnv
			request: Request
			user: { email: string; sessionUserId: string }
		}) => unknown,
	) => {
		if (!(await readParsedAuthSession(context.request)))
			throw new Error('Browser session missing.')
		return run({ ...context, user: { email, sessionUserId: personId } })
	}
	return {
		...(await importOriginal<Record<string, unknown>>()),
		withWebsiteRead: withUser,
		withWebsiteMutation: withUser,
	}
})
vi.mock('#app/authenticated-user.ts', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	readAuthenticatedAppUser: async (request: Request) =>
		readParsedAuthSession(request),
}))
vi.mock('#app/session-info.ts', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	loadSessionInfo: async (request: Request) => ({
		session: (await readParsedAuthSession(request))?.session,
	}),
}))
vi.mock('#worker/audit-log.ts', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	logAuditEvent: async () => undefined,
}))

const origin = 'https://kody.test'
const email = 'desktop@example.test'
const personId = 'a'.repeat(64)
const cookieSecret = 'test-only-secret-0123456789abcdef0123456789'
const router = createRouter({
	routeTree,
	history: createMemoryHistory(),
	context: { queryClient: new QueryClient(), getCommittedPage: () => null },
})

async function probe(
	signIn: ReturnType<typeof desktopSignInClient>,
	existing: Array<string> = [],
) {
	using db = new DatabaseSync(':memory:')
	db.exec(
		readFileSync(
			new URL('../migrations/0215-desktop-browser-login.sql', import.meta.url),
			'utf8',
		),
	)
	db.exec(
		readFileSync(
			new URL(
				'../migrations/0398-desktop-grant-source-token.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	db.exec(
		'CREATE TABLE api_tokens (id TEXT, user_id TEXT, created_via TEXT, revoked_at TEXT, rotated_at TEXT, deleted_at TEXT, expires_at TEXT)',
	)
	db.exec(
		'CREATE TABLE users (stable_user_id TEXT, email TEXT, password_changed_at TEXT, deleted_at TEXT, deleting_at TEXT, suspended_at TEXT)',
	)
	db.prepare('INSERT INTO users (stable_user_id,email) VALUES (?,?)').run(
		personId,
		email,
	)
	context.env = {
		COOKIE_SECRET: cookieSecret,
		APP_DB: {
			prepare: (sql: string) => ({
				bind: (...values: Array<string | number>) => ({
					first: async () => db.prepare(sql).get(...values) ?? null,
					run: async () => db.prepare(sql).run(...values),
				}),
			}),
		},
	} as unknown as TestEnv
	setAuthSessionSecret(cookieSecret)
	const browserCookie = (
		await createAuthCookie(
			{ stableUserId: personId, email, rememberMe: false },
			true,
		)
	).split(';', 1)[0]!

	async function transport(request: Request) {
		const url = new URL(request.url)
		expect(url.origin).toBe(origin)
		context.request = request
		const [, , route] = router.getMatchedRoutes(url.pathname)
		if (!route || route.fullPath !== url.pathname)
			return new Response(null, { status: 404 })
		if (request.method === 'HEAD' && route.options.loader) {
			return secureNativeResponse(
				request,
				new Response(null, { headers: { 'Content-Type': 'text/html' } }),
				context.env,
				'test-nonce',
			)
		}
		const handlers = route.options.server?.handlers as
			| Record<
					string,
					(input: { request: Request; params: object }) => Promise<Response>
			  >
			| undefined
		return (
			(await handlers?.[request.method]?.({ request, params: {} })) ??
			new Response(null, { status: 405 })
		)
	}

	for (const mode of ['login', 'signup'] as const) {
		const cookies = new Map(
			existing.map((name) => [name, { url: origin, name, value: 'previous' }]),
		)
		const cookie = await signIn({
			origin,
			mode,
			cookies,
			transport,
			async approve(url) {
				expect(url.origin).toBe(origin)
				const [, , route] = router.getMatchedRoutes(url.pathname)
				expect(route?.fullPath).toBe(url.pathname)
				const load = route?.options.loader as
					| ((input: {
							location: { searchStr: string }
					  }) => Promise<{ personId: string }>)
					| undefined
				expect(load).toBeTypeOf('function')
				context.request = new Request(url)
				const redirect = await load!({
					location: { searchStr: url.search },
				}).catch((error: unknown) => error)
				if (!isRedirect(redirect))
					throw new Error('Desktop login did not redirect an unsigned browser.')
				const login = new URL(redirect.options.href!, origin)
				expect(login.pathname).toBe(`/${mode}`)
				const resumed = new URL(login.searchParams.get('redirectTo')!, origin)
				expect(resumed.pathname).toBe(url.pathname)
				expect(Object.fromEntries(resumed.searchParams)).toEqual(
					Object.fromEntries(url.searchParams),
				)
				context.request = new Request(resumed, {
					headers: { Cookie: browserCookie },
				})
				const loaded = await load!({ location: { searchStr: resumed.search } })
				const { callback } = await approveDesktopLogin({
					data: {
						...Object.fromEntries(resumed.searchParams),
						personId: loaded.personId,
					},
				})
				return callback
			},
		})
		expect([...cookies.keys()]).toEqual([cookie.name])
		const authenticated = await transport(
			new Request(new URL('/session', cookie.url), {
				headers: { Cookie: `${cookie.name}=${cookie.value}` },
			}),
		)
		expect(authenticated.status).toBe(200)
		expect(await authenticated.json()).toMatchObject({
			ok: true,
			session: { stableUserId: personId },
		})
	}
}

test('fresh desktop login and signup clear recovery and renewal cookies from the previous account', async () => {
	await probe(desktopSignInClient(), [
		'__Host-kody_session_renewal',
		'__Host-kody_session_retry_1',
		'__Host-kody_session_retry_1_renewal',
	])
})

test('desktop sign-in succeeds or a compatible client fix has desktop release intent', async () => {
	const source = process.env.DESKTOP_SIGNIN_PUBLISHED_SOURCE
	if (!source) {
		await expect(probe(desktopSignInClient())).resolves.toBeUndefined()
		return
	}
	const published = desktopSignInClient(source)
	try {
		await probe(published)
		console.log(
			`Desktop sign-in is compatible with published Source ${source}.`,
		)
	} catch (publishedError) {
		await probe(desktopSignInClient())
		const base = process.env.DESKTOP_SIGNIN_INTENT_BASE
		if (!base)
			throw new Error(
				`Published desktop Source ${source} cannot sign in against this server. Publish a compatible desktop release before deploying. ${String(publishedError)}`,
				{ cause: publishedError },
			)
		const hasIntent =
			process.env.GITHUB_EVENT_NAME === 'pull_request'
				? desktopPullRequestReleaseIntent(base)
				: clientReleaseIntents('desktop', base, 'HEAD').length > 0
		if (!hasIntent)
			throw new Error(
				`Published desktop Source ${source} cannot sign in. Preserve compatibility or ensure the squash merge message carries desktop release intent for the matching fix. ${String(publishedError)}`,
				{ cause: publishedError },
			)
		console.log(
			`Published desktop Source ${source} cannot sign in, but the candidate client works and has desktop release intent.`,
		)
	}
})
