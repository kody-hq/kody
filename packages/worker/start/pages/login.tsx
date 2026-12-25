/** @jsxImportSource @emotion/react */
import { Button } from '../components/button.tsx'
import { uiState, sendUiEvent } from '#client/ui-actor.ts'
import {
	useCallback,
	useId,
	useRef,
	useState,
	type CSSProperties,
	type FormEvent,
} from 'react'
import { useActor } from '@xstate/react'
import { loginState, type AuthFormState } from '#client/routes/login-state.ts'
import type { LifecycleStateOf } from '@kody-internal/shared/state-machine.ts'
import { useServerFn } from '@tanstack/react-start'
import { getHandleFormatError } from '@kody-internal/shared/handle-rules.ts'
import { validateAuthFormFields } from '#client/auth-form-validation.ts'
import { buildAuthLink } from '#client/auth-links.ts'
import { fathomEventNames, trackFathomEvent } from '#client/fathom-events.ts'
import {
	emptyPublicFormProtection,
	readPublicFormProtection,
	renderLoginTurnstile,
	type LoginTurnstileStatus,
} from '#client/public-form-protection.ts'
import { resolvePasswordAuthRedirect } from '#client/routes/resolve-password-auth-redirect.ts'
import {
	authenticateWebsite as authenticateWebsiteFn,
	webauthnAuthenticationOptions as webauthnAuthenticationOptionsFn,
	webauthnAuthenticationVerify as webauthnAuthenticationVerifyFn,
} from '#start/server/auth-mutations'
import { buildOauthLoginErrorAgentPrompt } from '#universal/error-agent-prompt-presets.ts'
import { withAccountCreatedQuery } from '#universal/fathom-events.ts'
import { getOauthLoginErrorMessage } from '#universal/oauth-login-errors.ts'
import {
	authFormErrorMessage,
	isCompletedAccountCode,
} from '#universal/auth-form-errors.ts'
import { packageAppDeviceSignInTarget } from '#universal/package-app-oauth-paths.ts'
import { normalizeRedirectTo } from '#universal/safe-redirect.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import type { CSSObject } from '@emotion/react'
import { signupConfirmSubmitAgainMessage } from '@kody-internal/shared/handle-permanence.ts'
import {
	startAuthentication,
	WebAuthnAbortService,
} from '@simplewebauthn/browser'
import { AuthFormFallback } from '../components/auth-form-fallback.tsx'
import { AuthLayout } from '../components/auth-layout.tsx'
import {
	AccountDeviceSignInOption,
	DeviceSignInOption,
	HumanCheckHelp,
} from '../components/device-sign-in-option.tsx'
import { ErrorAgentPromptButton } from '../components/error-agent-prompt-button.tsx'
import { ProviderIcon } from '../components/provider-icons.tsx'
import { SiteLink } from '../components/site-link.tsx'
import { useHydrated } from '../components/use-hydrated.ts'
import { useSocialSignIn, type PublicAuthConfig } from '../social-sign-in.ts'
import type { AccountPickerData } from '#universal/account-switching.ts'
import {
	cancelAddAccount,
	startAddAccount,
} from '#start/server/browser-account-switch'
import {
	ContinueBrowserAccounts,
	PickerButton,
} from '../components/account-picker.tsx'
import { navigateAfterAccountChange } from '../account-change.ts'
import { useUsernameAvailability } from '../components/username-choice-field.tsx'
import { AuthForm, formMessageCss } from './login-sections.tsx'
import { RestartAccountAdd } from '../components/restart-account-add.tsx'
/**
 * Display status for `/login` and `/signup`. `confirming` (username
 * permanence) is a `login.form` machine state; the page shows it as idle plus
 * a message from `CONFIRM_USERNAME`.
 */
export type AuthStatus = Exclude<
	LifecycleStateOf<typeof loginState>,
	'confirming'
