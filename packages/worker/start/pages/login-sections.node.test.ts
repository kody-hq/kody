import { createElement } from 'react'
import { expect, test, vi } from 'vitest'
import { renderStartPage } from '../test-support/render-start-page.ts'
import { AuthForm } from './login-sections.tsx'
import { SignupChooseUsernamePage } from './signup-choose-username.tsx'

function expectSignupConsent(html: string) {
	const form = html.match(/<form\b.*?<\/form>/s)?.[0]
	expect(form).toContain('By creating an account you agree to the')
	expect(form).toMatch(/<a\b[^>]*href="\/terms"[^>]*>Terms of Service<\/a>/)
	expect(form).toContain('and acknowledge the')
	expect(form).toMatch(/<a\b[^>]*href="\/privacy"[^>]*>Privacy Policy<\/a>/)
}

test('social signup shows the linked account notice in the username form', async () => {
	const html = await renderStartPage(
		createElement(SignupChooseUsernamePage, {
			csrf: 'test',
			suggestedUsername: 'new-user',
			email: 'new-user@example.com',
			provider: 'example',
			providerUsername: null,
			displayName: null,
			redirectTo: null,
		}),
		'/signup/choose-username',
	)
	expect(html).toContain('name="username"')
	expectSignupConsent(html)
})

test.each(['loading', 'pending', 'error', 'ready', 'slow'] as const)(
	'protected password sign-in waits for verification: %s',
	async (turnstileStatus) => {
		const html = await renderStartPage(
			createElement(AuthForm, {
				handleId: 'auth',
				turnstileSiteKey: 'site-key',
				turnstileStatus,
				deviceSignIn: true,
				status: 'idle',
				message: null,
				isSubmitting: false,
				isInteractive: true,
				onFieldEdit: vi.fn(),
				isSignup: false,
				signupUsername: '',
				signupEmail: '',
				usernameConfirming: false,
				onSignupUsernameInput: vi.fn(),
				onSignupEmailInput: vi.fn(),
				submitLabel: 'Sign in',
				submitBusyLabel: 'Signing in',
				onSubmit: vi.fn(),
				onPasskeySignIn: vi.fn(),
			}),
		)
		expect(html).toContain('data-sitekey="site-key"')
		const submit = html.match(/<button[^>]*type="submit"[^>]*>/)?.[0]
		expect(submit).toBeDefined()
		expect(submit?.includes('disabled')).toBe(turnstileStatus !== 'ready')
		const retry = html.match(/<button[^>]*>Retry human check<\/button>/)?.[0]
		const canRetry = turnstileStatus === 'error' || turnstileStatus === 'slow'
		expect(retry).toBeDefined()
		expect(retry?.includes('aria-hidden="true"')).toBe(!canRetry)
		expect(retry?.includes('disabled')).toBe(!canRetry)
		const status = html.match(/<p role="status"[^>]*>([^<]*)<\/p>/)?.[1]
		expect(status?.includes('use Sign in with another device')).toBe(canRetry)
		expect(status?.includes('taking longer than usual')).toBe(
			turnstileStatus === 'slow',
		)
	},
)

test.each([true, false])(
	'only signup shows the account notice and optional newsletter checkbox: signup=%s',
	async (isSignup) => {
		const html = await renderStartPage(
			createElement(AuthForm, {
				handleId: 'auth',
				turnstileSiteKey: null,
				status: 'idle',
				message: null,
				isSubmitting: false,
				isInteractive: true,
				onFieldEdit: vi.fn(),
				isSignup,
				signupUsername: '',
				signupEmail: '',
				usernameConfirming: false,
				onSignupUsernameInput: vi.fn(),
				onSignupEmailInput: vi.fn(),
				submitLabel: 'Continue',
				submitBusyLabel: 'Working',
				onSubmit: vi.fn(),
				onPasskeySignIn: vi.fn(),
			}),
		)
		const checkbox = html.match(
			/<input[^>]*name="marketingEmailOptIn"[^>]*>/,
		)?.[0]
		if (isSignup) {
			expectSignupConsent(html)
			expect(checkbox).toContain('type="checkbox"')
			expect(checkbox).not.toContain('checked')
			expect(checkbox).not.toContain('required')
			expect(html).toContain(
				'Send me Kody marketing emails, like What&#x27;s New in Kody',
			)
		} else {
			expect(html).not.toContain('By creating an account')
			expect(checkbox).toBeUndefined()
		}
	},
)

test('AuthForm keeps the visible status slot in flow when reserveMessageLines is set', async () => {
	const reservedHtml = await renderStartPage(
		createElement(AuthForm, {
			handleId: 'auth',
			turnstileSiteKey: null,
			status: 'idle',
			message: null,
			reserveMessageLines: 1,
			isSubmitting: false,
			isInteractive: true,
			onFieldEdit: vi.fn(),
			isSignup: true,
			signupUsername: '',
			signupEmail: '',
			usernameConfirming: false,
			onSignupUsernameInput: vi.fn(),
			onSignupEmailInput: vi.fn(),
			submitLabel: 'Create account',
			submitBusyLabel: 'Creating account…',
			onSubmit: vi.fn(),
			onPasskeySignIn: vi.fn(),
		}),
	)
	const unreservedHtml = await renderStartPage(
		createElement(AuthForm, {
			handleId: 'auth',
			turnstileSiteKey: null,
			status: 'idle',
			message: null,
			reserveMessageLines: 0,
			isSubmitting: false,
			isInteractive: true,
			onFieldEdit: vi.fn(),
			isSignup: false,
			signupUsername: '',
			signupEmail: '',
			usernameConfirming: false,
			onSignupUsernameInput: vi.fn(),
			onSignupEmailInput: vi.fn(),
			submitLabel: 'Sign in',
			submitBusyLabel: 'Signing in…',
			onSubmit: vi.fn(),
			onPasskeySignIn: vi.fn(),
		}),
	)
	const visibleMessagePattern =
		/<p[^>]*aria-hidden="true"[^>]*data-tone="info"[^>]*>/
	const hiddenAttrPattern = /\shidden(?:=""|\s|>)/
	const reservedTag = reservedHtml.match(visibleMessagePattern)?.[0]
	const unreservedTag = unreservedHtml.match(visibleMessagePattern)?.[0]
	expect(reservedTag).toBeDefined()
	expect(reservedTag).not.toMatch(hiddenAttrPattern)
	expect(unreservedTag).toBeDefined()
	expect(unreservedTag).toMatch(hiddenAttrPattern)
})
