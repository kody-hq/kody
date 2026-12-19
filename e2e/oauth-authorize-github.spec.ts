import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import type { APIRequestContext, Page } from '@playwright/test'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'
import { completeUsernameChoice } from './complete-username-choice.ts'
import {
	clearAuthRateLimitsInE2eDatabase,
	executeE2eD1Command,
} from './d1-utils.ts'
import {
	buildDeleteUserAndPersonalOrgSql,
	seedStableUserIdFromEmail,
} from '../tools/seed-sql.ts'

const mockGithubEmail = 'mock-github-user@example.com'
const callbackRedirectUri = 'https://example.com/oauth/callback'

function createS256CodeChallenge(verifier: string) {
	return createHash('sha256').update(verifier).digest('base64url')
}

function createCodeVerifier() {
	return randomBytes(32).toString('base64url')
}

async function resetMockGithubUser() {
	executeE2eD1Command(
		`DELETE FROM oauth_connections WHERE provider_id = 'mock-github-user-1';
${buildDeleteUserAndPersonalOrgSql({
	emails: [mockGithubEmail],
	orphanPersonalOrgSlugs: ['mock-octo'],
})}`,
	)
	clearAuthRateLimitsInE2eDatabase()
}

async function captureWorkspaceConsent(page: Page, name: string) {
	const directory = process.env.KODY_PROFILE_SCREENSHOTS
	if (!directory || !existsSync(directory)) return
	for (const [theme, viewport] of [
		['light', 'desktop'],
		['dark', 'desktop'],
		['light', 'mobile'],
		['dark', 'mobile'],
	] as const) {
		await page.emulateMedia({ colorScheme: theme })
		await page.setViewportSize(
			viewport === 'mobile'
				? { width: 390, height: 844 }
				: { width: 1280, height: 800 },
		)
		await page.screenshot({
			path: `${directory}/${name}-${theme}-${viewport}.png`,
			fullPage: true,
		})
	}
}

async function registerPublicClient(request: APIRequestContext) {
	const response = await request.post('/oauth/register', {
		data: {
			redirect_uris: [callbackRedirectUri],
			client_name: 'E2E GitHub Authorize Client',
			token_endpoint_auth_method: 'none',
			grant_types: ['authorization_code', 'refresh_token'],
			response_types: ['code'],
		},
	})
	expect(response.ok()).toBeTruthy()
	const payload = (await response.json()) as { client_id: string }
	expect(payload.client_id).toBeTruthy()
	return payload.client_id
}

function buildAuthorizePath(input: {
	clientId: string
	verifier: string
	state: string
	prompt?: string
}) {
	const params = new URLSearchParams({
		response_type: 'code',
		client_id: input.clientId,
		redirect_uri: callbackRedirectUri,
		scope: 'profile email',
		code_challenge: createS256CodeChallenge(input.verifier),
		code_challenge_method: 'S256',
		state: input.state,
	})
	if (input.prompt) params.set('prompt', input.prompt)
	return `/oauth/authorize?${params.toString()}`
}

