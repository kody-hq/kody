import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import {
	test,
	expect,
	waitForClientHydration,
	type Page,
} from './playwright-utils.ts'

const screenshots = process.env.KODY_E2E_SCREENSHOT_DIR
async function capture(page: Page, name: string) {
	if (screenshots) await page.screenshot({ path: `${screenshots}/${name}.png` })
}

async function completeStorageCheckout(page: Page) {
	const dialog = page.getByRole('dialog', { name: 'File storage' })
	const tab = page.waitForEvent('popup')
	await dialog.getByRole('link', { name: 'Continue to payment' }).click()
	const stripe = await tab
	await stripe.getByRole('button', { name: 'Complete test payment' }).click()
	await expect(stripe).toHaveURL(/\/files\?storage=complete/)
	await waitForClientHydration(stripe)
	await expect(
		stripe.getByText('Storage updated.', { exact: true }),
	).toBeVisible()
	await stripe.close()
	await expect(
		dialog.getByText('Storage updated.', { exact: true }),
	).toBeVisible({ timeout: 20_000 })
}

test('a free workspace can buy storage, stop renewal and keep its paid space until expiry', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.skip(
		Boolean(process.env.PLAYWRIGHT_BASE_URL),
		'Requires the isolated E2E Stripe simulator',
	)
	test.setTimeout(120_000)
	const id = randomUUID().slice(0, 8)
	const username = 'storage-free-' + id
	const user = await seedE2eUser({ username, email: username + '@example.com' })
	await login({ ...user, mode: 'login' })
	await page.goto(`/@${username}/-/files`)
	await waitForClientHydration(page)
	const gear = page.getByRole('button', {
		name: 'Storage settings',
		exact: true,
	})
	await gear.click()
	const dialog = page.getByRole('dialog', { name: 'File storage' })
	await expect(dialog.getByText('0 B of 1.05 MB used')).toBeVisible()
	await expect(dialog.getByLabel('Extra storage')).toHaveValue('1')
	await expect(dialog.getByLabel('Bucket', { exact: true })).toHaveCount(0)
	await expect(
		dialog.getByRole('combobox', { name: 'Billing', exact: true }),
	).toHaveValue('month')
	await capture(page, 'storage-plan')
	await dialog.getByRole('button', { name: 'Add storage' }).click()
	await expect(dialog.getByText('100 GB', { exact: true })).toBeVisible()
	await expect(dialog.getByText('$10/month', { exact: true })).toBeVisible()
	await expect(
		dialog.getByText(/Storage is billed separately from usage credits/),
	).toBeVisible()
	await capture(page, 'storage-review')
	const pending = page.waitForEvent('popup')
	await dialog.getByRole('link', { name: 'Continue to payment' }).click()
	const checkout = await pending
	await checkout.getByRole('link', { name: 'Cancel payment' }).click()
	await expect(
		checkout.getByText('Checkout canceled. Your storage hasn’t changed.'),
	).toBeVisible()
	await checkout.goto(`/@${username}/-/files?storage=complete`)
	await expect(
		checkout.getByText(/Payment hasn’t been confirmed/),
	).toBeVisible()
	await expect(
		checkout.getByText('0 B of 1.05 MB used', { exact: true }),
	).toBeVisible()
	await checkout.close()
	await dialog.getByRole('button', { name: 'Back', exact: true }).click()
	await dialog.getByRole('button', { name: 'Add storage' }).click()
	await completeStorageCheckout(page)
	await expect(dialog.getByText('0 B of 100 GB used')).toBeVisible()
	await dialog.getByRole('button', { name: 'Close storage settings' }).click()
	await expect(
		page.getByRole('meter', { name: 'Included storage' }),
	).toHaveAttribute('aria-valuetext', /100 GB/)
	await page.reload()
	await waitForClientHydration(page)
	await page.setViewportSize({ width: 390, height: 844 })
	await gear.click()
	await expect(dialog.getByText('0 B of 100 GB used')).toBeVisible()
	await capture(page, 'storage-mobile')
	await dialog.getByLabel('Extra storage').selectOption('0')
	await dialog.getByRole('button', { name: 'Review change' }).click()
	await expect(dialog.getByText(/Workspace total after/)).toBeVisible()
	await expect(
		dialog.getByText(/Workspace total after/).locator('time'),
	).toHaveAttribute('datetime', /^\d{4}-\d\d-/)
	await dialog.getByRole('button', { name: 'Stop renewal' }).click()
	await expect(dialog.getByText(/Your extra 100 GB ends on/)).toBeVisible()
	await expect(
		dialog.getByText(/Your extra 100 GB ends on/).locator('time'),
	).toBeVisible()
	await expect(dialog.getByText('0 B of 100 GB used')).toBeVisible()
	await capture(page, 'storage-ending')
	await dialog.getByRole('button', { name: 'Keep extra storage' }).click()
	await dialog.getByRole('button', { name: 'Resume renewal' }).click()
	await expect(
		dialog.getByText('You pay $10/month for 100 GB of extra storage.'),
	).toBeVisible()
	await page.setViewportSize({ width: 1280, height: 840 })
	await page.goto(`/@${username}/-/billing`)
	await waitForClientHydration(page)
	await expect(
		page.getByText('100 GB of extra file storage for $10/month.'),
	).toBeVisible()
	await expect(page.getByText(/No Stripe customer is linked/)).toHaveCount(0)
	await expect(
		page.getByRole('button', { name: /Subscribe monthly|Switch to Pro/i }),
	).toHaveCount(0)
	await expect(page.getByText(/Pro is billed per seat/)).toHaveCount(0)
	await expect(
		page.getByRole('heading', { name: 'Current plan' }),
	).toBeVisible()
	await expect(
		page.getByRole('heading', { name: 'Plans', exact: true }),
	).toHaveCount(0)
	await page.locator('[data-page-section="Referrals"]').scrollIntoViewIfNeeded()
	await expect(
		page.getByRole('textbox', { name: 'Your referral link' }),
	).toBeVisible()
	await expect(
		page.getByText(
			/a month of Pro after your first paid invoice|Pending first payment|Pro credit through/,
		),
	).toHaveCount(0)
	await page.getByRole('button', { name: 'Manage file storage' }).click()
	const storage = page.getByRole('combobox', {
		name: 'Extra storage',
		exact: true,
	})
	await storage.selectOption('0')
	await page.getByRole('button', { name: 'Review change' }).click()
	await expect(page.getByText(/Workspace total after/)).toBeVisible()
	await capture(page, 'storage-billing')
	await page.getByRole('button', { name: 'Stop renewal' }).click()
	await expect(
		page.getByText(/100 GB of extra file storage until/),
	).toBeVisible()
	await expect(
		page.getByText(/100 GB of extra file storage until/).locator('time'),
	).toBeVisible()
	await page.goto(`/@${username}/-/files`)
	await waitForClientHydration(page)
	await expect(
		page.getByRole('meter', { name: 'Included storage' }),
	).toHaveAttribute('aria-valuetext', /100 GB/)
})

