import { css, type TokenamiProperties } from '@tokenami/css'
import { Button } from '../components/button.tsx'
import { minPasswordLength } from '@kody-internal/shared/password-policy.ts'
import { PasswordRevealInput } from '../components/password-reveal-input.tsx'

import type { CSSProperties, FormEvent } from 'react'
import { KodyMark } from '../components/kody-mark.tsx'
import { SiteLink } from '../components/site-link.tsx'
import { TextLink } from '../components/text-link.tsx'
import {
	fieldErrorProps,
	invalidFieldsForMessage,
} from '#client/form-error-fields.ts'
import { HeroStage } from '../components/hero-stage.tsx'
import { honeypotFieldName } from '#universal/public-form-protection.ts'
import { passwordManagerIgnoreProps } from '#client/password-manager-ignore.ts'
import { renderIcon } from '../components/icon.tsx'
import {
	turnstileWidgetClassName,
	type LoginTurnstileStatus,
} from '#client/public-form-protection.ts'
import {
	colors,
	transitions,
	typography,
	spacing,
} from '#universal/styles/tokens.ts'
import {
	fieldCss,
	fieldLabelCss,
	fieldLabelRowCss,
	getLanternGlowCss,
	swapLabelCss,
	visuallyHiddenCss,
} from '#universal/styles/style-primitives.ts'
import { UsernameChoiceField } from '../components/username-choice-field.tsx'
import type { AuthStatus } from './login.tsx'
import { Input } from '../components/input.tsx'
import { Checkbox } from '../components/choice-controls.tsx'

function renderBrand(
	extraCss: TokenamiProperties,
	options: { decorative?: boolean } = {},
) {
	return (
		<SiteLink
			href="/"
			// Inside the aria-hidden visual panel the brand is decorative;
			// keeping it out of the tab order avoids focusing content that
			// assistive tech cannot see.
			tabIndex={options.decorative ? -1 : undefined}
			{...css(extraCss)}
		>
			<KodyMark size={34} />
			<span>Kody</span>
		</SiteLink>
	)
}

export function renderMobileBrand() {
	return renderBrand(authBrandMobileCss)
}

export type AuthVisitor = 'returning' | 'new'

const authGreetings: Record<AuthVisitor, { title: string; body: string }> = {
	returning: {
		title: 'Good to see you.',
		body: 'Your packages, jobs, and memory: right where you left them.',
	},
	new: {
		title: 'Make yourself at home.',
		body: 'Memory, secrets, and packages your agents can carry everywhere.',
	},
}

export function renderLoginVisualPanel(visitor: AuthVisitor = 'returning') {
	const greeting = authGreetings[visitor]
	return (
		<aside data-parallax-scope aria-hidden="true" className={authVisualClass}>
			{renderBrand(authBrandCss, { decorative: true })}
			<div {...css(authSceneCss)}>
				<div {...authStageWrapProps}>
					<HeroStage size="auth" alt="" />
				</div>
				<p {...css(authGreetingCss)}>{greeting.title}</p>
				<p {...css(authGreetingSubCss)}>{greeting.body}</p>
			</div>
			<p {...css(authFactCss)}>
				Fully isolated per user. Your capabilities are yours alone.
			</p>
		</aside>
	)
}

// Only edits to text-like fields clear a submit error; toggling the
// Remember me checkbox does not change the credentials that failed.
function isTextEntryTarget(target: EventTarget | null) {
	if (target instanceof HTMLTextAreaElement) return true
	if (!(target instanceof HTMLInputElement)) return false
	return target.type !== 'checkbox' && target.type !== 'radio'
}

function renderStatusMessage(
	handleId: string,
	status: AuthStatus,
	message: string | null,
	reserve = false,
) {
	return (
		<>
			{/*
			 * A live region only announces text that changes while the
			 * region is already in the accessibility tree, so the announcer
			 * stays mounted for the life of the form. Errors use `alert`
			 * (assertive); everything else stays `status`. It is out of
			 * flow, so it costs no flex gap while empty.
			 */}
			<p
				id={`${handleId}-form-status`}
				role={status === 'error' ? 'alert' : 'status'}
				{...css(visuallyHiddenCss)}
			>
				{message ?? ''}
			</p>
			{/*
			 * The visible copy is hidden from assistive tech so the same
			 * sentence is not announced twice, and stays conditional so an
			 * empty message adds no gap to the form.
			 */}
			<p
				aria-hidden="true"
				data-tone={status === 'error' ? 'error' : 'info'}
				hidden={message || reserve ? undefined : true}
				{...css(formMessageCss, reserve && { '--min-block-size': '3lh' })}
			>
				{message ?? ''}
			</p>
		</>
	)
}

