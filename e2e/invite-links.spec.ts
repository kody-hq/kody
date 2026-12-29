import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import {
	createRequestGate,
	expect,
	test,
	waitForClientHydration,
} from './playwright-utils.ts'

function isServerFunction(url: string, name: string) {
	const path = new URL(url).pathname
	return (
		path.startsWith('/_serverFn/') &&
		Buffer.from(path.slice('/_serverFn/'.length), 'base64url')
			.toString()
			.includes(name)
	)
}

function sqlString(value: string) {
	return `'${value.replaceAll("'", "''")}'`
}

function seedTeamOrg(input: {
	runId: number
	ownerId: string
	packageName: string
}) {
	const { runId, ownerId, packageName } = input
	const orgId = `org-links-${runId}`
	const orgSlug = `links-org-${runId}`
	const teamId = `team-links-${runId}`
	const now = new Date().toISOString()
	executeE2eD1Command(`
INSERT INTO orgs (id, slug, display_name, created_by_user_id, created_at, updated_at)
VALUES (${sqlString(orgId)}, ${sqlString(orgSlug)}, 'Links Org', ${sqlString(ownerId)}, ${sqlString(now)}, ${sqlString(now)});
INSERT INTO org_memberships (org_id, user_id, role, created_at)
VALUES (${sqlString(orgId)}, ${sqlString(ownerId)}, 'owner', ${sqlString(now)});
INSERT INTO teams (id, org_id, slug, name, created_at, updated_at)
VALUES (${sqlString(teamId)}, ${sqlString(orgId)}, 'writers', 'Writers', ${sqlString(now)}, ${sqlString(now)});
INSERT INTO saved_packages (
	id, user_id, name, kody_id, description, tags_json, search_text,
	source_id, has_app, hidden, is_private
) VALUES (
	${sqlString(`pkg-links-${runId}`)}, ${sqlString(orgId)}, ${sqlString(packageName)},
	${sqlString(packageName)}, 'E2E invite links package', '[]', ${sqlString(packageName)},
	${sqlString(`src-links-${runId}`)}, 0, 0, 1
);
`)
	return { orgSlug }
}

test('Teams loads member choices, invite links, and access options when needed', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const runId = Date.now()
	const owner = await seedE2eUser({
		email: `team-picker-${runId}@example.com`,
		username: `team-picker-${runId}`,
	})
	const { orgSlug } = seedTeamOrg({
		runId,
		ownerId: seedStableUserIdFromEmail(owner.email),
		packageName: `team-picker-package-${runId}`,
	})
	await login({ ...owner, mode: 'login' })
	const reads: Array<string> = []
	const inviteReads: Array<string> = []
	page.on('request', (request) => {
		if (isServerFunction(request.url(), 'loadOrgTeamMemberOptions'))
			reads.push(request.url())
		if (isServerFunction(request.url(), 'loadOrgTeamInviteLinks'))
			inviteReads.push(request.url())
	})
	await page.setViewportSize({ width: 1280, height: 250 })
	await page.goto(`/@${orgSlug}/-/teams`)
	await waitForClientHydration(page)
	const picker = page.getByRole('combobox', { name: 'Add member to Writers' })
	await expect(picker).toBeVisible()
	expect(reads).toHaveLength(0)
	expect(inviteReads).toHaveLength(0)
	const [response] = await Promise.all([
		page.waitForResponse((response) =>
			isServerFunction(response.url(), 'loadOrgTeamMemberOptions'),
		),
		picker.click(),
	])
	expect(response.ok()).toBe(true)
	await expect(
		page.getByRole('option', { name: `@${owner.username}` }),
	).toBeVisible()
	expect(reads).toHaveLength(1)
	await page.keyboard.press('Escape')
	const copy = page.getByTestId('org-team-invite-link-create')
	await copy.scrollIntoViewIfNeeded()
	await expect.poll(() => inviteReads.length).toBe(1)
	await copy.click()
	await expect(page.getByTestId('org-team-invite-link-url')).toBeVisible()
	const created = page.getByTestId('org-team-invite-link')
	await created.getByRole('button', { name: 'Revoke' }).click()
	await expect(created).toHaveCount(0)

	let orgWideAccessReads = 0
	page.on('request', (request) => {
		if (isServerFunction(request.url(), 'loadOrgWideAccess'))
			orgWideAccessReads++
	})
	await page.goto(`/@${orgSlug}/-/grants`)
	await waitForClientHydration(page)
	await expect(
		page.getByRole('heading', { name: 'Grants', exact: true }),
	).toBeVisible()
	expect(orgWideAccessReads).toBe(0)
	await page.getByTestId('org-wide-access-section').scrollIntoViewIfNeeded()
	await expect(page.getByTestId('org-wide-read-form')).toBeVisible()
	expect(orgWideAccessReads).toBe(1)

	let accessOptionReads = 0
	page.on('request', (request) => {
		if (isServerFunction(request.url(), 'loadOrgSubjectAccessOptions'))
			accessOptionReads++
	})
	await page.goto(`/@${orgSlug}/-/grants/team/team-links-${runId}`)
	await waitForClientHydration(page)
	await expect(
		page.getByRole('heading', { name: 'Access for Writers' }),
	).toBeVisible()
	expect(accessOptionReads).toBe(0)
	await page.getByTestId('access-options-section').scrollIntoViewIfNeeded()
	await expect(page.getByTestId('access-add-form')).toBeVisible()
	expect(accessOptionReads).toBe(1)
})

