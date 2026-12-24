import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { renderStatusCallout } from './connect-oauth-sections.tsx'
import {
	connectOauthErrorStatus,
	readConnectOauthCallback,
} from './connect-oauth-shared.ts'

function readStatus(query: string) {
	const callback = readConnectOauthCallback(query)
	if (callback.kind !== 'error')
		throw new Error('Expected OAuth error callback')
	return connectOauthErrorStatus(callback)
}

test.each([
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
