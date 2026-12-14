import { expect, test } from 'vitest'
import { html } from 'remix/html-template'
import { renderKodyHostPage } from './package-app-host-page.ts'

async function renderPage(env: { APP_COMMIT_SHA?: string } = {}) {
	const response = renderKodyHostPage({
		env,
		appBaseUrl: 'https://kody.example/',
		title: 'Open this package app from Kody',
		testId: 'package-app-session-required',
		body: html`<p>Kody has to hand off your session.</p>`,
		actions: [
			{
				href: 'https://kody.example/@kody/packages/demo/open?a=1&b=<2>',
				label: 'Continue to this app',
				variant: 'primary',
				testId: 'package-app-continue',
			},
		],
		footnote: 'Allow cookies for this domain <and> try again.',
		status: 403,
		headers: { 'Cache-Control': 'no-store', 'X-Kody-Handoff': 'required' },
	})
	return { response, body: await response.text() }
}

test('host pages keep status and headers and load Kody styles from the Kody origin', async () => {
	const { response, body } = await renderPage()
	expect(response.status).toBe(403)
	expect(response.headers.get('Cache-Control')).toBe('no-store')
	expect(response.headers.get('X-Kody-Handoff')).toBe('required')
	expect(response.headers.get('Content-Type')).toContain('text/html')
	expect(body).toContain(
		'<link rel="stylesheet" href="https://kody.example/styles.css" />',
	)
	expect(body).toContain('href="https://kody.example/favicon.svg"')
	expect(body).toContain('aria-label="Kody"')
	expect(body).not.toContain('<script')
})

test('the Kody stylesheet URL changes with each deploy', async () => {
	const { body } = await renderPage({ APP_COMMIT_SHA: 'abc123' })
	expect(body).toContain(
		'<link rel="stylesheet" href="https://kody.example/styles.css?v=abc123" />',
	)
})

test('the continue action escapes its URL and the page escapes the footnote', async () => {
	const { body } = await renderPage()
	expect(body).toMatch(
		/<a\s+data-variant="primary"\s+href="https:\/\/kody\.example\/@kody\/packages\/demo\/open\?a=1&amp;b=&lt;2&gt;"\s+data-testid="package-app-continue"\s*>Continue to this app<\/a\s*>/,
	)
	expect(body).toContain('Allow cookies for this domain &lt;and&gt; try again.')
})
