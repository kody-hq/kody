import { chromium, type Browser } from 'playwright'
import { expect, test, vi } from 'vitest'
import { buildCredentialPatternCheck } from '#worker/repo/credential-pattern-check.ts'
import type { RehearsalSession } from './kody-session.ts'
import { rehearsalUser } from './rehearsal-env.ts'
import { personalPackageFiles } from './rehearsal-packages.ts'
import {
	approveSecretHost,
	assertNotSeeded,
	classifyRehearsalSeed,
	completePasswordSetup,
	connectMockIntegration,
	rehearsalSeedEmails,
	rehearsalSeedStatus,
	seedRehearsalBilling,
} from './seed.ts'

function fakeSeedStatusApi(input: {
	userCount: number
	carolAutoRefill?: boolean
}) {
	const querySql: Array<string> = []
	const fetcher: typeof fetch = async (inputUrl, init) => {
		const url = new URL(String(inputUrl))
		const method = init?.method ?? 'GET'
		const path = url.pathname.replace(/^.*\/d1\/database/, '')
		if (path === '' && method === 'GET') {
			const name = url.searchParams.get('name') ?? ''
			const uuid = name.endsWith('-audit-db')
				? 'audit-uuid'
				: name.endsWith('-jobs-db')
					? 'jobs-uuid'
					: 'app-uuid'
			return Response.json({ success: true, result: [{ name, uuid }] })
		}
		const [, uuid = '', ...rest] = path.split('/')
		const action = rest.join('/')
		if (action === 'query' && method === 'POST' && uuid === 'app-uuid') {
			const sql = String(JSON.parse(String(init?.body)).sql)
			querySql.push(sql)
			return Response.json({
				success: true,
				result: [
					{
						results: [
							{
								n: input.userCount,
								carol_auto_refill: input.carolAutoRefill ? 1 : null,
							},
						],
					},
				],
			})
		}
		throw new Error(`unexpected ${method} ${url.pathname}`)
	}
	return {
		fetcher,
		querySql,
		client: {
			accountId: 'acct',
			apiToken: 'token',
			fetcher,
			sleep: async () => {},
		},
	}
}

const worker = 'kody-branch-teams-rehearsal'

test('seedRehearsalBilling targets personal org slugs for plan and credit grants', async () => {
	const execute = vi.fn<RehearsalSession['execute']>().mockResolvedValue({})
	await seedRehearsalBilling({
		email: 'admin@example.com',
		cookieHeader: '',
		execute,
		api: async () => ({}),
		request: async () => ({ status: 200, body: null, location: null }),
		close: async () => {},
	})
	const reason = 'Preview migration rehearsal seed'
	const alice = rehearsalUser('alice').username
	const bob = rehearsalUser('bob').username
	const carol = rehearsalUser('carol').username
	expect(execute.mock.calls.map(([, params]) => params)).toEqual([
		{
			capability: 'adminOrgPlanSet',
			input: { org: alice, plan: 'pro', reason },
		},
		{
			capability: 'adminOrgPlanSet',
			input: { org: carol, plan: 'pro', reason },
		},
		{
			capability: 'adminOrgCreditGrant',
			input: { org: alice, amountCents: 2500, reason },
		},
		{
			capability: 'adminOrgCreditGrant',
			input: { org: bob, amountCents: 500, reason },
		},
		{
			capability: 'adminOrgCreditGrant',
			input: { org: carol, amountCents: 1500, reason },
		},
	])
})

