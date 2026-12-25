import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { readConnectOauthCallback } from '#universal/oauth-connect.ts'
import { renderStatusCallout } from './connect-oauth-sections.tsx'
import { connectOauthErrorStatus } from './connect-oauth-shared.ts'

function readStatus(query: string) {
	const callback = readConnectOauthCallback(new URLSearchParams(query))
	if (callback.kind !== 'error')
		throw new Error('Expected OAuth error callback')
	return connectOauthErrorStatus(callback)
}

test.each([
	'?success=0',
	'?error=user_denied',
	'?error=access_denied',
	'?error=access_denied&error_description=The+user+denied+the+request.',
])(
	'canceling authorization displays a neutral status without a troubleshooting prompt (%s)',
	(query) => {
		const status = readStatus(query)
		const markup = renderToStaticMarkup(
			renderStatusCallout({ ...status, currentStep: 'connect' }),
		)
		expect(markup).toContain('role="status"')
		expect(markup).toContain('Access wasn’t granted')
		expect(markup).not.toContain('role="alert"')
		expect(markup).not.toContain('<button')
	},
)

test('provider errors and administrative denials retain their explanations', () => {
	expect(
		readStatus(
			'?error=access_denied&error_description=Admin+approval+required',
		),
	).toEqual({
		statusTone: 'error',
		statusMessage: 'Admin approval required',
	})
	expect(readStatus('?error=invalid_scope')).toEqual({
		statusTone: 'error',
		statusMessage: 'OAuth error: invalid_scope',
	})
})

test('an explicit failure takes precedence over a code and preserves any provider error', () => {
	expect(readStatus('?success=0&code=ignored')).toMatchObject({
		statusTone: 'warn',
	})
	expect(readStatus('?success=0&error=invalid_scope')).toMatchObject({
		statusTone: 'error',
		statusMessage: 'OAuth error: invalid_scope',
	})
	expect(
		readConnectOauthCallback(
			new URLSearchParams('success=1&code=returned&state=nonce'),
		),
	).toEqual({ kind: 'success', code: 'returned', state: 'nonce' })
})