test('OAuth consent and device approval can search for profiles across workspaces', async ({
	page,
	request,
	seedE2eUser,
	login,
	baseURL,
}) => {
	const suffix = randomBytes(5).toString('hex')
	const user = await seedE2eUser({
		email: `oauth-picker-${suffix}@example.com`,
		username: `oauth-picker-${suffix}`,
		password: 'oauth-picker-test-password',
	})
	const personId = seedStableUserIdFromEmail(user.email)
	const team = `oauth-team-${suffix}`
	const root = `oauth-root-${suffix}`
	const leaf = `oauth-leaf-${suffix}`
	executeE2eD1Command(`
INSERT INTO orgs (id, slug, display_name, created_at, updated_at)
VALUES ('${team}', '${team}', 'Automation Team', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
INSERT INTO org_memberships (org_id, user_id, role, created_at)
VALUES ('${team}', '${personId}', 'owner', CURRENT_TIMESTAMP);
INSERT INTO profiles (id, org_id, acting_user_id, parent_profile_id, name, depth, created_by_user_id, created_at, updated_at)
VALUES
  ('${root}', '${personId}', '${personId}', NULL, 'Automation', 1, '${personId}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('${leaf}', '${personId}', '${personId}', '${root}', 'Release', 2, '${personId}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
`)
	await login({ ...user, mode: 'login' })
	const clientId = await registerPublicClient(request)
	const authorizePath = buildAuthorizePath({
		clientId,
		verifier: createCodeVerifier(),
		state: suffix,
	})
	const device = await request.post('/oauth/device_authorization', {
		form: {
			client_id: `${baseURL}/oauth/cli-client-metadata.json`,
			scope: 'profile email',
		},
	})
	expect(device.ok()).toBe(true)
	const { user_code: userCode } = (await device.json()) as { user_code: string }
	for (const [name, path] of [
		['consent', authorizePath],
		['device', `/device?user_code=${encodeURIComponent(userCode)}`],
	] as const) {
		await page.goto(path)
		await waitForClientHydration(page)
		const profile = page.getByRole('combobox', { name: 'Connect as' })
		await expect(
			page.getByRole('tab', { name: 'All workspaces' }),
		).toHaveAttribute('aria-selected', 'true')
		if (name === 'device') {
			await expect(profile).toHaveCount(0)
		} else {
			await page.getByRole('tab', { name: 'Specific workspaces' }).click()
			await page
				.getByRole('searchbox', { name: 'Filter workspaces' })
				.fill(team)
			await page.getByRole('checkbox', { name: new RegExp(team) }).check()
			await expect(
				page.getByText('1 / 25 selected', { exact: true }),
			).toBeVisible()
			await captureWorkspaceConsent(page, 'oauth-specific-workspaces')
		}
		await page.getByRole('tab', { name: 'Agent profile' }).click()
		await expect(profile).toHaveValue('')
		await expect(profile.locator('option')).toHaveText([
			'Choose an agent profile',
			`Automation @${user.username} (0 grants, no expiry)`,
			`Release @${user.username} (0 grants, no expiry)`,
		])
		const filter = page.getByRole('searchbox', {
			name: 'Find an agent profile',
		})
		await filter.fill(team)
		await expect(profile.locator('option')).toHaveCount(1)
		await filter.fill(user.username)
		await profile.selectOption(leaf)
		await expect(page.locator('input[name="org"]')).toHaveValue(user.username)
		await captureWorkspaceConsent(
			page,
			name === 'device' ? 'device-approval' : 'oauth-consent',
		)
	}
	const approved = await page.request.post(authorizePath, {
		form: {
			decision: 'approve',
			workspace_access: 'single',
			org: user.username,
			profile_id: leaf,
		},
		headers: { Accept: 'application/json', Origin: baseURL! },
	})
	expect(approved.ok()).toBe(true)
	await page.goto('/account/agents')
	await page
		.locator('summary')
		.filter({ hasText: 'E2E GitHub Authorize Client' })
		.click()
	await expect(
		page
			.getByTestId('connected-agent-connection')
			.getByText('Profile: Release'),
	).toBeVisible()
	await captureWorkspaceConsent(page, 'connected-agents')
})

