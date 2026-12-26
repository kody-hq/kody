/** @jsxImportSource @emotion/react */
import { TextLink } from '../components/text-link.tsx'
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'
import { uiState, uiContext, sendUiEvent } from '#client/ui-actor.ts'
import { useCallback, useState, type FormEvent } from 'react'
import { useActor } from '@xstate/react'
import {
	twoFactorVerifyState,
	type TwoFactorVerifyState,
} from '#client/routes/two-factor-verify-state.ts'
import {
	readPublicFormProtection,
	resetTurnstileWidgets,
	turnstileWidgetClassName,
} from '#client/public-form-protection.ts'
import { useServerFn } from '@tanstack/react-start'
import { verifyWebsiteTwoFactor } from '#start/server/auth-mutations'
import { startAddAccount } from '#start/server/browser-account-switch'
import { RestartAccountAdd } from '../components/restart-account-add.tsx'
import {
	normalizeRedirectTo,
	resolvePostAuthLandingPath,
} from '#universal/safe-redirect.ts'
import {
	cardCss,
	pageDescriptionCss,
	pageHeaderCss,
	pageTitleCss,
	stackedPageCss,
} from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { authFormErrorMessage } from '#universal/auth-form-errors.ts'
import { packageAppDeviceSignInTarget } from '#universal/package-app-oauth-paths.ts'
import { AuthFormFallback } from '../components/auth-form-fallback.tsx'
import {
	DeviceSignInOption,
	HumanCheckHelp,
} from '../components/device-sign-in-option.tsx'
import { Honeypot } from '../components/honeypot-field.tsx'
import {
	usePublicAuthProtection,
	useTurnstileRef,
} from '../components/public-auth-protection.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { Input } from '../components/input.tsx'
import { navigateAfterAccountChange } from '../account-change.ts'
function buildLoginHref(redirectTo: string | null) {
	return redirectTo
		? `/login?redirectTo=${encodeURIComponent(redirectTo)}`
		: '/login'
}