test('completePasswordSetup submits the website form and waits for confirmation', async () => {
	const fill = vi.fn()
	const click = vi.fn()
	const waitFor = vi.fn()
	const page = {
		goto: vi.fn(),
		getByLabel: vi.fn(() => ({ fill })),
		getByRole: vi.fn(() => ({ click })),
		getByText: vi.fn(() => ({ waitFor })),
	}
	const browser = { newPage: vi.fn(() => page), close: vi.fn() }
	const launch = vi
		.spyOn(chromium, 'launch')
		.mockResolvedValue(browser as unknown as Browser)
	const origin = 'https://preview.example.com'
	const input = {
		origin,
		setupLink: `${origin}/reset-password?token=synthetic`,
		password: 'synthetic-password',
	}
	try {
		await expect(
			completePasswordSetup({
				...input,
				setupLink: 'https://other.example.com/reset-password?token=synthetic',
			}),
		).rejects.toThrow(
			'Expected a password setup link on the rehearsal preview.',
		)
		expect(launch).not.toHaveBeenCalled()
		await completePasswordSetup(input)
		expect(page.goto).toHaveBeenCalledWith(input.setupLink)
		expect(page.getByLabel).toHaveBeenCalledWith('New password')
		expect(fill).toHaveBeenCalledWith(input.password)
		expect(page.getByRole).toHaveBeenCalledWith('button', {
			name: 'Update password',
		})
		expect(click).toHaveBeenCalledOnce()
		expect(page.getByText).toHaveBeenCalledWith(
			'Password updated. You can sign in.',
			{ exact: true },
		)
		expect(waitFor).toHaveBeenCalledOnce()
		expect(browser.close).toHaveBeenCalledOnce()
		waitFor.mockRejectedValueOnce(new Error(input.setupLink))
		await expect(completePasswordSetup(input)).rejects.toThrow(
			'The rehearsal password setup form did not confirm the new password.',
		)
		expect(browser.close).toHaveBeenCalledTimes(2)
	} finally {
		launch.mockRestore()
	}
})

test('seed host approval and mock OAuth use the signed-in website flows', async () => {
	const click = vi.fn()
	const fill = vi.fn()
	const waitFor = vi.fn()
	const page = {
		goto: vi.fn<(url: string) => Promise<void>>(),
		getByRole: vi.fn(() => ({ click, isVisible: vi.fn(() => false), waitFor })),
		getByText: vi.fn(() => ({ waitFor })),
		locator: vi.fn(() => ({ fill, waitFor })),
	}
	const context = { addCookies: vi.fn(), newPage: vi.fn(() => page) }
	const browser = { newContext: vi.fn(() => context), close: vi.fn() }
	const launch = vi
		.spyOn(chromium, 'launch')
		.mockResolvedValue(browser as unknown as Browser)
	const session = {
		cookieHeader: 'kody_session=test-cookie',
	} as RehearsalSession
	const app = 'https://preview.example.com'
	const mockCloudflare = 'https://mock.example.com'
	try {
		await approveSecretHost(session, {
			origin: app,
			orgSlug: 'test-org',
			name: 'test-key',
			host: 'mock.example.com',
			packageId: 'test-package',
		})
		const hostLink = new URL(page.goto.mock.calls[0]?.[0] ?? '')
		expect(hostLink.pathname).toBe('/@test-org/-/connect/secrets')
		expect(hostLink.searchParams.get('scope')).toBe('package')
		expect(hostLink.searchParams.get('packageId')).toBe('test-package')
		expect(hostLink.searchParams.get('hosts')).toBe('mock.example.com')
		expect(context.addCookies).toHaveBeenCalledWith([
			expect.objectContaining({ domain: 'preview.example.com', secure: true }),
		])
		expect(page.getByRole).toHaveBeenCalledWith('button', {
			name: 'Allow access',
			exact: true,
		})
		expect(page.getByRole).toHaveBeenCalledWith('heading', {
			name: 'Access allowed',
			exact: true,
		})
		expect(click).toHaveBeenCalledOnce()

		await connectMockIntegration(session, { app, api: app, mockCloudflare })
		const oauthLink = new URL(page.goto.mock.calls[1]?.[0] ?? '')
		expect(oauthLink.pathname).toBe('/connect/oauth')
		expect(oauthLink.searchParams.get('tokenUrl')).toBe(
			mockCloudflare + '/__mocks/rehearsal/oauth/token',
		)
		expect(oauthLink.searchParams.get('scopes')).toBe('rehearsal.read')
		expect(page.getByRole).toHaveBeenCalledWith('button', {
			name: 'Continue to rehearsal-mock',
		})
		expect(page.getByText).toHaveBeenCalledWith("You're connected.", {
			exact: true,
		})
		expect(fill).toHaveBeenCalledTimes(2)
		expect(click).toHaveBeenCalledTimes(3)
		expect(browser.close).toHaveBeenCalledTimes(2)
	} finally {
		launch.mockRestore()
	}
})

