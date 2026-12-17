import { readE2eCloudflareMockState } from '../tools/e2e-cloudflare-mock-state.ts'
import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import {
	expect,
	test,
	type Page,
	waitForClientHydration,
} from './playwright-utils.ts'
import { observeRehearsalOauthAuthorizations } from './rehearsal-oauth.ts'

function sqlString(value: string) {
	return `'${value.replaceAll("'", "''")}'`
}

const screenshotDir = process.env.KODY_E2E_SCREENSHOT_DIR

// Both the owner and member go through the provider mock, callback and
// token exchange. Under load the round trip can exceed the usual 5s.
async function expectConnected(page: Page) {
	await expect(
		page.getByText("You're connected.", { exact: true }),
	).toBeVisible({ timeout: 20_000 })
}

async function captureBothThemes(page: Page, name: string) {
	if (!screenshotDir) return
	for (const colorScheme of ['light', 'dark'] as const) {
		await page.emulateMedia({ colorScheme })
		await page.screenshot({
			path: `${screenshotDir}/${name}-${colorScheme}.png`,
			fullPage: true,
		})
	}
	await page.emulateMedia({ colorScheme: null })
}

test('a member connects their own account through the org app, and an owner revokes it', async ({
	page,
	browser,
	baseURL,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 150_000 : 120_000)
	const runId = Date.now()
	const id = String(runId).slice(-8)
	const orgSlug = `pinned-team-${runId}`
	const owner = await seedE2eUser({
		email: `pinned-owner-${runId}@example.com`,
		username: `pinned-owner-${runId}`,
		password: 'pinned-owner-password',
	})
	const member = await seedE2eUser({
		email: `pinned-member-${runId}@example.com`,
		username: `pinned-member-${runId}`,
		password: 'pinned-member-password',
	})
	const teamId = `org-pinned-${runId}`
	executeE2eD1Command(`
INSERT INTO orgs (id, slug, display_name, created_at, updated_at)
VALUES (${sqlString(teamId)}, ${sqlString(orgSlug)}, 'Pinned Team', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES
	(${sqlString(teamId)}, ${sqlString(seedStableUserIdFromEmail(owner.email))}, 'owner', CURRENT_TIMESTAMP),
	(${sqlString(teamId)}, ${sqlString(seedStableUserIdFromEmail(member.email))}, 'member', CURRENT_TIMESTAMP);
`)
	const mock = readE2eCloudflareMockState()
	const provider = `rehearsal-${id}`
	const authorizeUrl = `${mock.origin}/__mocks/rehearsal/oauth/authorize`
	const authorizations = observeRehearsalOauthAuthorizations(page, authorizeUrl)

	// The owner registers the org's OAuth app (client secret stays host-side).
	await login({ email: owner.email, password: owner.password, mode: 'login' })
	const configuration = new URLSearchParams({
		provider,
		authorizeUrl,
		tokenUrl: `${mock.origin}/__mocks/rehearsal/oauth/token`,
		flow: 'confidential',
		allowedHosts: new URL(mock.origin).hostname,
		org: orgSlug,
	})
	await page.goto(`/connect/oauth?${configuration}`)
	await waitForClientHydration(page)
	await page.locator('input[name="oauthClientId"]').fill('rehearsal-client')
	await page.locator('input[name="oauthClientSecret"]').fill('rehearsal-secret')
	await page.getByRole('button', { name: 'Save and continue' }).click()
	await page.getByRole('button', { name: `Continue to ${provider}` }).click()
	await expectConnected(page)

	const memberContext = await browser.newContext({ baseURL })
	try {
		const signedIn = await memberContext.request.post('/auth', {
			data: { email: member.email, password: member.password, mode: 'login' },
		})
		expect(signedIn.ok(), await signedIn.text()).toBe(true)
		const memberPage = await memberContext.newPage()
		const memberAuthorizations = observeRehearsalOauthAuthorizations(
			memberPage,
			authorizeUrl,
		)
		// The member finds "connect your own account" on the chooser.
		await memberPage.goto(`/connect/oauth?org=${orgSlug}`)
		await waitForClientHydration(memberPage)
		const option = memberPage
			.getByRole('link')
			.filter({ hasText: "Connect your own account through this org's app" })
		await expect(option).toHaveCount(1)
		await captureBothThemes(memberPage, '1-chooser')
		const optionHref = new URL(
			(await option.getAttribute('href'))!,
			'https://kody.local',
		)
		expect(optionHref.searchParams.get('mode')).toBe('personal')
		expect(optionHref.searchParams.get('org')).toBe(orgSlug)
		const appSlug = optionHref.searchParams.get('app')!
		expect(appSlug).toBeTruthy()
		const detail = `/@${orgSlug}/-/integrations/apps/${appSlug}`
		const memberSection = memberPage.getByTestId('org-app-member-connections')
		// The documented short form omits `provider`.
		await memberPage.goto(
			`/connect/oauth?${new URLSearchParams({ org: orgSlug, app: appSlug, mode: 'personal' })}`,
		)
		await waitForClientHydration(memberPage)
		await expect(
			memberPage
				.getByRole('note')
				.filter({ hasText: 'Connect your own account' }),
		).toBeVisible()
		await expect(
			memberPage.locator('input[name="oauthClientSecret"]'),
		).toHaveCount(0)
		await captureBothThemes(memberPage, '2-personal-connect')
		await memberPage
			.getByRole('button', { name: `Continue to ${provider}` })
			.click()
		await expectConnected(memberPage)
		// The member's authorization used the org app's client id.
		expect(
			[...authorizations, ...memberAuthorizations].map((url) =>
				url.searchParams.get('client_id'),
			),
		).toEqual(['rehearsal-client', 'rehearsal-client'])

		await memberPage.goto(detail)
		await waitForClientHydration(memberPage)
		await expect(memberSection.getByText('You', { exact: true })).toBeVisible()
		await expect(
			memberSection.getByRole('link', { name: 'Connect your own account' }),
		).toHaveCount(0)
		// A member without manage access never sees other members' list.
		await expect(
			memberSection.getByRole('list', { name: "Members' own connections" }),
		).toHaveCount(0)
		await captureBothThemes(memberPage, '3-member-app-detail')

		// The owner sees metadata only and revokes it.
		await page.goto(detail)
		await waitForClientHydration(page)
		const ownerSection = page.getByTestId('org-app-member-connections')
		const list = ownerSection.getByRole('list', {
			name: "Members' own connections",
		})
		await expect(list).toContainText(`@${member.username}`)
		await expect(list).not.toContainText('rehearsal-secret')
		await captureBothThemes(page, '4-owner-member-connections')
		const revoke = list.getByTestId('revoke-member-connection')
		await revoke.click()
		await expect(revoke).toHaveText('Confirm revoke')
		await revoke.click()
		await expect(
			ownerSection.getByText(
				'No other member has connected their own account yet.',
				{
					exact: true,
				},
			),
		).toBeVisible()

		// Reload the member's existing signed-in page after the owner revokes access.
		await memberPage.reload()
		await waitForClientHydration(memberPage)
		await expect(
			memberSection.getByRole('link', { name: 'Connect your own account' }),
		).toBeVisible()
	} finally {
		await memberContext.close()
	}
})