test('package invite link: create on Collaborators, accept from Invites', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 90_000)
	const runId = Date.now()
	const owner = await seedE2eUser({
		email: `links-owner-${runId}@example.com`,
		username: `links-owner-${runId}`,
		password: 'links-owner-password',
	})
	const recipient = await seedE2eUser({
		email: `links-guest-${runId}@example.com`,
		username: `links-guest-${runId}`,
		password: 'links-guest-password',
	})
	const packageName = `links-pkg-${runId}`
	const { orgSlug } = seedTeamOrg({
		runId,
		ownerId: seedStableUserIdFromEmail(owner.email),
		packageName,
	})

	await login({ email: owner.email, password: owner.password, mode: 'login' })
	await page.goto(`/@${orgSlug}/${packageName}/collaborators`)
	await waitForClientHydration(page)
	// Grant access and Profiles can expand above the invite form while it
	// scrolls into view. Keep the section in view until it actually loads.
	const links = page.locator('[data-page-section="Invite links"]')
	const form = page.getByTestId('package-invite-link-form')
	await expect
		.poll(async () => {
			await links.scrollIntoViewIfNeeded()
			return form.isVisible()
		})
		.toBe(true)
	await form
		.getByRole('combobox', { name: 'Access for the invite link' })
		.selectOption('contribute')
	await page.getByTestId('package-invite-link-create').click()
	const linkUrl = (
		await page
			.getByTestId('package-invite-link-url')
			.locator('code')
			.innerText()
	).trim()
	expect(linkUrl).toMatch(/\/join\/[0-9a-f]{64}$/)
	await expect(page.getByTestId('package-invite-link')).toHaveCount(1)

	await page.context().clearCookies()
	await page.goto(new URL(linkUrl).pathname)
	await expect(page.getByTestId('org-invite-join')).toHaveAttribute(
		'data-invite-kind',
		'resource',
	)
	await expect(
		page.getByRole('link', { name: 'Create an account' }),
	).toHaveAttribute('href', /redirectTo=%2Fjoin%2F/)

	await login({
		email: recipient.email,
		password: recipient.password,
		mode: 'login',
	})
	await page.goto(new URL(linkUrl).pathname)
	await waitForClientHydration(page)
	await expect(page.getByTestId('org-invite-join-confirm')).toBeVisible()
	await expect(page.getByTestId('org-invite-join-details')).not.toHaveAttribute(
		'open',
	)

	await page.goto(`/@${recipient.username}/-/waiting`)
	await waitForClientHydration(page)
	await expect(page.getByTestId('waiting-invite')).toContainText(
		`Contribute access to ${packageName}`,
	)

	await page.goto('/account/organizations#invites')
	await waitForClientHydration(page)
	const row = page.getByTestId('pending-invite')
	await expect(row).toHaveCount(1)
	await expect(row).toContainText(packageName)
	await Promise.all([
		page.waitForURL(new RegExp(`/@${orgSlug}/${packageName}$`)),
		row.getByTestId('pending-invite-accept').click(),
	])

	await page.goto(new URL(linkUrl).pathname)
	await expect(page.getByTestId('org-invite-join-confirm')).toHaveCount(0)
})