>
function buildAuthPath(mode: 'login' | 'signup', redirectTo: string | null) {
	return buildAuthLink(mode === 'signup' ? '/signup' : '/login', redirectTo)
}
/** Password, provider, and passkey sign-in/sign-up. Uses `login.form`. */
export function LoginPage({
	mode,
	currentHref,
	authConfig,
	adding = false,
	addExpectedActor = null,
	continueAccounts = null,
}: {
	mode: 'login' | 'signup'
	currentHref: string
	authConfig: PublicAuthConfig
	adding?: boolean
	addExpectedActor?: string | null
	continueAccounts?: AccountPickerData | null
}) {
	const startSocialSignIn = useSocialSignIn()
	const cancelAdd = useServerFn(cancelAddAccount)
	const startAdd = useServerFn(startAddAccount)
	const [requiresRestart, setRequiresRestart] = useState(
		Boolean(addExpectedActor && !adding),
	)
	const isAdding = addExpectedActor !== null
	const [restartPending, setRestartPending] = useState(false)
	const [restartError, setRestartError] = useState<string | null>(null)
	const leaveAdd = async () => {
		const result = await cancelAdd()
		window.location.assign(result.location)
	}
	const authenticateWebsite = useServerFn(authenticateWebsiteFn)
	const webauthnAuthenticationOptions = useServerFn(
		webauthnAuthenticationOptionsFn,
	)
	const webauthnAuthenticationVerify = useServerFn(
		webauthnAuthenticationVerifyFn,
	)
	const hydrated = useHydrated()
	const [flowSnapshot, , flowActor] = useActor(loginState)
	const flow = uiState<AuthFormState>(flowSnapshot)
	const transition = useCallback(
		(event: Parameters<typeof flowActor.send>[0]) =>
			sendUiEvent(flowActor, event),
		[flowActor],
	)
	const getFlow = useCallback(
		() => uiState<AuthFormState>(flowActor.getSnapshot()),
		[flowActor],
	)
	const status = flow.status === 'confirming' ? 'idle' : flow.status
	// The `formError` query from a plain HTML post stays until the next edit.
	const [formErrorDismissed, setFormErrorDismissed] = useState(false)
	const [providerError, setProviderError] = useState<string | null>(null)
	const [signupUsername, setSignupUsername] = useState('')
	const [signupEmail, setSignupEmail] = useState('')
	const usernameAvailability = useUsernameAvailability(
		mode === 'signup' ? signupUsername : '',
	)
	const [confirmedUsername, setConfirmedUsername] = useState<string | null>(
		null,
	)
	const signupUsernameUnavailable =
		mode === 'signup' &&
		(usernameAvailability.status === 'taken' ||
			usernameAvailability.status === 'reserved' ||
			usernameAvailability.status === 'invalid')
	const isConfirmingSignup =
		mode === 'signup' &&
		!signupUsernameUnavailable &&
		confirmedUsername !== null &&
		confirmedUsername === signupUsername.trim().toLowerCase()
	const message =
		flow.status === 'confirming' && signupUsernameUnavailable
			? null
			: 'message' in flow
				? flow.message
				: null
	const handleId = useId()
	const lifecycle = useRef<AbortController | null>(null)
	const signupStartedTracked = useRef(false)
	const { providers: authProviders, turnstileSiteKey } = authConfig
	const turnstileAttempt = useRef<AbortController | null>(null)
	const turnstileContainer = useRef<HTMLDivElement | null>(null)
	const [turnstileStatus, setTurnstileStatus] = useState<
		'loading' | LoginTurnstileStatus
	>('loading')
	const startTurnstile = useCallback(
		(node: HTMLDivElement) => {
			if (!turnstileSiteKey) return
			turnstileAttempt.current?.abort()
			const attempt = new AbortController()
			turnstileAttempt.current = attempt
			setTurnstileStatus('loading')
			void renderLoginTurnstile(
				node,
				turnstileSiteKey,
				attempt.signal,
				setTurnstileStatus,
			)
		},
		[turnstileSiteKey],
	)
	const trackTurnstile = useCallback(
		(node: HTMLDivElement | null) => {
			if (!node) return
			turnstileContainer.current = node
			startTurnstile(node)
			return () => {
				turnstileAttempt.current?.abort()
				turnstileContainer.current = null
			}
		},
		[startTurnstile],
	)
	const searchParams = new URL(currentHref, 'https://kody.local').searchParams
	const indexParam = searchParams.get('index')
	const addIndex =
		indexParam !== null && /^\d+$/.test(indexParam)
			? Number(indexParam)
			: undefined
	const redirectTo = normalizeRedirectTo(searchParams.get('redirectTo'))
	const trackLifecycle = useCallback(
		(node: HTMLDivElement | null) => {
			if (!node) return
			const controller = new AbortController()
			lifecycle.current = controller
			if (mode === 'signup' && !signupStartedTracked.current) {
				signupStartedTracked.current = trackFathomEvent(
					fathomEventNames.signupStarted,
				)
			}
			return () => {
				controller.abort()
				WebAuthnAbortService.cancelCeremony()
			}
		},
		// oxlint-disable-next-line react/exhaustive-deps -- restart the lifecycle on each auth navigation
		[mode, currentHref],
	)
	function sendFormEvent(event: Parameters<typeof flowActor.send>[0]) {
		if (lifecycle.current?.signal.aborted) return false
		const accepted = transition(event)
		return accepted
	}

	/**
	 * Report a failure that came back from the server. The challenge token the
	 * request carried is spent (Turnstile tokens are single-use), and the form
	 * stays mounted for another try, so it needs a fresh one. Validation feedback
	 * still covers client-side validation, where nothing was sent and the
	 * token the user already solved is still good.
	 */
	function setSubmitError(nextMessage: string) {
		if (lifecycle.current?.signal.aborted) return
		if (turnstileStatus === 'ready' && turnstileContainer.current) {
			startTurnstile(turnstileContainer.current)
		}
		if (addExpectedActor) setRequiresRestart(true)
		sendFormEvent({ type: 'RESPONSE_ERROR', data: { message: nextMessage } })
	}

	async function restartAdd() {
		if (!addExpectedActor || restartPending) return
		setRestartPending(true)
		setRestartError(null)
		try {
			await startAdd({
				data: { expectedActor: addExpectedActor, index: addIndex },
			})
			setRequiresRestart(false)
			setFormErrorDismissed(true)
			setProviderError(null)
			sendFormEvent({ type: 'RESET', data: {} })
		} catch {
			setRestartError(
				'Unable to restart Add account. Return to your account and try again.',
			)
		} finally {
			setRestartPending(false)
		}
	}

	function clearFieldError() {
		if (status === 'error') sendFormEvent({ type: 'RESET', data: {} })
	}

	async function handleSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		if (requiresRestart) return
		if (getFlow().status === 'submitting') return
		setProviderError(null)
		setFormErrorDismissed(true)
		if (!(event.currentTarget instanceof HTMLFormElement)) return
		const form = event.currentTarget

		const formData = new FormData(form)
		const email = String(formData.get('email') ?? '').trim()
		const password = String(formData.get('password') ?? '')
		const username =
			mode === 'signup' ? String(formData.get('username') ?? '').trim() : ''
		const rememberMe = mode === 'login' && formData.get('rememberMe') === 'on'
		const marketingEmailOptIn = formData.get('marketingEmailOptIn') === 'on'
		const protection = readPublicFormProtection(formData, form)

		const clientValidation = validateAuthFormFields({
			mode,
			email,
			password,
			username,
		})
		if (clientValidation) {
			sendFormEvent({
				type: 'VALIDATION_ERROR',
				data: { message: clientValidation.message },
			})
			return
		}
		if (turnstileSiteKey && !protection.turnstileToken) {
			if (turnstileStatus === 'ready' && turnstileContainer.current) {
				startTurnstile(turnstileContainer.current)
			}
			return
		}

		if (mode === 'signup') {
			if (
				usernameAvailability.status === 'taken' ||
				usernameAvailability.status === 'reserved' ||
				usernameAvailability.status === 'invalid'
			) {
				sendFormEvent({
					type: 'VALIDATION_ERROR',
					data: {
						message:
							usernameAvailability.reason ?? 'That username cannot be used.',
					},
				})
				return
			}
			if (confirmedUsername !== username.toLowerCase()) {
				setConfirmedUsername(username.toLowerCase())
				setSignupUsername(username)
				sendFormEvent({
					type: 'CONFIRM_USERNAME',
					data: {
						message: signupConfirmSubmitAgainMessage,
					},
				})
				return
			}
			if (usernameAvailability.status === 'checking') {
				sendFormEvent({
					type: 'VALIDATION_ERROR',
					data: { message: 'Wait for the availability check to finish.' },
				})
				return
			}
		}

		if (!sendFormEvent({ type: 'SUBMIT', data: {} })) return

		try {
			const payload = await authenticateWebsite({
				signal: lifecycle.current?.signal,
				data: {
					email,
					password,
					mode,
					rememberMe,
					...(isAdding ? { addAccount: true } : {}),
					...protection,
					...(mode === 'signup'
						? {
								username,
								marketingEmailOptIn,
								redirectTo: redirectTo,
							}
						: {}),
				},
			})
			if (!payload) return
			if (lifecycle.current?.signal.aborted) return

			if (!payload.successful) {
				if (payload.code === 'account_created_sign_in') {
					const params = new URLSearchParams({
						intent: 'add-account',
						formError: 'account_created_sign_in',
					})
					if (redirectTo) params.set('redirectTo', redirectTo)
					if (addIndex !== undefined) params.set('index', String(addIndex))
					window.location.assign(`/login?${params}`)
					return
				}
				const errorMessage =
					typeof payload?.error === 'string'
						? payload.error
						: 'Unable to authenticate.'
				setSubmitError(errorMessage)
				return
			}

			if (mode === 'signup') {
				const tracked = trackFathomEvent(fathomEventNames.accountCreated)
				if (typeof window !== 'undefined') {
					const destination = resolvePasswordAuthRedirect({
						mode,
						requiresTwoFactor: payload?.requiresTwoFactor === true,
						accountRestoreRequired: payload?.accountRestoreRequired === true,
						emailVerificationRequired:
							payload?.emailVerificationRequired === true,
						redirectTo: redirectTo,
					})
					window.location.assign(
						tracked ? destination : withAccountCreatedQuery(destination),
					)
				}
				return
			}

			if (typeof window !== 'undefined') {
				const destination = resolvePasswordAuthRedirect({
					mode,
					requiresTwoFactor: payload?.requiresTwoFactor === true,
					accountRestoreRequired: payload?.accountRestoreRequired === true,
					emailVerificationRequired:
						payload?.emailVerificationRequired === true,
					redirectTo: redirectTo,
				})
				if (isAdding && payload?.requiresTwoFactor === true) {
					// Adding keeps the current account until verification succeeds.
					const verifyPath = new URL(destination, window.location.origin)
					if (addIndex !== undefined)
						verifyPath.searchParams.set('index', String(addIndex))
					window.location.assign(verifyPath.pathname + verifyPath.search)
				} else {
					navigateAfterAccountChange(destination, isAdding ? 'all' : 'apps')
				}
			}
		} catch {
			setSubmitError('Network error. Please try again.')
		}
	}

	async function handleProviderSignIn(providerId: string) {
		if (requiresRestart) return
		if (!sendFormEvent({ type: 'SUBMIT', data: {} })) return
		setProviderError(null)
		function reportProviderError(errorMessage: string) {
			if (!sendFormEvent({ type: 'CANCEL', data: {} })) return
			if (isAdding) setRequiresRestart(true)
			setProviderError(errorMessage)
		}
		try {
			const errorMessage = await startSocialSignIn(providerId, redirectTo, {
				signal: lifecycle.current?.signal,
				addAccount: isAdding,
				reauthIndex: addIndex,
			})
			if (errorMessage) {
				reportProviderError(errorMessage)
			}
			// On success the browser is navigating to the provider; leave the
			// submitting state in place.
		} catch {
			reportProviderError('Network error. Please try again.')
		}
	}

	async function handlePasskeySignIn() {
		if (requiresRestart) return
		if (!sendFormEvent({ type: 'SUBMIT', data: {} })) return
		setProviderError(null)

		try {
			const optionsPayload = await webauthnAuthenticationOptions({ data: {} })
			if (!optionsPayload) return
			if (
				!optionsPayload.successful ||
				optionsPayload?.ok !== true ||
				!optionsPayload.options
			) {
				sendFormEvent({
					type: 'RESPONSE_ERROR',
					data: { message: 'Unable to start passkey sign-in.' },
				})
				return
			}

			let authenticationResponse
			try {
				authenticationResponse = await startAuthentication({
					optionsJSON: optionsPayload.options,
				})
			} catch {
				if (isAdding) await leaveAdd()
				sendFormEvent({ type: 'CANCEL', data: {} })
				return
			}

			if (lifecycle.current?.signal.aborted) return
			const rememberMeInput = document.querySelector('input[name="rememberMe"]')
			const rememberMe =
				rememberMeInput instanceof HTMLInputElement && rememberMeInput.checked
			const authForm = document.querySelector<HTMLFormElement>(
				'form[data-public-auth-form]',
			)
			const protection = authForm
				? readPublicFormProtection(new FormData(authForm), authForm)
				: emptyPublicFormProtection()

			const verificationPayload = await webauthnAuthenticationVerify({
				data: {
					response: authenticationResponse,
					rememberMe,
					...(isAdding ? { addAccount: true } : {}),
					...protection,
				},
			})
			if (lifecycle.current?.signal.aborted) return
			if (!verificationPayload) return
			if (!verificationPayload.successful || verificationPayload?.ok !== true) {
				const errorMessage =
					typeof verificationPayload?.error === 'string'
						? verificationPayload.error
						: 'Passkey sign-in failed.'
				setSubmitError(errorMessage)
				return
			}

			navigateAfterAccountChange(
				resolvePasswordAuthRedirect({
					mode: 'login',
					requiresTwoFactor: verificationPayload.requiresTwoFactor === true,
					accountRestoreRequired:
						verificationPayload.accountRestoreRequired === true,
					redirectTo: redirectTo,
				}),
				isAdding ? 'all' : 'apps',
			)
		} catch {
			setSubmitError('Network error. Please try again.')
		}
	}

	const oauthErrorMessage =
		!formErrorDismissed && !message && status === 'idle'
			? getOauthLoginErrorMessage(searchParams.get('oauthError'))
			: null
	// Set after a plain HTML form post (no page JavaScript) bounced back here.
	// Offered whenever the sign-in resumes a package app, whatever the
	// browser: it is the way in when the human check cannot run (ADR 0094).
	const deviceSignInTarget =
		!isAdding && !isSignupMode(mode)
			? packageAppDeviceSignInTarget(redirectTo)
			: null
	// Any other sign-in can approve this browser for the full Kody account
	// from a device that is already signed in.
	const accountDeviceSignIn =
		!isAdding && !isSignupMode(mode) && !deviceSignInTarget
	const deviceSignIn = Boolean(deviceSignInTarget) || accountDeviceSignIn
	const formError = searchParams.get('formError')
	const formMessage =
		!formErrorDismissed && !message && status === 'idle'
			? authFormErrorMessage(formError, {
					deviceSignIn,
				})
			: null
	const isSignup = mode === 'signup'
	const accountNotice =
		!isSignup && isCompletedAccountCode(formError) ? formMessage : null
	const formErrorMessage = accountNotice ? null : formMessage
	const isSubmitting = status === 'submitting'
	const title = addExpectedActor
		? 'Add account'
		: isSignup
			? 'Create your account'
			: 'Welcome back'
	const description = isSignup
		? 'Create an account and start building automations you own.'
		: 'Sign in to pick up where you left off.'
	const submitLabel = isSignup
		? isConfirmingSignup
			? 'Yes, create account'
			: 'Create account'
		: 'Sign in'
	const submitBusyLabel = isSignup ? 'Creating account…' : 'Signing in…'
	const showSocial = authProviders.length > 0

	// Another tab changed accounts after this action succeeded. Ask before
	// starting Add account for the person who is signed in now.
	if (accountNotice && requiresRestart && addExpectedActor) {
		return (
			<AuthLayout
				ref={trackLifecycle}
				title={title}
				description={accountNotice}
				visitor="returning"
			>
				{restartError ? (
					<p role="alert" data-tone="error" css={formMessageCss}>
						{restartError}
					</p>
				) : null}
				<RestartAccountAdd
					visible
					completed
					disabled={!hydrated || restartPending}
					onClick={() => void restartAdd()}
				/>
				<Button
					type="button"
					variant="secondary"
					size="lg"
					disabled={!hydrated || restartPending}
					onClick={() => void leaveAdd()}
				>
					Cancel
				</Button>
			</AuthLayout>
		)
	}

	return (
		<AuthLayout
			ref={trackLifecycle}
			title={title}
			description={accountNotice ?? description}
			visitor={isSignup ? 'new' : 'returning'}
		>
			{providerError ? (
				<p aria-live="polite" data-tone="error" css={formMessageCss}>
					{providerError}
				</p>
			) : oauthErrorMessage ? (
				<>
					<p aria-live="polite" data-tone="error" css={formMessageCss}>
						{oauthErrorMessage}
					</p>
					{!isAdding ? (
						<ErrorAgentPromptButton
							prompt={buildOauthLoginErrorAgentPrompt({
								errorCode: searchParams.get('oauthError') ?? 'provider-error',
								errorMessage: oauthErrorMessage,
							})}
						/>
					) : null}
				</>
			) : null}

			{continueAccounts ? (
				<ContinueBrowserAccounts
					picker={continueAccounts}
					redirectTo={redirectTo}
				/>
			) : null}
			<AuthForm
				handleId={handleId}
				turnstileSiteKey={turnstileSiteKey}
				onTurnstileMount={trackTurnstile}
				turnstileStatus={turnstileStatus}
				deviceSignIn={deviceSignIn}
				onRetryTurnstile={() => {
					if (turnstileContainer.current) {
						startTurnstile(turnstileContainer.current)
					}
				}}
				status={restartError || formErrorMessage ? 'error' : status}
				message={restartError ?? message ?? formErrorMessage}
				reserveMessageLines={isAdding ? 3 : isSignup ? 1 : 0}
				isSubmitting={isSubmitting}
				requiresRestart={requiresRestart}
				isInteractive={hydrated}
				isSignup={isSignup}
				signupUsername={signupUsername}
				signupEmail={signupEmail}
				usernameConfirming={isConfirmingSignup}
				onSignupEmailInput={setSignupEmail}
				onSignupUsernameInput={(value) => {
					setSignupUsername(value)
					setConfirmedUsername(null)
					// Format errors stay in UsernameChoiceField; keep the form
					// message for submit / confirm copy only.
					sendFormEvent({ type: 'RESET', data: {} })
				}}
				submitLabel={submitLabel}
				submitBusyLabel={submitBusyLabel}
				onSubmit={handleSubmit}
				onPasskeySignIn={handlePasskeySignIn}
				onFieldEdit={() => {
					setProviderError(null)
					if (requiresRestart) return
					setFormErrorDismissed(true)
					if (mode === 'signup' && getHandleFormatError(signupUsername)) return
					clearFieldError()
				}}
			/>
			{addExpectedActor ? (
				<RestartAccountAdd
					visible={requiresRestart}
					disabled={!hydrated || restartPending}
					onClick={() => void restartAdd()}
				/>
			) : null}

			{turnstileSiteKey ? <HumanCheckHelp deviceSignIn={deviceSignIn} /> : null}

			{showSocial ? (
				<>
					<div
						data-rise
						style={{ '--rise': '3' } as CSSProperties}
						role="separator"
						aria-label="or continue with"
						css={authDividerCss}
					>
						<span>or continue with</span>
					</div>
					<div
						data-rise
						style={{ '--rise': '4' } as CSSProperties}
						css={authOauthCss}
					>
						{authProviders.map((provider) => (
							<Button
								key={provider.id}
								type="button"
								disabled={requiresRestart || !hydrated || isSubmitting}
								aria-label={`Continue with ${provider.label}`}
								data-testid={`social-sign-in-${provider.id}`}
								variant="secondary"
								size="lg"
								css={oauthButtonCss}
								onClick={() => handleProviderSignIn(provider.id)}
							>
								<ProviderIcon providerId={provider.id} size="1.4rem" />
							</Button>
						))}
					</div>
				</>
			) : null}

			{deviceSignInTarget ? (
				<DeviceSignInOption target={deviceSignInTarget} rise={4} />
			) : accountDeviceSignIn ? (
				<AccountDeviceSignInOption redirectTo={redirectTo} rise={4} />
			) : null}

			<AuthFormFallback
				turnstileSiteKey={turnstileSiteKey}
				note={
					isSignup
						? 'JavaScript is off. Creating an account needs JavaScript. If you already have an account, sign in instead.'
						: turnstileSiteKey
							? deviceSignIn
								? 'JavaScript is off. Email and password sign-in needs a quick human check that uses JavaScript, so use Sign in with another device, or turn JavaScript on.'
								: 'JavaScript is off. Email and password sign-in needs a quick human check that uses JavaScript, so turn JavaScript on to sign in.'
							: deviceSignIn
								? 'JavaScript is off. Sign in with your email and password, or use Sign in with another device. Passkeys and social sign-in need JavaScript.'
								: 'JavaScript is off. Sign in with your email and password. Passkeys and social sign-in need JavaScript.'
				}
			/>

			<footer
				data-rise
				style={{ '--rise': '5' } as CSSProperties}
				css={authFootCss}
			>
				{addExpectedActor ? (
					<>
						<SiteLink
							href={`${isSignup ? '/login' : '/signup'}?intent=add-account${addIndex === undefined ? '' : `&index=${addIndex}`}`}
						>
							{isSignup ? 'Sign in' : 'Create an account'}
						</SiteLink>
						<PickerButton onClick={() => void leaveAdd()}>Cancel</PickerButton>
					</>
				) : isSignup ? (
					<p>
						Already have an account?{' '}
						<SiteLink href={buildAuthPath('login', redirectTo)}>
							Sign in
						</SiteLink>
						.
					</p>
				) : (
					<p>
						New here?{' '}
						<SiteLink href={buildAuthPath('signup', redirectTo)}>
							Create an account
						</SiteLink>
						.
					</p>
				)}
				<p css={authLegalCss}>
					<SiteLink href="/privacy">Privacy</SiteLink>
					<SiteLink href="/terms">Terms</SiteLink>
				</p>
			</footer>
		</AuthLayout>
	)
}