test('an interrupted multipart upload resumes, downloads intact and frees space from Trash', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.skip(
		Boolean(process.env.PLAYWRIGHT_BASE_URL),
		'Requires the isolated E2E storage allowance',
	)
	test.setTimeout(150_000)
	const id = randomUUID().slice(0, 8)
	const username = 'storage-file-' + id
	const user = await seedE2eUser({ username, email: username + '@example.com' })
	const ownerId = seedStableUserIdFromEmail(user.email)
	executeE2eD1Command(
		`INSERT INTO file_storage_quota_overrides (org_id,included_bytes) VALUES ('${ownerId}',34000003)`,
	)
	await login({ ...user, mode: 'login' })
	const files = `/@${username}/-/files`
	await page.goto(files)
	await waitForClientHydration(page)
	const parts: Array<number> = []
	await page.route('**/file-uploads/**', async (route) => {
		const part = Number(route.request().url().split('/').at(-1))
		parts.push(part)
		if (parts.length === 2 && part === 2)
			return route.abort('internetdisconnected')
		await route.continue()
	})
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	const choose = page.waitForEvent('filechooser')
	await page
		.getByRole('menuitem', { name: 'Upload files', exact: true })
		.click()
	const buffer = Buffer.alloc(17_000_000, 7)
	buffer.write('last byte', buffer.length - 10)
	await (
		await choose
	).setFiles({
		name: 'archive.bin',
		mimeType: 'application/octet-stream',
		buffer,
	})
	const queue = page.getByRole('region', { name: 'Uploads' })
	await queue
		.getByRole('button', { name: 'Retry', exact: true })
		.click({ timeout: 40_000 })
	await queue
		.getByRole('link', { name: 'Open', exact: true })
		.click({ timeout: 70_000 })
	expect(parts).toEqual([1, 2, 2, 3])
	await page.getByRole('button', { name: 'More actions' }).click()
	const replace = page.waitForEvent('filechooser')
	await page.getByRole('menuitem', { name: 'Replace file' }).click()
	await (
		await replace
	).setFiles({
		name: 'new.bin',
		mimeType: 'application/octet-stream',
		buffer: Buffer.from('new'),
	})
	await expect(page.getByRole('button', { name: 'More actions' })).toBeEnabled()
	await page.getByRole('button', { name: 'More actions' }).click()
	await page
		.getByRole('menuitem', { name: 'Version history', exact: true })
		.click()
	const version = page.getByLabel('Version', { exact: true })
	await expect(version.locator('option')).toHaveCount(2)
	await version.selectOption({ index: 1 })
	const restore = page.getByRole('button', {
		name: 'Restore version',
		exact: true,
	})
	await restore.click()
	await expect(restore).not.toBeVisible({ timeout: 45_000 })
	await expect(version.locator('option')).toHaveCount(3)

	await page.getByRole('button', { name: 'More actions' }).click()
	const downloadEvent = page.waitForEvent('download')
	await page.getByRole('menuitem', { name: 'Download', exact: true }).click()
	const download = await downloadEvent
	expect((await readFile(await download.path())).equals(buffer)).toBe(true)
	await page.getByRole('button', { name: 'More actions' }).click()
	await page.getByRole('menuitem', { name: 'Move to trash' }).click()
	await page.getByRole('button', { name: 'Move to trash' }).click()
	await expect(page).not.toHaveURL(/[?&]file=/)
	await expect(
		page.getByRole('navigation', { name: 'Workspace root' }),
	).toBeVisible()
	await page
		.getByRole('button', { name: 'Storage settings', exact: true })
		.click()
	const dialog = page.getByRole('dialog', { name: 'File storage' })
	await expect(dialog.getByText('34 MB of 34 MB used')).toBeVisible()
	await expect(
		dialog.getByText('Storage is full. You can still open and download files.'),
	).toBeVisible()
	await expect(dialog.getByRole('button', { name: 'Add storage' })).toHaveCount(
		0,
	)
	await expect(dialog.getByText('Advanced', { exact: true })).toBeVisible()
	await capture(page, 'storage-full')
	await dialog.getByRole('link', { name: 'Review trash' }).click()
	const remove = page.getByRole('button', {
		name: 'Delete archive.bin permanently',
	})
	await remove.click()
	await page.getByRole('button', { name: 'Cancel', exact: true }).click()
	await remove.click()
	await page
		.getByRole('button', { name: 'Delete permanently', exact: true })
		.click()
	await expect(remove).toHaveCount(0)
	await page.goto(files)
	await waitForClientHydration(page)
	await expect(
		page.getByRole('meter', { name: 'Included storage' }),
	).toHaveAttribute('aria-valuetext', /0 B of 34 MB/)
})

