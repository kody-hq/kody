import { css, type TokenamiProperties } from '@tokenami/css'
import { Button } from '../components/button.tsx'
import { uiState, uiContext, sendUiEvent } from '#client/ui-actor.ts'
import {
	useCallback,
	useId,
	useRef,
	useState,
	type CSSProperties,
	type FormEvent,
} from 'react'
import { useActor } from '@xstate/react'
import {
	usernameSignupState,
	type UsernameSignupState,
} from '#client/routes/username-signup-state.ts'
import { useServerFn } from '@tanstack/react-start'
import { signupConfirmSubmitAgainMessage } from '@kody-internal/shared/handle-permanence.ts'
import { completeOauthPendingSignup } from '#start/server/auth-mutations'

import { colors, spacing } from '#universal/styles/tokens.ts'
import { swapLabelCss } from '#universal/styles/style-primitives.ts'
import { buildAuthLink } from '#client/auth-links.ts'
import { normalizeRedirectTo } from '#universal/safe-redirect.ts'
import { SiteLink } from '../components/site-link.tsx'
import { useHydrated } from '../components/use-hydrated.ts'
import {
	UsernameChoiceField,
	useUsernameAvailability,
} from '../components/username-choice-field.tsx'
import {
	formMessageCss,
	renderLoginVisualPanel,
	renderMobileBrand,
} from './login-sections.tsx'
export function SignupChooseUsernamePage(props: {
	csrf: string
	suggestedUsername: string
	email: string
	provider: string
	providerUsername: string | null
	displayName: string | null
	redirectTo: string | null
}) {
	const completeSignup = useServerFn(completeOauthPendingSignup)
	const signupRestartHref = buildAuthLink(
		'/signup',
		normalizeRedirectTo(props.redirectTo),
	)
	const hydrated = useHydrated()
	const handleId = useId()
	const lifecycle = useRef<AbortController | null>(null)
	const trackLifecycle = useCallback((node: HTMLDivElement | null) => {
		if (!node) return
		const controller = new AbortController()
		lifecycle.current = controller
		return () => controller.abort()
	}, [])
	const [username, setUsername] = useState(props.suggestedUsername)
	const [restartAddTo, setRestartAddTo] = useState<string | null>(null)
	const availability = useUsernameAvailability(username, {
		email: props.email,
		providerUsername: props.providerUsername,
		displayName: props.displayName,
	})
	const [confirmedUsername, setConfirmedUsername] = useState<string | null>(
		null,
	)
	const [flowSnapshot, , flowActor] = useActor(usernameSignupState)
	const flow = uiState<UsernameSignupState>(flowSnapshot)
	const transition = useCallback(
		(event: Parameters<typeof flowActor.send>[0]) =>
			sendUiEvent(flowActor, event),
		[flowActor],
	)
	const getFlow = useCallback(
		() => uiState<UsernameSignupState>(flowActor.getSnapshot()),
		[flowActor],
	)
	const status = flow.status === 'confirming' ? 'idle' : flow.status
	const message = 'message' in flow ? flow.message : null

	const confirming =
		confirmedUsername !== null &&
		confirmedUsername === username.trim().toLowerCase()
	const isSubmitting = status === 'submitting'
	const submitLabel = confirming ? 'Yes, create account' : 'Continue'
	const canSubmit =
		availability.status !== 'idle' &&
		availability.status !== 'taken' &&
		availability.status !== 'reserved' &&
		availability.status !== 'invalid' &&
		(!confirming || availability.status !== 'checking')

	async function handleSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		if (restartAddTo) return
		if (getFlow().status === 'submitting') return
		const nextUsername = username.trim().toLowerCase()
		if (!nextUsername) {
			transition({
				type: flowActor.getSnapshot().matches('submitting')
					? 'RESPONSE_ERROR'
					: 'VALIDATION_ERROR',
				data: uiContext({ status: 'error', message: 'Username is required.' })
					.data,
			} as Parameters<typeof flowActor.send>[0])
			return
		}
		if (
			availability.status === 'taken' ||
			availability.status === 'reserved' ||
			availability.status === 'invalid'
		) {
			transition({
				type: flowActor.getSnapshot().matches('submitting')
					? 'RESPONSE_ERROR'
					: 'VALIDATION_ERROR',
				data: uiContext({
					status: 'error',
					message: availability.reason ?? 'That username cannot be used.',
				}).data,
			} as Parameters<typeof flowActor.send>[0])
			return
		}
		if (confirmedUsername !== nextUsername) {
			setConfirmedUsername(nextUsername)
			transition({
				type: 'CONFIRM_USERNAME',
				data: uiContext({
					status: 'confirming',
					message: signupConfirmSubmitAgainMessage,
				}).data,
			} as Parameters<typeof flowActor.send>[0])
			return
		}
		if (availability.status === 'checking') {
			transition({
				type: flowActor.getSnapshot().matches('submitting')
					? 'RESPONSE_ERROR'
					: 'VALIDATION_ERROR',
				data: uiContext({
					status: 'error',
					message: 'Wait for the availability check to finish.',
				}).data,
			} as Parameters<typeof flowActor.send>[0])
			return
		}

		if (
			!transition({
				type: 'SUBMIT',
				data: uiContext({ status: 'submitting' }).data,
			} as Parameters<typeof flowActor.send>[0])
		)
			return
		try {
			const payload = await completeSignup({
				signal: lifecycle.current?.signal,
				data: {
					username: nextUsername,
					csrf: props.csrf,
				},
			})
			if (!payload) return
			if (!payload.successful || payload.ok !== true) {
				transition({
					type: flowActor.getSnapshot().matches('submitting')
						? 'RESPONSE_ERROR'
						: 'VALIDATION_ERROR',
					data: uiContext({
						status: 'error',
						message:
							typeof payload.error === 'string'
								? payload.error
								: 'Unable to create your account.',
					}).data,
				} as Parameters<typeof flowActor.send>[0])
				if (payload.restartAddTo) {
					setRestartAddTo(payload.restartAddTo)
				} else if (
					payload.code === 'pending_expired' ||
					payload.code === 'pending_csrf'
				) {
					window.location.assign(signupRestartHref)
				}
				return
			}
			window.location.assign(
				typeof payload.redirectTo === 'string'
					? payload.redirectTo
					: '/onboarding',
			)
		} catch {
			transition({
				type: flowActor.getSnapshot().matches('submitting')
					? 'RESPONSE_ERROR'
					: 'VALIDATION_ERROR',
				data: uiContext({
					status: 'error',
					message: 'Network error. Please try again.',
				}).data,
			} as Parameters<typeof flowActor.send>[0])
		}
	}

	return (
		<div ref={trackLifecycle} {...css(authLayoutCss)}>
			{renderLoginVisualPanel('new')}
			<div {...css(authPanelCss)}>
				{renderMobileBrand()}
				<div {...css(authCardCss)}>
					<header
						data-rise
						{...css(authHeadCss, { '--rise': '0' } as CSSProperties)}
					>
						<h1>Choose your username</h1>
						<p>
							This is also your personal organization handle. Pick carefully:
							you can't change it later.
						</p>
						<p data-testid="signup-org-hint">
							Using Kody for a business? You can create an organization with its
							own handle anytime.
						</p>
					</header>

					<form
						aria-busy={isSubmitting}
						data-rise
						{...css(formCss, { '--rise': '1' } as CSSProperties)}
						onSubmit={handleSubmit}
						noValidate
					>
						<input type="hidden" name="csrf" value={props.csrf} />
						<UsernameChoiceField
							value={username}
							onChange={(value) => {
								setUsername(value)
								setConfirmedUsername(null)
								// Clear confirm and error copy so the form never still
								// claims the previous handle is about to be locked.
								transition({
									type: 'RESET',
									data: uiContext({ status: 'idle' }).data,
								} as Parameters<typeof flowActor.send>[0])
							}}
							seeds={{
								email: props.email,
								providerUsername: props.providerUsername,
								displayName: props.displayName,
							}}
							autoFocus
							inputId={`${handleId}-username`}
							confirming={confirming}
							disabled={isSubmitting}
							invalid={status === 'error'}
						/>

						{message ? (
							<p
								aria-live="polite"
								data-tone={status === 'error' ? 'error' : 'info'}
								{...css(formMessageCss)}
							>
								{message}
							</p>
						) : null}
						{restartAddTo ? (
							<SiteLink href={restartAddTo}>Restart Add account</SiteLink>
						) : null}

						<Button
							type="submit"
							disabled={
								Boolean(restartAddTo) || !hydrated || isSubmitting || !canSubmit
							}
							variant="primary"
							size="lg"
							{...authSubmit}
						>
							<span
								data-swap-label
								data-active={isSubmitting ? undefined : true}
								aria-hidden={isSubmitting ? 'true' : undefined}
							>
								{submitLabel}
							</span>
							<span
								data-swap-label
								data-active={isSubmitting ? true : undefined}
								aria-hidden={isSubmitting ? undefined : 'true'}
							>
								Creating account…
							</span>
						</Button>
					</form>

					<footer
						data-rise
						{...css(authFootCss, { '--rise': '2' } as CSSProperties)}
					>
						<p>
							Wrong account?{' '}
							<SiteLink href={signupRestartHref}>Start over</SiteLink>.
						</p>
					</footer>
				</div>
				<div {...css(authCornerCss)}>
					<SiteLink href="/">&larr; Back to Kody</SiteLink>
				</div>
			</div>
		</div>
	)
}

