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
		await page.evaluate(() => window.scrollTo(0, 0))
		if (name === 'connected-agents' && viewport === 'mobile')
			await page
				.getByTestId('connected-agent-group')
				.first()
				.evaluate((group) => {
					group.style.scrollMarginBlockStart = '9rem'
					group.scrollIntoView({ block: 'start', behavior: 'instant' })
				})
		await page.screenshot({
			path: `${directory}/${name}-${theme}-${viewport}.png`,
		})
		if (
			viewport === 'desktop' &&
			name !== 'connected-agents' &&
			name !== 'oauth-consent-all-expanded'
		)
			await expect(
				page.getByRole('button', { name: /^Approve/ }),
			).toBeInViewport({ ratio: 1 })
	}
}

async function registerPublicClient(
	request: APIRequestContext,
	name = 'E2E GitHub Authorize Client',
) {
	const response = await request.post('/oauth/register', {
		data: {
			redirect_uris: [callbackRedirectUri],
			client_name: name,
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
	const extras = Array.from({ length: 42 }, (_, index) => {
		const number = String(index + 1).padStart(2, '0')
		return {
			slug: `demo-${number}-${suffix}`,
			number,
			dedicated: index >= 40 ? 1 : 0,
			role: index % 2 ? 'member' : 'admin',
		}
	})
	executeE2eD1Command(`
INSERT INTO orgs (id, slug, display_name, created_at, updated_at)
VALUES ('${team}', '${team}', 'Automation Team', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
INSERT INTO orgs (id, slug, display_name, require_dedicated_connection, created_at, updated_at)
VALUES ${extras.map(({ slug, number, dedicated }) => `('${slug}', '${slug}', 'Demo workspace ${number}', ${dedicated}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`).join(', ')};
INSERT INTO org_memberships (org_id, user_id, role, created_at)
VALUES ('${team}', '${personId}', 'owner', CURRENT_TIMESTAMP),
${extras.map(({ slug, role }) => `('${slug}', '${personId}', '${role}', CURRENT_TIMESTAMP)`).join(', ')};
INSERT INTO profiles (id, org_id, acting_user_id, parent_profile_id, name, depth, created_by_user_id, created_at, updated_at)
VALUES
  ('${root}', '${personId}', '${personId}', NULL, 'Automation', 1, '${personId}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('${leaf}', '${personId}', '${personId}', '${root}', 'Release', 2, '${personId}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('oauth-team-profile-${suffix}', '${team}', '${personId}', NULL, 'Build', 1, '${personId}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
`)
	await login({ ...user, mode: 'login' })
	const clientId = await registerPublicClient(request, 'Demo Agent')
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
		const profiles = page.getByRole('treeitem')
		await expect(
			page.getByRole('tab', { name: 'All workspaces' }),
		).toHaveAttribute('aria-selected', 'true')
		await expect(profiles).toHaveCount(0)
		const disclosure = page.getByText('42 workspaces included · 2 excluded', {
			exact: true,
		})
		await expect(disclosure).toBeVisible()
		await captureWorkspaceConsent(
			page,
			name === 'device' ? 'device-approval' : 'oauth-consent-all',
		)
		if (name === 'consent') {
			await disclosure.click()
			await expect(
				page
					.getByRole('tabpanel', { name: 'All workspaces' })
					.getByText('Demo workspace 42', { exact: true }),
			).toBeVisible()
			await captureWorkspaceConsent(page, 'oauth-consent-all-expanded')
			await disclosure.click()
			await page.getByRole('tab', { name: 'Specific workspaces' }).click()
			await expect(page.getByRole('button', { name: 'Deny' })).toBeEnabled()
			await expect(
				page.getByRole('button', { name: /^Approve/ }),
			).toBeDisabled()
			const workspaceFilter = page.getByRole('searchbox', {
				name: 'Filter workspaces',
			})
			await workspaceFilter.fill('Demo workspace')
			for (const number of ['01', '02'])
				await page
					.getByRole('checkbox', {
						name: new RegExp(`Demo workspace ${number}`),
					})
					.check()
			const consentUrl = page.url()
			await workspaceFilter.press('Enter')
			await expect(page).toHaveURL(consentUrl)
			await workspaceFilter.clear()
			await workspaceFilter.blur()
			await expect(
				page.getByText('2 of 42 selected', { exact: true }),
			).toBeVisible()
			await captureWorkspaceConsent(page, 'oauth-specific-workspaces')
		}
		await page.getByRole('tab', { name: 'Agent profile' }).click()
		await expect(page.getByRole('button', { name: 'Deny' })).toBeEnabled()
		await expect(page.getByRole('button', { name: /^Approve/ })).toBeDisabled()
		await expect(profiles).toHaveCount(3)
		const filter = page.getByRole('searchbox', {
			name: 'Find an agent profile',
		})
		const parent = page.getByRole('treeitem', { name: /^Automation/ })
		const child = page.getByRole('treeitem', { name: /^Release/ })
		await expect(parent).toHaveAttribute('aria-expanded', 'true')
		await expect(
			parent.getByRole('treeitem', { name: /^Release/ }),
		).toHaveCount(1)
		await parent.focus()
		await page.keyboard.press('ArrowLeft')
		await expect(parent).toHaveAttribute('aria-expanded', 'false')
		await expect(child).toHaveCount(0)
		await filter.fill('release')
		await expect(profiles).toHaveCount(2)
		await expect(parent).toHaveAttribute('aria-expanded', 'true')
		await expect(child).toBeVisible()
		await filter.clear()
		await expect(child).toHaveCount(0)
		await filter.fill(team)
		await expect(profiles).toHaveCount(1)
		await expect(page.getByRole('treeitem', { name: /^Build/ })).toBeVisible()
		await filter.clear()
		await parent.focus()
		await page.keyboard.press('ArrowRight')
		await page.keyboard.press('ArrowRight')
		await expect(child).toBeFocused()
		await page.keyboard.press('Space')
		await expect(child).toHaveAttribute('aria-selected', 'true')
		await expect(page.locator('input[name="profile_id"]')).toHaveValue(leaf)
		const approvalUrl = page.url()
		await filter.press('Enter')
		await expect(page).toHaveURL(approvalUrl)
		await expect(page.locator('input[name="org"]')).toHaveValue(user.username)
		if (name === 'consent')
			await captureWorkspaceConsent(page, 'oauth-consent-profile')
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
	await page.goto(`${authorizePath}&org=${team}`)
	await waitForClientHydration(page)
	await expect(page.getByRole('tab', { name: 'Full access' })).toHaveAttribute(
		'aria-selected',
		'true',
	)
	await expect(page.getByText('Locked by the connection link')).toBeVisible()
	await captureWorkspaceConsent(page, 'oauth-consent-pinned')
	for (const [mode, label] of [
		['all', 'Demo All'],
		['selected', 'Demo Selected'],
	] as const) {
		const form = new URLSearchParams({
			decision: 'approve',
			workspace_access: mode,
		})
		if (mode === 'selected') {
			form.append('workspace_org', user.username)
			form.append('workspace_org', team)
		}
		const approval = await page.request.post(
			buildAuthorizePath({
				clientId: await registerPublicClient(request, label),
				verifier: createCodeVerifier(),
				state: `${suffix}-${mode}`,
			}),
			{
				data: form.toString(),
				headers: {
					Accept: 'application/json',
					Origin: baseURL!,
					'Content-Type': 'application/x-www-form-urlencoded',
				},
			},
		)
		expect(approval.ok()).toBe(true)
		expect(
			new URL((await approval.json()).redirectTo).searchParams.has('code'),
		).toBe(true)
	}
	await page.goto('/account/agents')
	await waitForClientHydration(page)
	for (const [label, scope, profile] of [
		['Demo Agent', `@${user.username} only`, 'Profile: Release'],
		['Demo All', 'All workspaces', null],
		['Demo Selected', 'Selected workspaces (2)', null],
	] as const) {
		const group = page.getByTestId('connected-agent-group').filter({
			has: page.getByText(label, { exact: true }),
		})
		const host = group.getByRole('link', { name: new RegExp(label) })
		await host.click()
		await expect(
			page.getByRole('heading', { name: label, exact: true }),
		).toBeVisible()
		await expect(group).toHaveCount(0)
		const connection = page.getByTestId('connected-agent-connection')
		await expect(connection.getByText(scope, { exact: true })).toBeVisible()
		await expect(connection.getByText(/^Profile:/)).toHaveText(
			profile ? [profile] : [],
		)
		await expect(
			connection.getByText(
				/^(All workspaces|Selected workspaces \(\d+\)|@.+ only)$/,
			),
		).toHaveCount(1)
		const revokeScope = profile ? '' : ' from all workspaces'
		const revoke = connection.getByRole('button', {
			name: `Revoke ${label}${revokeScope}`,
		})
		await expect(revoke.locator('[data-active]')).toHaveText(
			`Revoke${revokeScope}`,
		)
		await revoke.click()
		const confirm = connection.getByRole('button', {
			name: `Confirm revoke ${label}${revokeScope}`,
		})
		await expect(confirm.locator('[data-active]')).toHaveText(
			`Confirm revoke${revokeScope}`,
		)
		await confirm.blur()
		await page.getByRole('link', { name: 'Back to agents' }).click()
		await expect(host).toBeFocused()
	}
	await captureWorkspaceConsent(page, 'connected-agents')

	// Revoking the last connection for a host returns to the other hosts.
	const selected = page.getByTestId('connected-agent-group').filter({
		hasText: 'Demo Selected',
	})
	await selected.getByRole('link', { name: /Demo Selected/ }).click()
	const connection = page.getByTestId('connected-agent-connection')
	await connection.getByRole('button', { name: /^Revoke/ }).click()
	await connection.getByRole('button', { name: /^Confirm revoke/ }).click()
	await expect(page.getByTestId('connected-agent-group').first()).toBeVisible()
	await expect(selected).toHaveCount(0)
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