test('a free workspace can retry a declined annual increase without losing paid space', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.skip(
		Boolean(process.env.PLAYWRIGHT_BASE_URL),
		'Requires the isolated E2E Stripe simulator',
	)
	test.setTimeout(120_000)
	const id = randomUUID().slice(0, 8)
	const username = 'storage-annual-' + id
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto(`/@${username}/-/files`)
	await waitForClientHydration(page)
	await page
		.getByRole('button', { name: 'Storage settings', exact: true })
		.click()
	const dialog = page.getByRole('dialog', { name: 'File storage' })
	const quantity = dialog.getByLabel('Extra storage')
	await dialog
		.getByRole('combobox', { name: 'Billing', exact: true })
		.selectOption('year')
	await dialog.getByRole('button', { name: 'Add storage' }).click()
	await expect(dialog.getByText('$120/year', { exact: true })).toBeVisible()
	await completeStorageCheckout(page)
	await expect(dialog.getByText('0 B of 100 GB used')).toBeVisible()
	await quantity.selectOption('2')
	const review = dialog.getByRole('button', { name: 'Review change' })
	const pay = dialog.getByRole('button', {
		name: 'Confirm and pay $80',
		exact: true,
	})
	await review.click()
	await expect(dialog.getByText('200 GB', { exact: true })).toBeVisible()
	await expect(dialog.getByText('$240/year', { exact: true })).toBeVisible()
	await pay.click()
	await expect(
		dialog.getByText(
			'Payment failed. Update your payment method and try again.',
		),
	).toBeVisible()
	await expect(dialog.getByText('0 B of 100 GB used')).toBeVisible()
	await expect(quantity).toHaveValue('2')
	await capture(page, 'storage-declined')
	await review.click()
	await pay.click()
	await expect(dialog.getByText('0 B of 200 GB used')).toBeVisible()
	await quantity.selectOption('1')
	await review.click()
	await expect(dialog.getByText('$120/year', { exact: true })).toBeVisible()
	await expect(dialog.getByText(/credited to your storage bill/)).toBeVisible()
	await dialog
		.getByRole('button', { name: 'Confirm change', exact: true })
		.click()
	await expect(dialog.getByText('0 B of 100 GB used')).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await expect(
		page.getByRole('meter', { name: 'Included storage' }),
	).toHaveAttribute('aria-valuetext', /0 B of 100 GB/)
})