test('addressed invite: listed and revocable on Members, accepted from Waiting', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 90_000)
	const runId = Date.now()
	const owner = await seedE2eUser({
		email: `addressed-owner-${runId}@example.com`,
		username: `addressed-owner-${runId}`,
		password: 'addressed-owner-password',
	})
	const recipient = await seedE2eUser({
		email: `addressed-guest-${runId}@example.com`,
		username: `addressed-guest-${runId}`,
		password: 'addressed-guest-password',
	})
	const { orgSlug } = seedTeamOrg({
		runId,
		ownerId: seedStableUserIdFromEmail(owner.email),
		packageName: `addressed-pkg-${runId}`,
	})

	await login({ email: owner.email, password: owner.password, mode: 'login' })
	let teamReads = 0
	let linkReads = 0
	let pendingInviteReads = 0
	page.on('request', (request) => {
		if (isServerFunction(request.url(), 'loadOrgInviteTeamOptions')) teamReads++
		if (isServerFunction(request.url(), 'loadOrgMemberInviteLinks')) linkReads++
		if (isServerFunction(request.url(), 'loadOrgPendingMemberInvites'))
			pendingInviteReads++
	})
	await page.setViewportSize({ width: 1280, height: 250 })
	await page.goto(`/@${orgSlug}/-/members`)
	await waitForClientHydration(page)
	expect(linkReads).toBe(0)
	expect(pendingInviteReads).toBe(0)

	await expect(
		page.getByRole('tab', { name: 'Email or username' }),
	).toHaveAttribute('aria-selected', 'true')
	await expect.poll(() => teamReads).toBe(1)
	await page.getByRole('tab', { name: 'Invite link' }).click()
	// Create an org member invite link:
	// opening focuses Role, Cancel returns focus to Create invite link, and an
	// email invite does not clear the one-time URL until the link is revoked.
	const openCreateButton = page.getByTestId('org-invite-link-open-create')
	await openCreateButton.scrollIntoViewIfNeeded()
	await expect.poll(() => linkReads).toBe(1)
	await openCreateButton.click()
	const linkForm = page.getByTestId('org-invite-link-form')
	await expect(linkForm.getByLabel('Invite link role')).toBeFocused()
	await linkForm.getByRole('button', { name: 'Cancel' }).click()
	await expect(openCreateButton).toBeFocused()

	await openCreateButton.click()
	await expect(linkForm.getByLabel('Invite link role')).toBeFocused()
	await linkForm.getByLabel('Label (optional)').fill('Onboarding link')
	expect(teamReads).toBe(1)
	await linkForm.getByText('Teams, domains, and use limit').click()
	await linkForm.getByRole('checkbox', { name: 'Writers' }).check()
	expect(teamReads).toBe(1)
	await linkForm.getByLabel('Allowed email domains').fill('acme.com')
	await linkForm.getByTestId('org-invite-link-copy').click()
	await expect(page.getByTestId('invite-link-url')).toBeVisible()
	const createdRow = page
		.getByTestId('org-invite-link')
		.filter({ hasText: 'Onboarding link' })
	await expect(createdRow).toContainText('Domains acme.com')
	await expect(createdRow).toContainText('Writers')

	await page.getByRole('tab', { name: 'Email or username' }).click()
	const form = page.getByTestId('org-invite-form')
	const people = page.getByRole('region', { name: 'Organization members' })
	const peopleY = () =>
		people.evaluate((el) => el.getBoundingClientRect().top + window.scrollY)
	const beforeInvite = await peopleY()
	await form.getByRole('checkbox', { name: 'Writers' }).check()
	let acceptUrl = ''
	for (const invitee of [recipient.email, `nobody-${runId}@example.com`]) {
		await form.getByLabel('Email or username').fill(invitee)
		await form.getByRole('button', { name: 'Send invite' }).click()
		await expect(
			page.getByText('The invite is on their Waiting page', { exact: false }),
		).toBeVisible()
		if (!acceptUrl) {
			await page.getByText('View accept link and agent prompt').click()
			acceptUrl = (
				await page.getByTestId('org-invite-accept-url').innerText()
			).trim()
			expect(acceptUrl).toMatch(/\/invites\/[a-f0-9]{64}$/)
		}
		expect(await peopleY()).toBe(beforeInvite)
		await expect(
			page.getByTestId('org-invite').filter({ hasText: invitee }),
		).toContainText('Pending')
	}
	const recipientRow = page
		.getByTestId('org-invite')
		.filter({ hasText: recipient.email })
	await expect(recipientRow).toContainText('Writers')
	await recipientRow.getByRole('link', { name: 'Teams & access' }).click()
	await expect(recipientRow).toHaveCount(0)
	const access = page.getByRole('form', { name: 'Teams & access' })
	await expect(access.getByRole('checkbox', { name: 'Writers' })).toBeChecked()
	await access.getByText('Organization permissions', { exact: true }).click()
	await access.getByRole('checkbox', { name: 'org:read', exact: true }).check()
	await access.getByText('Add resource grant', { exact: true }).click()
	await access
		.getByRole('combobox', { name: 'Resource', exact: true })
		.selectOption({ label: `addressed-pkg-${runId}` })
	await access
		.getByRole('combobox', { name: 'Access preset' })
		.selectOption('use')
	await access.getByRole('button', { name: 'Stage grant' }).click()
	await access.getByRole('button', { name: 'Save changes' }).click()
	await expect(recipientRow).toContainText('2 staged grants')

	await page.getByRole('tab', { name: 'Invite link' }).click()
	await expect(page.getByTestId('invite-link-url')).toBeVisible()
	await createdRow.getByRole('button', { name: 'Revoke' }).click()
	await expect(createdRow).toHaveCount(0)
	await expect(page.getByTestId('invite-link-url')).toHaveCount(0)
	const mistaken = page
		.getByTestId('org-invite')
		.filter({ hasText: `nobody-${runId}@example.com` })
	await mistaken.getByTestId('org-invite-revoke').click()
	await expect(mistaken).toHaveCount(0)
	await expect(page.getByTestId('org-invite')).toHaveCount(1)

	// The invite's own page tells the inviter's account it is for someone else.
	await page.goto(acceptUrl)
	await waitForClientHydration(page)
	await expect(page.getByTestId('org-direct-invite-wrong')).toContainText(
		'a***@example.com',
	)
	await expect(page.getByTestId('pending-invite-accept')).toHaveCount(0)

	// Adding the invited account from that page signs in and comes back to it.
	await page.getByTestId('org-direct-invite-switch').click()
	await page.getByRole('button', { name: /Add account/ }).click()
	await page.waitForURL(/\/login\?intent=add-account&redirectTo=/, {
		waitUntil: 'commit',
		timeout: 20_000,
	})
	await waitForClientHydration(page)
	await page.locator('input[name=email]').fill(recipient.email)
	await page.locator('input[name=password]').fill(recipient.password)
	await page.getByRole('button', { name: 'Sign in', exact: true }).click()
	await page.waitForURL(acceptUrl)
	await expect(page.getByTestId('org-direct-invite')).toHaveAttribute(
		'data-viewer-state',
		'can_accept',
	)
	await expect(page.getByTestId('pending-invite-accept')).toBeVisible()
	const gate = createRequestGate()
	const statusRequested = createRequestGate()
	const statusFinished = createRequestGate()
	const isWaitingStatus = (url: URL) =>
		isServerFunction(url.href, 'loadWaitingStatus')
	await page.route(isWaitingStatus, async (route) => {
		statusRequested.resolve()
		await gate.promise
		await route.continue()
		statusFinished.resolve()
	})
	const isApprovals = (url: URL) =>
		isServerFunction(url.href, 'loadWaitingApprovals')
	await page.route(isApprovals, async (route) => {
		await gate.promise
		await route.fulfill({
			status: 503,
			contentType: 'text/plain',
			body: 'Unavailable',
		})
	})
	const card = page.getByTestId('waiting-invite')
	try {
		await page.goto(`/@${recipient.username}/-/waiting`)
		await waitForClientHydration(page)
		await statusRequested.promise
		await expect(card).toHaveCount(1)
		await expect(card).toContainText('Join as Member')
		await expect(card).toContainText('Links Org')
		await expect(page.getByTestId('waiting-item-onboarding')).toHaveCount(0)
	} finally {
		gate.resolve()
	}
	await statusFinished.promise
	await page.unroute(isWaitingStatus)
	await expect(page.getByText(/Approval requests couldn’t load/)).toBeVisible()
	await expect(card).toContainText('Join as Member')
	await page.unroute(isApprovals)
	await page.getByRole('button', { name: 'Try again', exact: true }).click()
	await expect(page.getByText(/Approval requests couldn’t load/)).toHaveCount(0)
	await expect(
		page.getByTestId('waiting-item-onboarding').first(),
	).toBeVisible()
	await Promise.all([
		page.waitForURL(new RegExp(`/@${orgSlug}/-/home$`)),
		card.getByTestId('pending-invite-accept').click(),
	])
	await page.goto(`/@${recipient.username}/-/waiting`)
	await waitForClientHydration(page)
	await expect(page.getByTestId('waiting-invite')).toHaveCount(0)
})