export type LoginFormSharedProps = {
	handleId: string
	turnstileSiteKey: string | null
	status: AuthStatus
	message: string | null
	isSubmitting: boolean
	isInteractive: boolean
	onFieldEdit: () => void
}

export function AuthForm({
	onTurnstileMount,
	...props
}: LoginFormSharedProps & {
	isSignup: boolean
	signupUsername: string
	signupEmail: string
	usernameConfirming: boolean
	onSignupUsernameInput: (value: string) => void
	onSignupEmailInput: (value: string) => void
	submitLabel: string
	submitBusyLabel: string
	requiresRestart?: boolean
	reserveMessage?: boolean
	onSubmit: (event: FormEvent<HTMLFormElement>) => void
	onPasskeySignIn: () => void
	onTurnstileMount?: (node: HTMLDivElement | null) => (() => void) | undefined
	turnstileStatus?: 'loading' | LoginTurnstileStatus
	deviceSignIn?: boolean
	onRetryTurnstile?: () => void
}) {
	const statusId = `${props.handleId}-form-status`
	const invalidFields = invalidFieldsForMessage(props.status, props.message, [
		'email',
		'password',
		'username',
	])
	return (
		<form
			aria-busy={props.isSubmitting}
			key="authentication"
			data-public-auth-form
			data-rise
			method="post"
			noValidate
			{...css(authFormCss, { '--rise': '1' } as CSSProperties)}
			onSubmit={props.onSubmit}
			onInput={(event) => {
				if (isTextEntryTarget(event.target)) props.onFieldEdit()
			}}
		>
			<Input
				type="text"
				name={honeypotFieldName}
				tabIndex={-1}
				aria-hidden="true"
				readOnly
				{...passwordManagerIgnoreProps}
				{...css({
					'--position': 'absolute',
					'--left': '-10000px',
					'--width': '1px',
					'--height': '1px',
					'--overflow': 'hidden',
				})}
			/>
			{props.isSignup ? (
				<UsernameChoiceField
					value={props.signupUsername}
					onChange={props.onSignupUsernameInput}
					autoFocus
					inputId={`${props.handleId}-username`}
					confirming={props.usernameConfirming}
					disabled={props.isSubmitting}
					invalid={invalidFields.has('username')}
					statusId={statusId}
				/>
			) : null}
			<div {...css(fieldCss)}>
				<label htmlFor={`${props.handleId}-email`} {...css(fieldLabelCss)}>
					Email
				</label>
				{props.isSignup ? (
					<Input
						id={`${props.handleId}-email`}
						type="email"
						name="email"
						required
						autoComplete="email"
						placeholder="you@yourdomain.dev"
						value={props.signupEmail}
						onChange={(event) =>
							props.onSignupEmailInput(event.currentTarget.value)
						}
						{...fieldErrorProps('email', invalidFields, statusId)}
						background="canvas"
					/>
				) : (
					<Input
						id={`${props.handleId}-email`}
						type="email"
						name="email"
						required
						autoFocus
						// Login uses username so vault entries that store the email
						// in the username field (1Password's default) can autofill.
						autoComplete="username"
						placeholder="you@yourdomain.dev"
						{...fieldErrorProps('email', invalidFields, statusId)}
						background="canvas"
					/>
				)}
			</div>
			<div {...css(fieldCss)}>
				{props.isSignup ? (
					<label htmlFor={`${props.handleId}-password`} {...css(fieldLabelCss)}>
						Password
					</label>
				) : (
					<div {...css(fieldLabelRowCss)}>
						<label
							htmlFor={`${props.handleId}-password`}
							{...css(fieldLabelCss)}
						>
							Password
						</label>
						<TextLink
							tone="prose"
							href="/reset-password"
							{...css(fieldAsideCss)}
						>
							Forgot password?
						</TextLink>
					</div>
				)}
				<PasswordRevealInput
					id={`${props.handleId}-password`}
					name="password"
					required
					minLength={props.isSignup ? minPasswordLength : undefined}
					autoComplete={props.isSignup ? 'new-password' : 'current-password'}
					placeholder={
						props.isSignup
							? `At least ${minPasswordLength} characters`
							: undefined
					}
					data-field-ring
					{...fieldErrorProps('password', invalidFields, statusId)}
					background="canvas"
				/>
			</div>
			{props.turnstileSiteKey ? (
				<div>
					<div
						ref={onTurnstileMount}
						className={turnstileWidgetClassName}
						data-sitekey={props.turnstileSiteKey}
					/>
					<p role="status" {...css(formMessageCss)}>
						{props.isInteractive && props.turnstileStatus === 'loading'
							? 'Loading the human check…'
							: props.isInteractive && props.turnstileStatus === 'pending'
								? 'Complete the human check to continue.'
								: props.isInteractive && props.turnstileStatus === 'error'
									? props.deviceSignIn
										? 'The human check could not run. Retry it, or use Sign in with another device below.'
										: 'The human check could not run. Retry it, or open this page in another browser.'
									: props.isInteractive && props.turnstileStatus === 'slow'
										? props.deviceSignIn
											? 'The human check is taking longer than usual. You can keep waiting, retry it, or use Sign in with another device below.'
											: 'The human check is taking longer than usual. You can keep waiting or retry it.'
										: null}
					</p>
					{props.isInteractive &&
					(props.turnstileStatus === 'slow' ||
						props.turnstileStatus === 'error') ? (
						<Button
							type="button"
							variant="secondary"
							size="sm"
							onClick={props.onRetryTurnstile}
						>
							Retry human check
						</Button>
					) : null}
				</div>
			) : null}
			{props.isSignup ? (
				<label className={rememberClass}>
					<Checkbox name="marketingEmailOptIn" {...css(rememberInputCss)} />
					<span>Send me Kody marketing emails, like What's New in Kody</span>
				</label>
			) : (
				<label className={rememberClass}>
					<Checkbox
						name="rememberMe"
						defaultChecked
						{...css(rememberInputCss)}
					/>
					<span>Remember me on this device</span>
				</label>
			)}
			{renderStatusMessage(
				props.handleId,
				props.status,
				props.message,
				props.reserveMessage,
			)}
			{/*
			 * Sign-in submit works before (or without) hydration: the form posts
			 * to `/login` as plain HTML (ADR 0094). Sign-up has no plain HTML
			 * handler, so it waits for the page JavaScript.
			 */}
			<Button
				type="submit"
				disabled={
					props.requiresRestart ||
					props.isSubmitting ||
					(Boolean(props.turnstileSiteKey) &&
						props.isInteractive &&
						props.turnstileStatus !== 'ready') ||
					(props.isSignup && !props.isInteractive)
				}
				variant="primary"
				size="lg"
				{...authSubmit}
			>
				<span
					data-swap-label
					data-active={props.isSubmitting ? undefined : true}
					aria-hidden={props.isSubmitting ? 'true' : undefined}
				>
					{props.submitLabel}
				</span>
				<span
					data-swap-label
					data-active={props.isSubmitting ? true : undefined}
					aria-hidden={props.isSubmitting ? undefined : 'true'}
				>
					{props.submitBusyLabel}
				</span>
			</Button>
			{props.isSignup ? (
				<p {...css(signupConsentCss)}>
					By creating an account you agree to the{' '}
					<SiteLink href="/terms">Terms of Service</SiteLink> and acknowledge
					the <SiteLink href="/privacy">Privacy Policy</SiteLink>.
				</p>
			) : null}
			{!props.isSignup ? (
				<Button
					type="button"
					disabled={
						props.requiresRestart || !props.isInteractive || props.isSubmitting
					}
					variant="secondary"
					size="lg"
					onClick={props.onPasskeySignIn}
				>
					{renderIcon('key', { size: '17' })}
					Sign in with a passkey
				</Button>
			) : null}
		</form>
	)
}

