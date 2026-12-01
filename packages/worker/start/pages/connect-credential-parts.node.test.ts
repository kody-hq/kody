import { expect, test } from 'vitest'
import { parseCredentialCreateQuery } from '#universal/credential-contracts.ts'
import { renderStartPage } from '../test-support/render-start-page.ts'
import { renderKindChooser } from './connect-credential-parts.tsx'

async function renderChooser(search: string) {
	const href = `/@acme/-/credentials/new${search ? `?${search}` : ''}`
	const query = parseCredentialCreateQuery(new URLSearchParams(search))
	return renderStartPage(renderKindChooser({ query, href }), href)
}

function disclosure(html: string) {
	const start = html.indexOf('data-testid="connect-credential-other-kinds"')
	return start === -1 ? null : html.slice(start, html.indexOf('</details>'))
}

test('a suggested kind shows only itself and tucks the other kinds into a closed disclosure', async () => {
	const html = await renderChooser('kind=secret&name=API_KEY')
	const others = disclosure(html)

	expect(html).toContain('Suggested by the link.')
	expect(others).not.toBeNull()
	expect(others).not.toContain(' open=""')
	expect(others).toContain('<summary>Use a different kind</summary>')
	for (const kind of ['oauth', 'mcp', 'url', 'login', 'signing']) {
		expect(others).toContain(`data-testid="credential-kind-${kind}"`)
	}
	expect(others).not.toContain('data-testid="credential-kind-secret"')
	expect(html.match(/data-testid="credential-kind-secret"/g)).toHaveLength(1)
	expect(html).toMatch(
		/aria-current="true"[^>]*data-testid="credential-kind-secret"/,
	)
	expect(others).toContain(
		'href="/@acme/-/credentials/new?kind=oauth&amp;name=API_KEY"',
	)
})

test('without a kind in the link every kind is listed with no disclosure', async () => {
	const html = await renderChooser('name=API_KEY')

	expect(disclosure(html)).toBeNull()
	expect(html).toContain('A key fits most credentials.')
	for (const kind of ['secret', 'oauth', 'mcp', 'url', 'login', 'signing']) {
		expect(html).toContain(`data-testid="credential-kind-${kind}"`)
	}
})

test('a required kind shows only that kind and offers no others', async () => {
	const html = await renderChooser('kind=url&kindMode=required')

	expect(disclosure(html)).toBeNull()
	expect(html).toContain('This link asks for a URL credential.')
	expect(html).toContain('data-testid="credential-kind-url"')
	expect(html).not.toContain('data-testid="credential-kind-secret"')
})