for (const recovery of ['free space', 'buy more space'] as const) {
	test(`an owner can ${recovery} and retry an upload without choosing the file again`, async ({
		page,
		seedE2eUser,
		login,
	}) => {
		test.skip(
			Boolean(process.env.PLAYWRIGHT_BASE_URL),
			'Uses the isolated 1 MiB allowance',
		)
		test.setTimeout(120_000)
		const username = 'storage-retry-' + randomUUID().slice(0, 8)
		const owner = await seedE2eUser({
			username,
			email: username + '@example.com',
		})
		await login({ ...owner, mode: 'login' })
		await page.goto(`/@${username}/-/files`)
		await waitForClientHydration(page)
		const upload = async (name: string, bytes: number) => {
			await page
				.getByRole('button', { name: 'Create', exact: true })
				.last()
				.click()
			const choose = page.waitForEvent('filechooser')
			await page
				.getByRole('menuitem', { name: 'Upload files', exact: true })
				.click()
			await (
				await choose
			).setFiles({
				name,
				mimeType: 'application/octet-stream',
				buffer: Buffer.alloc(bytes, 7),
			})
		}
		const queue = page.getByRole('region', { name: 'Uploads' })
		const open = queue.getByRole('link', { name: 'Open', exact: true })
		await upload('older.bin', 740_000)
		await expect(open).toBeVisible()
		await upload('newer.bin', 560_000)
		const retry = queue.getByRole('button', { name: 'Retry', exact: true })
		await expect(retry).toBeVisible()
		await expect(queue).toContainText(
			'There isn’t enough space to save this file.',
		)
		if (recovery === 'free space') await capture(page, 'storage-retry')
		await queue.getByRole('button', { name: 'Manage storage' }).click()
		const dialog = page.getByRole('dialog', { name: 'File storage' })
		await expect(dialog.getByText('740 KB of 1.05 MB used')).toBeVisible()
		const add = dialog.getByRole('button', { name: 'Add storage' })
		await expect(add).toBeVisible()
		const close = dialog.getByRole('button', {
			name: 'Close storage settings',
			exact: true,
		})
		if (recovery === 'buy more space') {
			await add.click()
			await completeStorageCheckout(page)
			await expect(dialog.getByText('740 KB of 100 GB used')).toBeVisible()
			await close.click()
		} else {
			await close.click()
			await open.click()
			await page.getByRole('button', { name: 'More actions' }).click()
			await page.getByRole('menuitem', { name: 'Move to trash' }).click()
			await page.getByRole('button', { name: 'Move to trash' }).click()
			await expect(
				page.getByRole('navigation', { name: 'Workspace root' }),
			).toBeVisible()
			await page.getByRole('link', { name: 'Trash', exact: true }).click()
			const remove = page.getByRole('button', {
				name: 'Delete older.bin permanently',
			})
			await remove.click()
			await page
				.getByRole('button', { name: 'Delete permanently', exact: true })
				.click()
			await expect(remove).toHaveCount(0)
		}
		await retry.click()
		await expect(
			queue.getByText('Uploads complete', { exact: true }),
		).toBeVisible()
		await page.goto(`/@${username}/-/files`)
		await waitForClientHydration(page)
		await expect(
			page.getByRole('meter', { name: 'Included storage' }),
		).toHaveAttribute(
			'aria-valuetext',
			recovery === 'buy more space' ? /1.3 MB of 100 GB/ : /560 KB of 1.05 MB/,
		)
	})
}