function isSignupMode(mode: 'login' | 'signup') {
	return mode === 'signup'
}

const authDividerCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.md,
	color: colors.textMuted,
	fontSize: '0.88rem',
	'&::before': {
		content: '""',
		flex: 1,
		height: '1px',
		background: colors.border,
	},
	'&::after': {
		content: '""',
		flex: 1,
		height: '1px',
		background: colors.border,
	},
}

const authOauthCss: CSSObject = {
	display: 'flex',
	justifyContent: 'center',
	flexWrap: 'wrap' as const,
	gap: spacing.sm,
}

const oauthButtonCss: CSSObject = {
	flex: '0 0 auto',
	width: '3rem',
	height: '3rem',
	minWidth: '3rem',
	padding: 0,
	'& svg': {
		display: 'block',
		flexShrink: 0,
	},
}

const authFootCss: CSSObject = {
	borderTop: `1px solid ${colors.border}`,
	paddingTop: spacing.lg,
	display: 'grid',
	gap: spacing.sm,
	'& p': {
		margin: 0,
		fontSize: '0.95rem',
		color: colors.textMuted,
		textAlign: 'center' as const,
		marginInline: 'auto',
	},
	'& a': {
		color: colors.primaryText,
		textDecorationThickness: '1.5px',
		textUnderlineOffset: '3px',
	},
	'& a:hover': { color: colors.text },
}

const authLegalCss: CSSObject = {
	display: 'flex',
	justifyContent: 'center',
	gap: spacing.md,
	fontSize: '0.85rem',
	'& a': {
		color: colors.textMuted,
		textDecoration: 'none',
	},
	'& a:hover': { textDecoration: 'underline', color: colors.text },
}
