import { requestHasMutationDataFields } from './server-function-requests.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test.beforeEach(async ({ page, seedE2eUser, login }) => {
	const user = await seedE2eUser()
	await login({ ...user, mode: 'login' })
	await page.goto('/account')
	await waitForClientHydration(page)
	await page.clock.install()
	await page.getByTestId('account-convert-personal-org-start').click()
})

test('conversion only arms with a valid handle and disarms on edit, Cancel, or timeout', async ({
	page,
}) => {
	const form = page.getByTestId('account-convert-personal-org-form')
	const handle = form.getByRole('textbox', { name: 'New personal handle' })
	const submit = form.getByTestId('account-convert-personal-org-submit')

	await expect(form.getByRole('textbox')).toHaveCount(1)
	await expect(submit).toBeDisabled()
	await handle.fill('invalid handle')
	await expect(submit).toBeDisabled()
	await handle.fill('team-example')
	await expect(submit).toBeEnabled()
	await submit.dblclick()
	await expect(submit).toHaveText('Tap again to confirm')
	await expect(
		form.getByText('Activate again to confirm conversion.'),
	).toHaveAttribute('aria-live', 'polite')

	await handle.fill('different-handle')
	await expect(submit).toHaveText('Convert organization')
	await submit.click()
	await expect(submit).toHaveText('Tap again to confirm')
	await page.clock.fastForward(6_001)
	await expect(submit).toHaveText('Convert organization')

	await submit.click()
	await expect(submit).toHaveText('Tap again to confirm')
	await form.getByRole('button', { name: 'Cancel', exact: true }).click()
	await expect(form).toHaveCount(0)
	await page.getByTestId('account-convert-personal-org-start').click()
	await expect(submit).toHaveText('Convert organization')
})

test('conversion requires two separate Enter presses and reports a rejected handle', async ({
	page,
}) => {
	const form = page.getByTestId('account-convert-personal-org-form')
	const handle = form.getByRole('textbox', { name: 'New personal handle' })
	const submit = form.getByTestId('account-convert-personal-org-submit')
	const current = (await form.locator('strong').innerText()).slice(1)
	await handle.fill(current)
	await page.keyboard.down('Enter')
	await expect(submit).toHaveText('Tap again to confirm')
	await page.clock.fastForward(401)
	await page.keyboard.down('Enter')
	await expect(submit).toHaveText('Tap again to confirm')
	await page.keyboard.up('Enter')
	await handle.press('Enter')
	await expect(form.getByRole('alert')).toHaveText(
		'Choose a new handle different from your current one.',
	)
	await expect(submit).toHaveText('Convert organization')

	const newHandle = `converted-${Date.now()}`
	await handle.fill(newHandle)
	await handle.press('Enter')
	await expect(submit).toHaveText('Tap again to confirm')
	await page.clock.fastForward(401)
	const request = page.waitForRequest((request) =>
		requestHasMutationDataFields(
			request,
			{ newHandle, expectedHandle: current },
			['confirmation'],
		),
	)
	await submit.click()
	await request
	await expect(form).toHaveCount(0)
	await expect(
		page.getByTestId('account-convert-personal-org-start'),
	).toContainText(newHandle)
})
