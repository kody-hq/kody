import { expect, test } from 'vitest'
import {
	accountChangeReturnTo,
	defaultPostVerificationRedirect,
	normalizeRedirectTo,
	oauthAuthorizeRequiresFreshAuth,
	resolvePostAuthLandingPath,
	resolvePostVerificationRedirect,
	resolveVerifyEmailSuccessCta,
	stripLoginFromAuthorizePrompt,
} from '#universal/safe-redirect.ts'

test('normalizeRedirectTo accepts same-origin paths and rejects open redirects', () => {
	expect(normalizeRedirectTo('/oauth/authorize?client_id=1')).toBe(
		'/oauth/authorize?client_id=1',
	)
	expect(normalizeRedirectTo('/account#security')).toBe('/account#security')
	expect(normalizeRedirectTo('/path%20with%20spaces')).toBe(
		'/path%20with%20spaces',
	)
	expect(normalizeRedirectTo('/%2f%2fevil.example')).toBe('/%2f%2fevil.example')

	for (const rejected of [
		'https://evil.example',
		'//evil.example',
		'/\\evil.example',
		'/%5cevil.example',
		'/\tevil.example',
		'/evil\n.example',
		'/%00evil',
		'/%0aevil',
		null,
		'',
	]) {
		expect(normalizeRedirectTo(rejected)).toBeNull()
	}
})

test('identifies OAuth resumes that require authentication instead of a saved session', () => {
	for (const path of [
		'/oauth/authorize?prompt=consent+login',
		'/oauth/authorize?max_age=0',
		'/oauth/authorize?max_age=300',
		'/prefix/../oauth/authorize/?prompt=login',
	]) {
		expect(oauthAuthorizeRequiresFreshAuth(path), path).toBe(true)
	}
	for (const path of [
		'/account?prompt=login',
		'/oauth/authorize?prompt=consent',
		'https://other.test/oauth/authorize?prompt=login',
		null,
	]) {
		expect(oauthAuthorizeRequiresFreshAuth(path), String(path)).toBe(false)
	}
})

test('stripLoginFromAuthorizePrompt drops login and id_token_hint from resumes', () => {
	expect(
		stripLoginFromAuthorizePrompt(
			'https://kody.codes/oauth/authorize?client_id=c&prompt=login',
		),
	).toBe('https://kody.codes/oauth/authorize?client_id=c')
	expect(
		stripLoginFromAuthorizePrompt(
			'/oauth/authorize?prompt=login%20consent&state=s',
		),
	).toBe('/oauth/authorize?prompt=consent&state=s')
	expect(stripLoginFromAuthorizePrompt('/oauth/authorize?prompt=consent')).toBe(
		'/oauth/authorize?prompt=consent',
	)
	expect(
		stripLoginFromAuthorizePrompt(
			'/oauth/authorize?client_id=c&id_token_hint=eyJ.stale&prompt=login',
		),
	).toBe('/oauth/authorize?client_id=c')
})

test('resolvePostAuthLandingPath strips prompt=login and id_token_hint for authorize', () => {
	expect(
		resolvePostAuthLandingPath(
			'/oauth/authorize?client_id=c&prompt=login&state=s',
		),
	).toBe('/oauth/authorize?client_id=c&state=s')
	expect(
		resolvePostAuthLandingPath(
			'/oauth/authorize?client_id=c&id_token_hint=eyJ.stale&state=s',
		),
	).toBe('/oauth/authorize?client_id=c&state=s')
	expect(resolvePostAuthLandingPath('/account')).toBe('/account')
	expect(resolvePostAuthLandingPath('https://evil.example')).toBeNull()
})

test('post-verification redirect and success CTA preserve safe targets', () => {
	const oauthResume = '/oauth/authorize?client_id=demo&state=abc'

	expect(resolvePostVerificationRedirect(null)).toBe(
		defaultPostVerificationRedirect,
	)
	expect(resolvePostVerificationRedirect(oauthResume)).toBe(oauthResume)
	expect(
		resolvePostVerificationRedirect(
			'/oauth/authorize?client_id=demo&prompt=login',
		),
	).toBe('/oauth/authorize?client_id=demo')
	expect(resolvePostVerificationRedirect('https://evil.example')).toBe(
		defaultPostVerificationRedirect,
	)

	expect(resolveVerifyEmailSuccessCta(oauthResume)).toMatchObject({
		href: oauthResume,
	})
	expect(resolveVerifyEmailSuccessCta(null)).toMatchObject({
		href: defaultPostVerificationRedirect,
	})
	expect(resolveVerifyEmailSuccessCta('/account')).toMatchObject({
		href: '/account',
	})
	expect(resolveVerifyEmailSuccessCta('https://evil.example')).toMatchObject({
		href: defaultPostVerificationRedirect,
	})
})

test('account switches return only to desktop sign-in or a direct invite page', () => {
	const token = 'a'.repeat(64)
	expect(accountChangeReturnTo('/desktop/login?callback=x')).toBe(
		'/desktop/login?callback=x',
	)
	expect(accountChangeReturnTo(`/invites/${token}`)).toBe(`/invites/${token}`)
	expect(accountChangeReturnTo(`/invites/${token}/extra`)).toBeNull()
	expect(accountChangeReturnTo('/invites/short')).toBeNull()
	expect(accountChangeReturnTo('/oauth/authorize?client_id=1')).toBeNull()
	expect(accountChangeReturnTo('/account')).toBeNull()
	expect(
		accountChangeReturnTo(`https://evil.example/invites/${token}`),
	).toBeNull()
	expect(accountChangeReturnTo(null)).toBeNull()
})
