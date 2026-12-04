import { expect, test } from './playwright-utils.ts'

test('legacy checkout links redirect without consuming the checkout', async ({
	page,
	request,
	seedE2eUser,
	login,
}) => {
	const id = crypto.randomUUID().slice(0, 8)
	const user = await seedE2eUser({
		email: `billing-alias-${id}@example.com`,
		username: `billing-alias-${id}`,
	})
	const href = '/account/billing/success?session_id=local-example'
	const anonymous = await request.get(href, { maxRedirects: 0 })
	expect(anonymous.status()).toBe(307)
	expect(
		new URL(
			anonymous.headers().location!,
			'https://kody.test',
		).searchParams.get('redirectTo'),
	).toBe(href)

	await login({ ...user, mode: 'login' })
	const head = await page.request.head(href, { maxRedirects: 0 })
	expect(head.status()).toBe(405)
	expect(head.headers().allow).toBe('GET')

	const signedIn = await page.request.get(href, { maxRedirects: 0 })
	expect(signedIn.status()).toBe(302)
	expect(signedIn.headers().location).toBe(
		`/@${user.username}/-/billing/success?session_id=local-example`,
	)
})