/* Brand panel: same flat canvas, shirt fabric across the whole panel, the
   layered lantern stage doing the welcoming. */
const [authVisualClass] = css.compose({
	'--position': 'relative',
	'--display': 'flex',
	'--flex-direction': 'column',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_xl)',
	'--padding': 'clamp(var(--space_lg), 3vw, var(--space_2xl))',
	'--border-right': '1px solid var(--color_border)',
	'--background-color': 'var(--color_background)',
	'--overflow': 'hidden',
	// See `pageHeadCss`: `isolate` keeps the fabric behind the panel content
	// without dropping it behind this panel's own background.
	'--isolation': 'isolate',
	'--before_content': '""',
	'--before_position': 'absolute',
	'--before_z-index': -1,
	'--before_inset': '0',
	'--before_background':
		'radial-gradient(ellipse 70% 62% at 50% 52%, oklch(from var(--color_text) l c h / 0.06), transparent 78%)',
	'--before_mask-image': 'var(--kody-pattern)',
	'--before_mask-position': 'center',
	'--before_mask-size': '340px',
	'--before_mask-repeat': 'repeat',
	'--before_pointer-events': 'none',
	'--max-900_display': 'none',
})()

const brandBaseCss: TokenamiProperties = {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--font': `700 1.25rem/1 ${typography.fontFamilyDisplay}`,
	'--color': colors.text,
	'--text-decoration': 'none',
	'--letter-spacing': '-0.01em',
	'--hover_color': colors.text,
}