test('the rehearsal package passes the credential publish gate', async () => {
	const files = personalPackageFiles({
		username: 'fixture',
		echoUrl: 'https://echo.example.com',
	})
	const result = await buildCredentialPatternCheck(
		Object.fromEntries(files.map(({ path, content }) => [path, content])),
	)
	expect(result.ok, result.message).toBe(true)
})

test('classifyRehearsalSeed requires the carol auto-refill write for complete', () => {
	expect(classifyRehearsalSeed({ count: 0, carolAutoRefill: false })).toBe(
		'empty',
	)
	expect(
		classifyRehearsalSeed({ count: Number.NaN, carolAutoRefill: false }),
	).toBe('empty')
	expect(classifyRehearsalSeed({ count: -1, carolAutoRefill: false })).toBe(
		'empty',
	)
	expect(classifyRehearsalSeed({ count: 1, carolAutoRefill: false })).toBe(
		'partial',
	)
	expect(classifyRehearsalSeed({ count: 4, carolAutoRefill: false })).toBe(
		'partial',
	)
	expect(classifyRehearsalSeed({ count: 5, carolAutoRefill: false })).toBe(
		'partial',
	)
	expect(classifyRehearsalSeed({ count: 5, carolAutoRefill: false })).toBe(
		'partial',
	)
	expect(classifyRehearsalSeed({ count: 5, carolAutoRefill: true })).toBe(
		'complete',
	)
	expect(classifyRehearsalSeed({ count: 6, carolAutoRefill: true })).toBe(
		'complete',
	)
})

test('rehearsalSeedStatus counts every roster email and reads the carol auto-refill flag', async () => {
	const empty = fakeSeedStatusApi({ userCount: 0 })
	await expect(rehearsalSeedStatus(empty.client, worker)).resolves.toEqual({
		workerName: worker,
		state: 'empty',
		count: 0,
		expected: 5,
		carolAutoRefill: false,
		app: { role: 'app', name: `${worker}-db`, uuid: 'app-uuid' },
	})
	expect(empty.querySql).toHaveLength(1)
	for (const email of rehearsalSeedEmails) {
		expect(empty.querySql[0]).toContain(`'${email}'`)
	}
	expect(empty.querySql[0]).toContain("email = 'rh-carol@example.com'")

	const partial = fakeSeedStatusApi({ userCount: 3, carolAutoRefill: false })
	await expect(
		rehearsalSeedStatus(partial.client, worker),
	).resolves.toMatchObject({
		state: 'partial',
		count: 3,
		expected: 5,
		carolAutoRefill: false,
	})

	const usersOnly = fakeSeedStatusApi({
		userCount: 5,
		carolAutoRefill: false,
	})
	await expect(
		rehearsalSeedStatus(usersOnly.client, worker),
	).resolves.toMatchObject({
		state: 'partial',
		count: 5,
		carolAutoRefill: false,
	})

	const complete = fakeSeedStatusApi({
		userCount: 5,
		carolAutoRefill: true,
	})
	await expect(
		rehearsalSeedStatus(complete.client, worker),
	).resolves.toMatchObject({
		state: 'complete',
		count: 5,
		expected: 5,
		carolAutoRefill: true,
	})
})

test('assertNotSeeded allows an empty roster and refuses partial or complete', async () => {
	const empty = fakeSeedStatusApi({ userCount: 0 })
	await expect(assertNotSeeded(empty.client, worker)).resolves.toEqual({
		role: 'app',
		name: `${worker}-db`,
		uuid: 'app-uuid',
	})

	await expect(
		assertNotSeeded(fakeSeedStatusApi({ userCount: 3 }).client, worker),
	).rejects.toThrow('partial rehearsal roster (3/5)')
	await expect(
		assertNotSeeded(
			fakeSeedStatusApi({ userCount: 5, carolAutoRefill: false }).client,
			worker,
		),
	).rejects.toThrow('partial rehearsal roster (5/5)')
	await expect(
		assertNotSeeded(
			fakeSeedStatusApi({
				userCount: 5,
				carolAutoRefill: true,
			}).client,
			worker,
		),
	).rejects.toThrow('already has the full rehearsal roster (5/5)')
})