test('GitHub sign-in from authorize returns with OAuth params intact', async ({
	page,
	request,
}) => {
	await resetMockGithubUser()
	await page.context().clearCookies()

	const clientId = await registerPublicClient(request)
	const verifier = createCodeVerifier()
	const state = `from-authorize-${createCodeVerifier()}`
	const authorizePath = buildAuthorizePath({
		clientId,
		verifier,
		state,
		prompt: 'login',
	})

	await page.goto(authorizePath)
	await waitForClientHydration(page)
	await page.waitForLoadState('networkidle')
	// Signed out, authorize offers Log in, Sign up, and Try it out.
	await expect(page.getByTestId('oauth-authorize-try-it-out')).toBeVisible()
	await page.getByTestId('oauth-authorize-login').click()
	await expect(page).toHaveURL(/\/login\?redirectTo=/)
	await waitForClientHydration(page)
	await expect(page.locator('input[name="password"]')).toBeVisible()
	const githubButton = page.getByRole('button', {
		name: 'Continue with GitHub',
	})
	await expect(githubButton).toBeVisible()

	await githubButton.click()

	// New GitHub account parks on username choice, then resumes authorize
	// (explicit redirectTo wins); prompt=login is stripped after create.
	await expect(page).toHaveURL(/\/signup\/choose-username/)
	await expect(
		page.getByRole('link', { name: 'Start over', exact: true }),
	).toHaveAttribute(
		'href',
		`/signup?${new URLSearchParams({ redirectTo: authorizePath })}`,
	)
	await completeUsernameChoice(page, 'mock-octo')
	await expect(page).toHaveURL(/\/oauth\/authorize\?/)
	await expect(page).not.toHaveURL(/prompt=login/)
	await expect(page).toHaveURL(new RegExp(`client_id=${clientId}`))
	await expect(page).toHaveURL(new RegExp(`state=${state}`))
	await expect(page).toHaveURL(
		new RegExp(`redirect_uri=${encodeURIComponent(callbackRedirectUri)}`),
	)
	await expect(page).toHaveURL(/code_challenge=/)
	await expect(page).toHaveURL(/code_challenge_method=S256/)

	await waitForClientHydration(page)
	await expect(page.getByText(/Signed in as/i)).toBeVisible()
	await expect(page.locator('input[name="password"]')).toHaveCount(0)

	await page.getByTestId('oauth-authorize-approve').click()
	await expect(page).toHaveURL(
		new RegExp(
			`^${callbackRedirectUri.replace(/\./g, '\\.')}\\?.*code=.*state=${state}`,
		),
	)
})

for (const change of ['expired', 'switched'] as const) {
	test(`consent reloads before approving when the session ${change}`, async ({
		page,
		request,
		seedE2eUser,
		login,
	}) => {
		const suffix = randomBytes(6).toString('hex')
		const user = await seedE2eUser({
			email: `consent-${suffix}@example.com`,
			username: `consent-${suffix}`,
			password: 'consent-session-password',
		})
		await login({ email: user.email, password: user.password, mode: 'login' })
		const authorizePath = buildAuthorizePath({
			clientId: await registerPublicClient(request),
			verifier: createCodeVerifier(),
			state: `identity-${suffix}`,
		})
		await page.goto(authorizePath)
		await waitForClientHydration(page)
		await expect(page.getByTestId('oauth-authorize-approve')).toBeVisible()

		let nextUsername: string | undefined
		if (change === 'expired') {
			await page.context().clearCookies()
		} else {
			const other = await seedE2eUser({
				email: `consent-other-${suffix}@example.com`,
				username: `consent-other-${suffix}`,
				password: 'consent-other-password',
			})
			nextUsername = other.username
			await login({
				email: other.email,
				password: other.password,
				mode: 'login',
			})
		}
		const callbackRequests: Array<string> = []
		page.on('request', (outgoing) => {
			if (outgoing.url().startsWith(callbackRedirectUri)) {
				callbackRequests.push(outgoing.url())
			}
		})
		const reloaded = page.waitForRequest(
			(outgoing) =>
				outgoing.isNavigationRequest() &&
				new URL(outgoing.url()).pathname === '/oauth/authorize',
		)
		await page.getByTestId('oauth-authorize-approve').click()
		await reloaded
		await expect(page).toHaveURL(
			(url) => `${url.pathname}${url.search}` === authorizePath,
		)
		await waitForClientHydration(page)
		if (nextUsername) {
			await expect(
				page.getByText(`Signed in as ${nextUsername}`, { exact: true }),
			).toBeVisible()
		} else {
			await expect(page.getByTestId('oauth-authorize-try-it-out')).toBeVisible()
		}
		expect(callbackRequests).toEqual([])
	})
}
