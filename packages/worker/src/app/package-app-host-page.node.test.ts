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
	expect(body).not.toContain('<script')
})

test('the Kody stylesheet URL changes with each deploy', async () => {
	const { body } = await renderPage({ APP_COMMIT_SHA: 'abc123' })
	expect(body).toContain(
		'<link rel="stylesheet" href="https://kody.example/styles.css?v=abc123" />',
	)
})

test('the continue action uses the shared squircle button look', async () => {
	const { body } = await renderPage()
	expect(body).toMatch(
		/<a\s+data-variant="primary"\s+href="https:\/\/kody\.example\/@kody\/packages\/demo\/open\?a=1&amp;b=&lt;2&gt;"\s+data-testid="package-app-continue"\s*>Continue to this app<\/a\s*>/,
	)
	expect(body).toContain(
		'@supports (corner-shape: squircle){.kody-host-page a[data-variant="primary"]{border-radius:1.125rem;corner-shape:squircle}}',
	)
	expect(body).toContain('background-color:var(--color-primary)')
	expect(body).toContain('font:650 1rem/1 var(--font-display)')
	expect(body).toContain('Allow cookies for this domain &lt;and&gt; try again.')
})

test('both color schemes get the Kody palette and a matching logo', async () => {
	const { body } = await renderPage()
	expect(body).toContain('<meta name="color-scheme" content="light dark" />')
	expect(body).toMatch(
		/<source\s+srcset="https:\/\/kody\.example\/images\/brand\/kody-logo-white\.svg"\s+media="\(prefers-color-scheme: dark\)"/,
	)
	expect(body).toContain(
		'src="https://kody.example/images/brand/kody-logo-outlined.svg"',
	)
	expect(body).toContain('aria-label="Kody"')
	expect(body).toContain('background-color:var(--color-surface)')
	expect(body).toContain('color: var(--color-text-muted)')
})