test('a member who runs out of room gets owner help and no billing controls', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.skip(
		Boolean(process.env.PLAYWRIGHT_BASE_URL),
		'Uses the isolated 1 MiB allowance',
	)
	test.setTimeout(120_000)
	const id = randomUUID().slice(0, 8)
	const slug = 'files-team-' + id
	const orgId = 'org-files-team-' + id
	const seed = (label: string) =>
		seedE2eUser({
			username: label + '-' + id,
			email: label + '-' + id + '@example.com',
		})
	const owner = await seed('files-owner')
	const member = await seed('files-member')
	const ownerId = seedStableUserIdFromEmail(owner.email)
	const memberId = seedStableUserIdFromEmail(member.email)
	executeE2eD1Command(`INSERT INTO orgs(id,slug,display_name,created_at,updated_at) VALUES ('${orgId}','${slug}','Files team',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
		INSERT INTO org_memberships(org_id,user_id,role,created_at) VALUES
		('${orgId}','${ownerId}','owner',CURRENT_TIMESTAMP),
		('${orgId}','${memberId}','member',CURRENT_TIMESTAMP);
		INSERT INTO grants (id,org_id,resource_type,resource_id,subject_type,subject_id,created_by_user_id,created_at,updated_at)
		VALUES ('files-grant-${id}','${orgId}','org','${orgId}','user','${memberId}','${ownerId}',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
		INSERT INTO grant_permissions(grant_id,permission) VALUES ('files-grant-${id}','file:read'),('files-grant-${id}','file:create'),('files-grant-${id}','file:write');`)
	await login({ ...member, mode: 'login' })
	await page.goto('/@' + slug + '/-/files')
	await waitForClientHydration(page)
	await expect(
		page.getByRole('button', { name: 'Create', exact: true }).last(),
	).toBeVisible()
	await expect(
		page.getByRole('button', { name: 'Storage settings', exact: true }),
	).toHaveCount(0)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	const choose = page.waitForEvent('filechooser')
	await page
		.getByRole('menuitem', { name: 'Upload files', exact: true })
		.click()
	await (
		await choose
	).setFiles({
		name: 'workspace.bin',
		mimeType: 'application/octet-stream',
		buffer: Buffer.alloc(1200000, 9),
	})
	const queue = page.getByRole('region', { name: 'Uploads' })
	await expect(queue).toContainText('Ask a workspace owner for more space.')
	await expect(
		page.getByRole('button', { name: 'Manage storage' }),
	).toHaveCount(0)
	await expect(
		queue.getByRole('button', { name: 'Retry', exact: true }),
	).toBeEnabled()
})
