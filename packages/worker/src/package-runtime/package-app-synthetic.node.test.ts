import { expect, test } from 'vitest'
import {
	applyTrustedPackageAppDispatch,
	createPackageCodeRequest,
} from '#worker/package-runtime/package-app-serve.ts'
import {
	packageAppSyntheticHeaderName,
	packageAppSyntheticHeaderValue,
} from '#worker/package-runtime/package-app-synthetic.ts'

test('createPackageCodeRequest strips Kody-Synthetic from real inbound traffic', () => {
	const inbound = createPackageCodeRequest(
		new Request('https://apps.example.com/@kody/packages/demo/api', {
			headers: {
				[packageAppSyntheticHeaderName]: packageAppSyntheticHeaderValue,
				'X-Kody-Connector-Session-Key': 'internal',
				Cookie: 'kody_session=owner',
			},
		}),
	)

	expect(inbound.headers.get(packageAppSyntheticHeaderName)).toBeNull()
	expect(inbound.headers.get('X-Kody-Connector-Session-Key')).toBeNull()
	expect(inbound.headers.get('Cookie')).toBeNull()
})

test('trusted synthetic dispatch exposes Kody-Synthetic only after platform opt-in', () => {
	const inbound = new Request(
		'https://apps.example.com/@kody/packages/demo/probe',
		{
			headers: {
				[packageAppSyntheticHeaderName]: packageAppSyntheticHeaderValue,
			},
		},
	)

	const stripped = createPackageCodeRequest(
		inbound,
		'https://apps.example.com/probe',
	)
	expect(stripped.headers.get(packageAppSyntheticHeaderName)).toBeNull()

	const trusted = applyTrustedPackageAppDispatch(stripped, { synthetic: true })
	expect(trusted.headers.get(packageAppSyntheticHeaderName)).toBe(
		packageAppSyntheticHeaderValue,
	)
	expect(
		applyTrustedPackageAppDispatch(stripped, undefined).headers.get(
			packageAppSyntheticHeaderName,
		),
	).toBeNull()
})

test('createPackageCodeRequest never follows the app redirects', () => {
	const request = createPackageCodeRequest(
		new Request('https://apps.example.com/demo/save', { method: 'POST' }),
	)
	expect(request.redirect).toBe('manual')
})
