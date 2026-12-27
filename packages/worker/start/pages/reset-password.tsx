/** @jsxImportSource @emotion/react */
import { TextLink } from '../components/text-link.tsx'
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'
import { uiState, sendUiEvent } from '#client/ui-actor.ts'
import { useCallback, useRef, useState, type FormEvent } from 'react'
import { useActor } from '@xstate/react'
import {
	passwordResetState,
	type PasswordResetState,
} from '#client/routes/password-reset-state.ts'
import { passwordManagerIgnoreProps } from '#client/password-manager-ignore.ts'
import {
	readPublicFormProtection,
	resetTurnstileWidgets,
	turnstileWidgetClassName,
} from '#client/public-form-protection.ts'
import {
	confirmWebsitePasswordReset,
	requestWebsitePasswordReset,
} from '#start/server/auth-mutations'
import {
	cardCss,
	pageDescriptionCss,
	pageHeaderCss,
	pageTitleCss,
	stackedPageCss,
} from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { navigateAfterAccountChange } from '../account-change.ts'
import { Honeypot } from '../components/honeypot-field.tsx'
import { useTurnstileRef } from '../components/public-auth-protection.ts'
import { useHydrated } from '../components/use-hydrated.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { Input } from '../components/input.tsx'
export function ResetPasswordRoute({
	turnstileSiteKey,
}: {
	turnstileSiteKey: string | null
}) {
	const hydrated = useHydrated()
	const [flowSnapshot, , flowActor] = useActor(passwordResetState)
	const flow = uiState<PasswordResetState>(flowSnapshot)
	const transition = useCallback(
		(event: Parameters<typeof flowActor.send>[0]) =>
			sendUiEvent(flowActor, event),
		[flowActor],
	)
	const getFlow = useCallback(
		() => uiState<PasswordResetState>(flowActor.getSnapshot()),
		[flowActor],
	)
	const status = flow.status
	const message = 'message' in flow ? flow.message : null
	const turnstileRef = useTurnstileRef(turnstileSiteKey)
	const bodyRef = useRef<HTMLDivElement>(null)
	const [formBlockSize, setFormBlockSize] = useState<number | null>(null)
	const search = useMatchedPageScope().pageLocation.searchStr

	function sendFormEvent(event: Parameters<typeof flowActor.send>[0]) {
		const accepted = transition(event)
		if (
			accepted &&
			(event.type === 'RESPONSE_ERROR' || event.type === 'VALIDATION_ERROR')
		)
			resetTurnstileWidgets()
		return accepted
	}

	async function submitResetRequest(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		if (getFlow().status === 'submitting') return
		if (!(event.currentTarget instanceof HTMLFormElement)) return
		const form = event.currentTarget

		const formData = new FormData(form)
		const email = String(formData.get('email') ?? '').trim()
		const protection = readPublicFormProtection(formData, form)
		if (!email) {
			sendFormEvent({
				type: 'VALIDATION_ERROR',
				data: { message: 'Email is required.' },
			})
			return
		}

		if (!sendFormEvent({ type: 'SUBMIT', data: {} })) return
		try {
			const payload = await requestWebsitePasswordReset({
				data: { email, ...protection },
			})
			if (!payload.successful) {
				const errorMessage =
					typeof payload?.error === 'string'
						? payload.error
						: 'Unable to request a reset.'
				sendFormEvent({
					type: 'RESPONSE_ERROR',
					data: { message: errorMessage },
				})
				return
			}
			setFormBlockSize(bodyRef.current?.offsetHeight ?? null)
			sendFormEvent({
				type: 'RESPONSE_OK',
				data: {
					message: payload?.message ?? 'Check your inbox for a reset link.',
				},
			})
		} catch {
			sendFormEvent({
				type: 'RESPONSE_ERROR',
				data: { message: 'Network error. Please try again.' },
			})
		}
	}

	async function submitResetConfirm(
		event: FormEvent<HTMLFormElement>,
		token: string,
	) {
		event.preventDefault()
		if (getFlow().status === 'submitting') return
		if (!(event.currentTarget instanceof HTMLFormElement)) return
		const form = event.currentTarget

		const formData = new FormData(form)
		const password = String(formData.get('password') ?? '')
		const protection = readPublicFormProtection(formData, form)
		if (!password) {
			sendFormEvent({
				type: 'VALIDATION_ERROR',
				data: { message: 'Password is required.' },
			})
			return
		}

		if (!sendFormEvent({ type: 'SUBMIT', data: {} })) return
		try {
			const payload = await confirmWebsitePasswordReset({
				data: { token, password, ...protection },
			})
			if (!payload.successful) {
				const errorMessage =
					typeof payload?.error === 'string'
						? payload.error
						: 'Unable to reset password.'
				sendFormEvent({
					type: 'RESPONSE_ERROR',
					data: { message: errorMessage },
				})
				return
			}
			setFormBlockSize(bodyRef.current?.offsetHeight ?? null)
			sendFormEvent({
				type: 'RESPONSE_OK',
				data: {
					message: payload.requiresSignIn
						? 'Sign in with your new password.'
						: 'Signing you in...',
				},
			})
			// Keep the reset link out of history after the password is saved.
			const destination = payload.redirectTo ?? '/account'
			if (payload.requiresSignIn) window.location.replace(destination)
			else navigateAfterAccountChange(destination, 'apps', 'replace')
		} catch {
			sendFormEvent({
				type: 'RESPONSE_ERROR',
				data: { message: 'Network error. Please try again.' },
			})
		}
	}

	const searchParams = new URLSearchParams(search)
	const token = String(searchParams.get('token') ?? '').trim()
	const mode = token ? 'confirm' : 'request'
	const isSubmitting = status === 'submitting'
	const isSuccess = status === 'success'
	const title = isSuccess
		? mode === 'confirm'
			? 'Password updated'
			: 'Check your inbox'
		: mode === 'confirm'
			? 'Choose a new password'
			: 'Reset your password'
	const description =
		mode === 'confirm'
			? 'Enter a new password for your account.'
			: 'We will send a reset link to your email.'

	return (
		<section css={pageCss}>
			{/* The success card is shorter than the form. Keeping the form's
			    height stops the links below from jumping up. */}
			<div
				ref={bodyRef}
				css={bodyCss}
				style={
					isSuccess && formBlockSize
						? { minBlockSize: formBlockSize }
						: undefined
				}
			>
				<header css={pageHeaderCss}>
					<h1 css={pageTitleCss}>{title}</h1>
					{isSuccess ? null : <p css={pageDescriptionCss}>{description}</p>}
				</header>
				{isSuccess ? (
					<div role="status" css={cardCss}>
						<p css={pageDescriptionCss}>{message}</p>
					</div>
				) : (
					<form
						aria-busy={isSubmitting}
						method="post"
						{...passwordManagerIgnoreProps}
						css={cardCss}
						onSubmit={(event) =>
							mode === 'confirm'
								? submitResetConfirm(event, token)
								: submitResetRequest(event)
						}
					>
						<Honeypot />
						{mode === 'confirm' ? (
							<Field label="New password">
								<Input
									type="password"
									name="password"
									required
									{...passwordManagerIgnoreProps}
									placeholder="At least 8 characters"
									disabled={!hydrated || isSubmitting}
								/>
							</Field>
						) : (
							<Field label="Email">
								<Input
									type="email"
									name="email"
									required
									autoComplete="email"
									placeholder="you@example.com"
									disabled={!hydrated || isSubmitting}
								/>
							</Field>
						)}
						{turnstileSiteKey ? (
							<div
								ref={turnstileRef}
								className={turnstileWidgetClassName}
								data-sitekey={turnstileSiteKey}
							/>
						) : null}
						<Button
							type="submit"
							disabled={!hydrated || isSubmitting}
							variant="primary"
							size="md"
							pending={isSubmitting}
							pendingLabel="Submitting..."
						>
							{mode === 'confirm' ? 'Update password' : 'Send reset link'}
						</Button>
						<p
							aria-live="polite"
							css={{
								color: colors.error,
								fontSize: typography.fontSize.sm,
								minBlockSize: '3lh',
							}}
						>
							{message}
						</p>
					</form>
				)}
			</div>
			<div css={{ display: 'grid', gap: spacing.sm }}>
				<TextLink href="/login">Back to sign in</TextLink>
				<TextLink tone="muted" href="/">
					Back home
				</TextLink>
			</div>
		</section>
	)
}

const bodyCss = {
	...stackedPageCss,
	alignContent: 'start',
}

const pageCss = {
	...stackedPageCss,
	maxWidth: '28rem',
	margin: '0 auto',
}