test('opening inherited permissions preserves both grant tables', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const runId = Date.now()
	const owner = await seedE2eUser({ username: `grant-owner-${runId}` })
	const ownerId = seedStableUserIdFromEmail(owner.email)
	const packageName = `grant-pkg-${runId}`
	const { orgSlug } = seedTeamOrg({ runId, ownerId, packageName })
	const orgId = `org-links-${runId}`
	const teamId = `team-links-${runId}`
	executeE2eD1Command(`
		INSERT INTO grants
			(id, org_id, resource_type, resource_id, subject_type, subject_id, preset, created_by_user_id, created_at, updated_at)
		VALUES
			('direct-${runId}', '${orgId}', 'package', 'pkg-links-${runId}', 'team', '${teamId}', 'use', '${ownerId}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
			('inherited-${runId}', '${orgId}', 'package', 'pkg-links-${runId}', 'org', '${orgId}', NULL, '${ownerId}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
		INSERT INTO grant_permissions (grant_id, permission) VALUES
			('direct-${runId}', 'package:read'),
			('direct-${runId}', 'package:execute'),
			('inherited-${runId}', 'package:read');
	`)
	await login({ ...owner, mode: 'login' })
	const path = `/@${orgSlug}/-/grants/team/${teamId}`
	await page.goto(path)
	await waitForClientHydration(page)
	const direct = page.getByTestId('access-direct')
	const selected = direct.getByRole('checkbox', {
		name: new RegExp(packageName),
	})
	await selected.check()
	const inherited = page.getByTestId('access-inherited')
	const search = inherited.getByRole('searchbox', { name: 'Search grants' })
	await search.fill('grant-pkg')
	const permissions = inherited.getByTestId('access-grant-permissions')
	await permissions.click()
	await expect(inherited).toHaveCount(0)
	await expect(
		page.getByRole('heading', { level: 1, name: new RegExp(packageName) }),
	).toBeVisible()
	await expect(page.getByText('package:read', { exact: true })).toBeVisible()
	await page.getByRole('link', { name: 'Access for Writers' }).click()
	await expect(page).toHaveURL(path)
	await expect(permissions).toBeFocused()
	await expect(selected).toBeChecked()
	await expect(search).toHaveValue('grant-pkg')
})
