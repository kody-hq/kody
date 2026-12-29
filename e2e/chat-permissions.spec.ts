import { randomUUID } from 'node:crypto'
import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import {
	expect,
	test as base,
	waitForClientHydration,
	type Page,
} from './playwright-utils.ts'

const test = base.extend<{
	workspace: {
		id: string
		url: string
		setRole: (role: 'member' | 'admin') => void
	}
}>({
	workspace: async ({ seedE2eUser, login }, use) => {
		const id = 'studio-' + randomUUID().slice(0, 8)
		const user = await seedE2eUser()
		const owner = await seedE2eUser()
		const admin = seedStableUserIdFromEmail(user.email)
		const ownerId = seedStableUserIdFromEmail(owner.email)
		const section = randomUUID()
		const now = new Date().toISOString()
		executeE2eD1Command(`
			UPDATE users SET experiments_opt_in=1 WHERE stable_user_id='${admin}';
			INSERT INTO orgs (id, slug, created_by_user_id, created_at, updated_at)
			VALUES ('${id}', '${id}', '${ownerId}', '${now}', '${now}');
			INSERT INTO org_memberships (org_id,user_id,role,created_at)
			VALUES ('${id}','${ownerId}','owner','${now}'), ('${id}','${admin}','admin','${now}');
			INSERT INTO teams (id,org_id,slug,name,created_at,updated_at)
			VALUES ('team-${id}','${id}','editors','Editors','${now}','${now}');
			INSERT INTO team_members (team_id,user_id,created_at)
			VALUES ('team-${id}','${admin}','${now}');
			INSERT INTO chat_sections (org_id,id,name,position,defaults_json)
			VALUES ('${id}','${section}','Planning',1,'[{"teamId":"team-${id}","access":"read"}]');
			INSERT INTO chat_rooms (org_id,id,name,kind,created_by,created_at,section_id,inherit_permissions,settings_revision)
			VALUES ('${id}','${randomUUID()}','Reports','room','${ownerId}','${now}','${section}',1,1);
		`)
		await login({ ...user, mode: 'login' })
		await use({
			id,
			url: '/@' + id + '/-/chat',
			setRole: (role) =>
				executeE2eD1Command(`
					UPDATE org_memberships SET role='${role}' WHERE org_id='${id}' AND user_id='${admin}';
					UPDATE orgs SET access_epoch=access_epoch+1 WHERE id='${id}';
				`),
		})
	},
})

test.use({ viewport: { width: 1440, height: 900 } })

async function openSettings(page: Page, url: string, settings: string) {
	await page.goto(url)
	await waitForClientHydration(page)
	await page.getByRole('button', { name: settings }).click()
	return page.getByRole('dialog')
}

async function permissions(page: Page, url: string, settings: string) {
	const dialog = await openSettings(page, url, settings)
	await dialog.getByRole('button', { name: 'Permissions', exact: true }).click()
	return dialog
}

async function sectionOverview(page: Page, url: string) {
	const dialog = await openSettings(page, url, 'Section settings for Planning')
	return {
		dialog,
		field: dialog.getByLabel('Section name'),
		save: dialog.getByRole('button', { name: 'Save changes' }),
		remove: dialog.getByRole('button', { name: 'Delete section' }),
	}
}

function permissionRead(orgId: string) {
	return (url: URL) =>
		url.pathname.startsWith('/_serverFn/') &&
		url.search.includes(orgId) &&
		url.search.includes('roomId') &&
		!url.search.includes('focus')
}

test('reset discards custom section actions but switching presets keeps a draft', async ({
	page,
	workspace,
}) => {
	const dialog = await permissions(
		page,
		workspace.url,
		'Section settings for Planning',
	)
	const access = dialog.getByLabel('Access for Editors')
	const post = dialog.getByLabel('Post top-level messages.')
	await access.selectOption('custom')
	await post.check()
	await access.selectOption('use')
	await access.selectOption('custom')
	await expect(post).toBeChecked()
	await dialog.getByRole('button', { name: 'Reset' }).click()
	await expect(access).toHaveValue('read')
	await access.selectOption('custom')
	await expect(post).not.toBeChecked()
	await expect(
		dialog.getByLabel('Read room details and message history.'),
	).toBeChecked()
})

test('Create section checks access before showing edits, even from a stale directory', async ({
	page,
	workspace,
}) => {
	await page.route(
		permissionRead(workspace.id),
		(route) => route.abort('failed'),
		{ times: 1 },
	)
	const dialog = await openSettings(page, workspace.url, 'Create section')
	const field = dialog.getByLabel('Section name')
	const create = dialog.getByRole('button', { name: 'Create section' })
	const retry = dialog.getByRole('button', { name: 'Try again' })
	await expect(dialog.getByRole('alert')).toContainText(
		'Couldn’t check section access.',
	)
	await expect(field).toHaveCount(0)
	await expect(create).toHaveCount(0)

	workspace.setRole('member')
	await retry.click()
	await expect(dialog.getByRole('alert')).toContainText(
		'Only workspace owners and admins can manage sections.',
	)
	await expect(field).toHaveCount(0)
	await expect(create).toHaveCount(0)
	workspace.setRole('admin')
	await retry.click()
	await field.fill('Design')
	await expect(create).toBeEnabled()
})