const authBrandCss: TokenamiProperties = css(brandBaseCss, {
	'--position': 'relative',
	'--align-self': 'flex-start',
}).style

/* The brand only shows inside the form panel once the visual panel is gone. */
const authBrandMobileCss: TokenamiProperties = css(brandBaseCss, {
	'--display': 'none',
	'--max-900_display': 'inline-flex',
	'--max-900_margin-inline': 'auto',
}).style

const authSceneCss: TokenamiProperties = {
	'--position': 'relative',
	'--text-align': 'center',
	'--margin-inline': 'auto',
	'--width': '100%',
}

/* The lantern casts its light here too. */
const authStageWrapProps = css(
	{
		'--position': 'relative',
		'--width': 'min(100%, 440px)',
		'--margin-inline': 'auto',

		/* On short viewports the stage shrinks before anything clips. */
		'--short-screen_width': 'min(100%, 340px)',
	},
	getLanternGlowCss({ maxWidth: '160px' }),
)

const authGreetingCss: TokenamiProperties = {
	'--margin': `${spacing.lg} auto 0`,
	'--font': `800 clamp(1.7rem, 2.4vw, 2.1rem)/1.1 ${typography.fontFamilyDisplay}`,
	'--letter-spacing': '-0.02em',
	'--color': colors.text,
}

const authGreetingSubCss: TokenamiProperties = {
	'--margin': `${spacing.sm} auto 0`,
	'--color': colors.textMuted,
	'--max-width': '34ch',
}

const authFactCss: TokenamiProperties = {
	'--position': 'relative',
	'--margin': 0,
	'--text-align': 'center',
	'--font-size': '0.92rem',
	'--color': colors.textMuted,
}

const authFormCss: TokenamiProperties = {
	'--display': 'flex',
	'--flex-direction': 'column',
	'--gap': spacing.md,
}

const fieldAsideCss: TokenamiProperties = { '--font-size': '0.88rem' }

const signupConsentCss: TokenamiProperties = {
	'--margin': 0,
	'--font-size': '0.85rem',
	'--line-height': 1.5,
	'--color': colors.textMuted,
	'--{&_a}_color': colors.textMuted,
	'--{&_a}_text-decoration': 'underline',
	'--{&_a}_text-decoration-thickness': '1.5px',
	'--{&_a}_text-underline-offset': '3px',
	'--{&_a:hover}_color': colors.text,
}

const [rememberClass] = css.compose({
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--font-size': '0.95rem',
	'--color': 'var(--color_text)',
	'--cursor': 'pointer',
	'--align-self': 'flex-start',
})()

const rememberInputCss: TokenamiProperties = {
	'--width': '1.1em',
	'--height': '1.1em',
	'--margin': 0,
	'--accent-color': colors.primary,
	'--cursor': 'pointer',
}

/* Status/error line. The `success-in` keyframes live in public/styles.css
   inside the reduced-motion-gated block, so the entrance simply no-ops when
   motion is off. */
export const formMessageCss: TokenamiProperties = {
	'--margin': 0,
	'--font-size': '0.95rem',
	'--line-height': 1.5,
	'--text-align': 'left',
	'--color': colors.textMuted,
	'--{&_a}_color': colors.primaryText,
	'--{&_a}_text-decoration-thickness': '1.5px',
	'--{&_a}_text-underline-offset': '3px',
	'--{&_a:hover}_color': colors.text,
	'--{&[data-tone="error"]}_color': colors.error,
	'--motion_{&:not([hidden])}_animation': `success-in 250ms ${transitions.easeOut} both`,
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