export function VerifyRoute({
	addExpectedActor,
}: {
	addExpectedActor: string | null
}) {
	const verifyTwoFactor = useServerFn(verifyWebsiteTwoFactor)
	const startAdd = useServerFn(startAddAccount)
	const [requiresRestart, setRequiresRestart] = useState(false)
	const [restartPending, setRestartPending] = useState(false)
	const [restartError, setRestartError] = useState<string | null>(null)
	const [flowSnapshot, , flowActor] = useActor(twoFactorVerifyState)
	const flow = uiState<TwoFactorVerifyState>(flowSnapshot)
	const transition = useCallback(
		(event: Parameters<typeof flowActor.send>[0]) =>
			sendUiEvent(flowActor, event),
		[flowActor],
	)
	const getFlow = useCallback(
		() => uiState<TwoFactorVerifyState>(flowActor.getSnapshot()),
		[flowActor],
	)
	const status = flow.status
	const message = 'message' in flow ? flow.message : null
	const [formErrorDismissed, setFormErrorDismissed] = useState(false)
	const turnstileSiteKey = usePublicAuthProtection()
	const turnstileRef = useTurnstileRef(turnstileSiteKey)
	const search = useMatchedPageScope().pageLocation.searchStr
	const deviceSignInTarget = packageAppDeviceSignInTarget(
		normalizeRedirectTo(new URLSearchParams(search).get('redirectTo')),
	)
	const formErrorMessage =
		status === 'idle' && !formErrorDismissed
			? authFormErrorMessage(new URLSearchParams(search).get('formError'), {
					deviceSignIn: Boolean(deviceSignInTarget),
				})
			: null

	function getRedirectTo() {
		const params = new URLSearchParams(search)
		return normalizeRedirectTo(params.get('redirectTo'))
	}

	async function restartAdd() {
		if (!addExpectedActor || restartPending) return
		setRestartPending(true)
		try {
			const indexParam = new URLSearchParams(search).get('index')
			const index =
				indexParam !== null && /^\d+$/.test(indexParam)
					? Number(indexParam)
					: undefined
			const result = await startAdd({
				data: { expectedActor: addExpectedActor, index },
			})
			window.location.assign(result.location)
		} catch {
			setRestartError(
				'Unable to restart Add account. Return to your account and try again.',
			)
			setRestartPending(false)
		}
	}

	async function handleSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		if (requiresRestart) return
		if (getFlow().status === 'submitting') return
		if (!(event.currentTarget instanceof HTMLFormElement)) return
		const form = event.currentTarget

		const formData = new FormData(form)
		const code = String(formData.get('code') ?? '').trim()
		const protection = readPublicFormProtection(formData, form)
		if (!code) {
			transition({
				type: flowActor.getSnapshot().matches('submitting')
					? 'RESPONSE_ERROR'
					: 'VALIDATION_ERROR',
				data: uiContext({
					status: 'error',
					message: 'Enter the 6-digit code from your authenticator app.',
				}).data,
			} as Parameters<typeof flowActor.send>[0])
			return
		}

		setFormErrorDismissed(true)
		if (
			!transition({
				type: 'SUBMIT',
				data: uiContext({ status: 'submitting' }).data,
			} as Parameters<typeof flowActor.send>[0])
		)
			return

		try {
			const payload = await verifyTwoFactor({
				data: { code, ...protection },
			})
			if (!payload) return
			if (!payload.successful || !payload.ok) {
				if (addExpectedActor) setRequiresRestart(true)
				else if (payload?.code === 'expired') {
					window.location.assign(buildLoginHref(getRedirectTo()))
					return
				}
				transition({
					type: flowActor.getSnapshot().matches('submitting')
						? 'RESPONSE_ERROR'
						: 'VALIDATION_ERROR',
					data: uiContext({
						status: 'error',
						message:
							typeof payload?.error === 'string'
								? payload.error
								: 'Unable to verify the code.',
					}).data,
				} as Parameters<typeof flowActor.send>[0])
				resetTurnstileWidgets()
				return
			}

			navigateAfterAccountChange(
				resolvePostAuthLandingPath(getRedirectTo()) ?? '/account',
				addExpectedActor ? 'all' : 'apps',
			)
		} catch {
			if (addExpectedActor) setRequiresRestart(true)
			transition({
				type: flowActor.getSnapshot().matches('submitting')
					? 'RESPONSE_ERROR'
					: 'VALIDATION_ERROR',
				data: uiContext({
					status: 'error',
					message: 'Network error. Please try again.',
				}).data,
			} as Parameters<typeof flowActor.send>[0])
			resetTurnstileWidgets()
		}
	}

	const isSubmitting = status === 'submitting'

	return (
		<section css={pageCss}>
			<header css={pageHeaderCss}>
				<h1 css={pageTitleCss}>Two-factor authentication</h1>
				<p css={pageDescriptionCss}>
					Enter the 6-digit code from your authenticator app to finish signing
					in.
				</p>
			</header>
			<form
				method="post"
				aria-busy={isSubmitting}
				css={cardCss}
				onSubmit={handleSubmit}
			>
				<Honeypot />
				<Field label="Verification code">
					<Input
						type="text"
						name="code"
						required
						autoFocus
						inputMode="numeric"
						autoComplete="one-time-code"
						pattern="[0-9]{6}"
						placeholder="123456"
						onChange={() => setFormErrorDismissed(true)}
					/>
				</Field>
				{turnstileSiteKey ? (
					<div
						ref={turnstileRef}
						className={turnstileWidgetClassName}
						data-sitekey={turnstileSiteKey}
					></div>
				) : null}
				<Button
					type="submit"
					disabled={requiresRestart || isSubmitting}
					variant="primary"
					size="md"
				>
					{isSubmitting ? 'Verifying...' : 'Verify'}
				</Button>
				{(restartError ?? message ?? formErrorMessage) || addExpectedActor ? (
					<p
						aria-live="polite"
						css={{
							color: colors.error,
							fontSize: typography.fontSize.sm,
							minBlockSize: addExpectedActor ? '3lh' : undefined,
						}}
					>
						{restartError ?? message ?? formErrorMessage}
					</p>
				) : null}
				{addExpectedActor ? (
					<RestartAccountAdd
						visible={requiresRestart}
						disabled={restartPending}
						onClick={() => void restartAdd()}
					/>
				) : null}
			</form>
			{turnstileSiteKey ? (
				<HumanCheckHelp deviceSignIn={Boolean(deviceSignInTarget)} />
			) : null}
			{deviceSignInTarget ? (
				<DeviceSignInOption target={deviceSignInTarget} />
			) : null}
			<AuthFormFallback
				turnstileSiteKey={turnstileSiteKey}
				note={
					turnstileSiteKey
						? deviceSignInTarget
							? 'JavaScript is off. The two-factor step needs a quick human check that uses JavaScript, so use Sign in with another device, or turn JavaScript on.'
							: 'JavaScript is off. The two-factor step needs a quick human check that uses JavaScript, so turn JavaScript on to finish signing in.'
						: 'JavaScript is off, so this form submits as a plain page. Enter your code and press Verify.'
				}
			/>
			<div css={{ display: 'grid', gap: spacing.sm }}>
				<TextLink tone="muted" href={buildLoginHref(getRedirectTo())}>
					Back to login
				</TextLink>
			</div>
		</section>
	)
}

const pageCss = {
	...stackedPageCss,
	maxWidth: '28rem',
	margin: '0 auto',
}