test('section Overview follows role changes without visiting Permissions', async ({
	page,
	workspace,
}) => {
	await page.clock.install()
	const { dialog, field, save, remove } = await sectionOverview(
		page,
		workspace.url,
	)
	await field.fill('Quarterly plans')
	await expect(save).toBeEnabled()
	await expect(remove).toBeEnabled()

	workspace.setRole('member')
	// Stay on Overview in the foreground until the regular directory refresh.
	await page.clock.fastForward(31_000)
	await expect(dialog.getByRole('alert')).toContainText(
		'Only workspace owners and admins can manage sections.',
	)
	await expect(field).toHaveCount(0)
	await expect(save).toHaveCount(0)
	await expect(remove).toHaveCount(0)
	await expect(dialog).not.toContainText('Reports')

	workspace.setRole('admin')
	await dialog.getByRole('button', { name: 'Try again' }).click()
	await expect(field).toHaveValue('Quarterly plans')
	await expect(save).toBeEnabled()

	// Restore the draft on a second retry, but never reopen a destructive action.
	await remove.click()
	const confirmation = page.getByRole('alertdialog')
	await expect(confirmation).toBeVisible()
	workspace.setRole('member')
	await page.clock.fastForward(31_000)
	await expect(confirmation).toHaveCount(0)
	workspace.setRole('admin')
	await dialog.getByRole('button', { name: 'Try again' }).click()
	await expect(field).toHaveValue('Quarterly plans')
	await expect(confirmation).toHaveCount(0)
})

test('a section save denied before the next refresh hides the controls immediately', async ({
	page,
	workspace,
}) => {
	const { dialog, field, save, remove } = await sectionOverview(
		page,
		workspace.url,
	)
	await field.fill('Draft plans')
	workspace.setRole('member')
	// The rejected write is enough evidence even if a follow-up read fails.
	await page.route(permissionRead(workspace.id), (route) =>
		route.abort('failed'),
	)
	await save.click()
	await expect(dialog.getByRole('alert')).toContainText(
		'Only workspace owners and admins can manage sections.',
	)
	await expect(field).toHaveCount(0)
	await expect(save).toHaveCount(0)
	await expect(remove).toHaveCount(0)
})

test('losing the admin role hides the open section permission controls on refresh', async ({
	page,
	workspace,
}) => {
	const dialog = await permissions(
		page,
		workspace.url,
		'Section settings for Planning',
	)
	const access = dialog.getByLabel('Access for Editors')
	await expect(access).toHaveValue('read')
	await access.selectOption('contribute')
	const save = dialog.getByRole('button', { name: 'Save changes' })
	await expect(save).toBeEnabled()
	workspace.setRole('member')
	await page.evaluate(() => window.dispatchEvent(new Event('focus')))
	await expect(dialog.getByRole('alert')).toContainText(
		'Only workspace owners and admins can manage sections.',
	)
	await expect(save).toHaveCount(0)
	await expect(access).toHaveCount(0)
	await expect(dialog.getByRole('combobox')).toHaveCount(0)
	await expect(dialog).not.toContainText('Editors')
	await dialog.getByRole('button', { name: 'Overview' }).click()
	await expect(dialog.getByLabel('Section name')).toHaveCount(0)
	await expect(
		dialog.getByRole('button', { name: 'Delete section' }),
	).toHaveCount(0)
	await dialog.getByRole('button', { name: 'Permissions', exact: true }).click()

	const retry = dialog.getByRole('button', { name: 'Try again' })
	const isPermissionRead = permissionRead(workspace.id)
	await page.route(isPermissionRead, (route) => route.abort('failed'))
	try {
		const failed = page.waitForEvent('requestfailed', (request) =>
			isPermissionRead(new URL(request.url())),
		)
		await retry.click()
		await failed
		await expect(retry).toBeEnabled()
		await expect(dialog.getByRole('combobox')).toHaveCount(0)
		await expect(dialog).not.toContainText('Editors')
	} finally {
		await page.unroute(isPermissionRead)
	}
	workspace.setRole('admin')
	await retry.click()
	await expect(access).toHaveValue('contribute')
	await expect(save).toBeEnabled()
})

test('a grant expiring in the editor needs a deliberate renewal, even before the timer runs', async ({
	page,
	workspace,
}) => {
	const day = 86_400_000
	await page.clock.install()
	const dialog = await permissions(
		page,
		workspace.url,
		'Room settings for Reports',
	)
	const button = (name: string) =>
		dialog.getByRole('button', { name, exact: true })
	const expires = dialog.getByLabel('Expires')
	const save = button('Save access')
	const edit = button('Edit access for Editors')
	await button('Add access').click()
	await dialog.getByLabel('Share with').selectOption({ label: 'Editors (1)' })
	await expires.selectOption('30')
	await button('Grant access').click()
	await edit.click()
	await expect(expires).toHaveValue('current')
	await expect(save).toBeEnabled()
	await page.clock.fastForward(20 * day)
	await expect(save).toBeEnabled()
	await page.clock.fastForward(11 * day)
	await expect(save).toBeDisabled()
	await expect(expires.locator('option:checked')).toHaveText('Expired')
	await button('Cancel').click()
	await expect(dialog.getByText(/· Expired/)).toBeVisible()
	await edit.click()
	await expires.selectOption('1')
	await save.click()
	await edit.click()
	await expect(save).toBeEnabled()
	// A clock change can put the deadline behind us without firing the timer.
	await page.clock.setSystemTime(new Date(Date.now() + 34 * day))
	await save.click()
	await expect(save).toBeDisabled()
	await expect(expires.locator('option:checked')).toHaveText('Expired')
	await expires.selectOption('never')
	await expect(save).toBeEnabled()
	await save.click()
	await edit.click()
	await expect(expires).toHaveValue('never')
})