const authLayoutCss: TokenamiProperties = {
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr) minmax(0, 1fr)',
	'--width': '100%',
	'--max-900_grid-template-columns': '1fr',
}

const authPanelCss: TokenamiProperties = {
	'--display': 'flex',
	'--flex-direction': 'column',
	'--justify-content': 'center',
	'--gap': spacing.xl,
	'--padding': `clamp(${spacing.lg}, 4vw, ${spacing['2xl']})`,
	'--position': 'relative',
	'--background-color': colors.surface,
	'--max-900_justify-content': 'flex-start',
	'--max-900_padding-top': `clamp(${spacing.xl}, 6vw, ${spacing['2xl']})`,
}

const authCardCss: TokenamiProperties = {
	'--width': 'min(100%, 400px)',
	'--margin-inline': 'auto',
	'--display': 'flex',
	'--flex-direction': 'column',
	'--gap': spacing.lg,
}

const authHeadCss: TokenamiProperties = {
	'--{&_h1}_margin': 0,
	'--{&_h1}_font-size': 'clamp(1.9rem, 3vw, 2.3rem)',
	'--{&_h1}_font-weight': 760,
	'--{&_h1}_letter-spacing': '-0.025em',
	'--{&_h1}_line-height': 1.05,
	'--{&_p}_margin': `${spacing.sm} 0 0`,
	'--{&_p}_color': colors.textMuted,
	'--max-900_text-align': 'center',
}

