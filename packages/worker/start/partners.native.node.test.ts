import { jsx } from 'react/jsx-runtime'
import { expect, test } from 'vitest'
import { PartnersPage } from './pages/partners.tsx'
import { renderStartPage } from './test-support/render-start-page.ts'

test('visitors can apply as individuals, teams and agencies', async () => {
	const html = await renderStartPage(
		jsx(PartnersPage, { isSignedIn: false, email: '', siteKey: 'public-key' }),
		'/partners',
	)
	expect(html).toContain('Kody Partner')
	expect(html).toContain('Lead AI Transformation for your clients.')
	expect(html).toContain('Run it for them')
	expect(html).toContain('Teach their team')
	expect(html).toContain('kody-turnstile')
	for (const field of [
		'name',
		'email',
		'company',
		'applicantType',
		'built',
		'clients',
		'kody_hp',
	])
		expect(html).toContain('name="' + field + '"')
	for (const option of ['Individual', 'Small team', 'Agency'])
		expect(html).toContain(option)
})

test('the account email renders in the initial form', async () => {
	const html = await renderStartPage(
		jsx(PartnersPage, {
			isSignedIn: true,
			email: 'applicant@example.org',
			siteKey: null,
		}),
		'/partners',
	)
	expect(html).toContain('value="applicant@example.org"')
})