const formCss: TokenamiProperties = {
	'--display': 'flex',
	'--flex-direction': 'column',
	'--gap': spacing.md,
}

const authSubmit = css(swapLabelCss, {
	'--margin-top': spacing.xs,
	'--unavailable_opacity': 0.7,
	'--unavailable_cursor': 'progress',
	'--unavailable_transform': 'none',
	'--fine-pointer_{&[aria-disabled="true"]:hover,&[aria-disabled="true"]:active}_transform':
		'none',
	'--fine-pointer_{&[aria-disabled="true"]:hover,&[aria-disabled="true"]:active}_box-shadow':
		'none',
})

const authFootCss: TokenamiProperties = {
	'--border-top': `1px solid ${colors.border}`,
	'--padding-top': spacing.lg,
	'--{&_p}_margin': 0,
	'--{&_p}_font-size': '0.95rem',
	'--{&_p}_color': colors.textMuted,
	'--{&_p}_text-align': 'center',
	'--{&_a}_color': colors.primaryText,
	'--{&_a}_text-decoration-thickness': '1.5px',
	'--{&_a}_text-underline-offset': '3px',
}

const authCornerCss: TokenamiProperties = {
	'--position': 'absolute',
	'--top': 'clamp(1rem, 2.5vw, 1.8rem)',
	'--right': 'clamp(1rem, 2.5vw, 1.8rem)',
	'--font-size': '0.92rem',
	'--{&>a}_color': colors.textMuted,
	'--{&>a}_text-decoration': 'none',
	'--{&>a:hover}_color': colors.text,
	'--max-900_display': 'none',
}
